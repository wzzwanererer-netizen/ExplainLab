"""三层记忆（L1 个人 / L2 项目 / L3 协作会话）与免重启预设协作服务。

设计要点：
- L1 个人层：kind == "personal"（及 space_id is None 的主库条目）。
- L2 项目层：kind == "project"（项目空间与 Agent 专属副库）。
- L3 协作层：kind == "session"（多 Agent 临时协作房间，结束后自动解绑防串味）。
- 免重启预设绑定：持久化于 `settings.data_dir / "collaboration_bindings.json"`，
  支持前端一键切换任意 Agent 的当前协作房间，无需修改任何客户端配置文件或重启。
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import KnowledgeItemORM, KnowledgeSpace
from app.services.context_pack import build_context_pack
from app.services.spaces import get_personal_space, get_space

COLLAB_STATE_FILENAME = "collaboration_bindings.json"

BUILTIN_PRESETS: list[dict[str, Any]] = [
    {
        "id": "dev-pair",
        "name": "双核开发协作",
        "description": "Antigravity 与 Codex 共享同一 L3 协作房间，适合前后端联调与分阶段接棒。",
        "participants": ["Antigravity", "Codex"],
        "layer_policy": "L1 + L2(绑定项目) + L3(当前协作房间)",
    },
    {
        "id": "arch-review",
        "name": "架构评审团",
        "description": "Antigravity、Claude 与 DeepSeek 联合评审方案、边界风险与验收标准。",
        "participants": ["Antigravity", "Claude", "DeepSeek"],
        "layer_policy": "L1 + L2(绑定项目) + L3(评审房间)",
    },
    {
        "id": "full-squad",
        "name": "全员联合作战",
        "description": "多端 Agent 同步进入同一个协作上下文，适合大型迭代与全量交接。",
        "participants": ["Antigravity", "Codex", "Claude", "Cursor"],
        "layer_policy": "L1 + L2(绑定项目) + L3(联合作战室)",
    },
    {
        "id": "solo-focus",
        "name": "单人隔离模式",
        "description": "解除所有 Agent 的 L3 协作绑定，各 Agent 回归独立空间，彻底杜绝串味。",
        "participants": [],
        "layer_policy": "L1 + L2(独立空间)",
    },
]


def _utcnow_iso() -> str:
    return datetime.now(UTC).isoformat()


def _state_path(settings: Settings) -> Path:
    return settings.data_dir / COLLAB_STATE_FILENAME


def _default_state() -> dict[str, Any]:
    return {"version": 1, "bindings": {}, "sessions": {}}


def _load_state(settings: Settings) -> dict[str, Any]:
    path = _state_path(settings)
    if not path.exists():
        return _default_state()
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(parsed, dict):
            return _default_state()
        return {
            "version": 1,
            "bindings": dict(parsed.get("bindings") or {}),
            "sessions": dict(parsed.get("sessions") or {}),
        }
    except Exception:
        return _default_state()


def _save_state(settings: Settings, state: dict[str, Any]) -> None:
    path = _state_path(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def export_collaboration_bindings_bytes(settings: Settings) -> bytes | None:
    """导出当前 collaboration_bindings.json（用于随记忆 ZIP 迁移至新机）。"""
    path = _state_path(settings)
    if not path.exists():
        return None
    state = _load_state(settings)
    if not state["sessions"] and not state["bindings"]:
        return None
    return json.dumps(state, ensure_ascii=False, indent=2).encode("utf-8")


def restore_collaboration_bindings(
    session: Session,
    settings: Settings,
    raw_bytes: bytes,
) -> dict[str, int]:
    """导入记忆 ZIP 时安全恢复协作房间元数据与 Agent 绑定（仅恢复库中存在的 session 空间）。"""
    try:
        incoming = json.loads(raw_bytes.decode("utf-8"))
    except Exception:
        return {"sessions_restored": 0, "bindings_restored": 0}
    if not isinstance(incoming, dict):
        return {"sessions_restored": 0, "bindings_restored": 0}

    valid_session_ids = set(
        session.scalars(select(KnowledgeSpace.id).where(KnowledgeSpace.kind == "session")).all()
    )
    current = _load_state(settings)
    sessions_restored = 0
    bindings_restored = 0

    for sid, meta in (incoming.get("sessions") or {}).items():
        if isinstance(sid, str) and sid in valid_session_ids and isinstance(meta, dict):
            current["sessions"][sid] = meta
            sessions_restored += 1

    for key, info in (incoming.get("bindings") or {}).items():
        if not isinstance(key, str) or not isinstance(info, dict):
            continue
        sid = info.get("session_id")
        meta = current["sessions"].get(sid) if isinstance(sid, str) else None
        if isinstance(sid, str) and sid in valid_session_ids and meta and meta.get("status") == "active":
            current["bindings"][key] = info
            bindings_restored += 1

    if sessions_restored or bindings_restored:
        _save_state(settings, current)
    return {
        "sessions_restored": sessions_restored,
        "bindings_restored": bindings_restored,
    }


def _normalize_agent(agent_name: str) -> str:
    return agent_name.strip()


def _agent_key(agent_name: str) -> str:
    return agent_name.strip().lower()


def list_presets() -> list[dict[str, Any]]:
    return [dict(p) for p in BUILTIN_PRESETS]


def is_item_visible(
    item_space: Any | None,
    agent_active_session: dict[str, Any] | None,
) -> bool:
    """单一出口可见性判定（检索与 Context Pack 共用）。

    - item_space is None -> True（个人总库）
    - item_space.kind != "session" -> True（L1/L2/项目/文件夹）
    - item_space.kind == "session" -> 仅对当前绑定到该 session_id 的 Agent 可见
    """
    if item_space is None:
        return True
    if getattr(item_space, "kind", None) != "session":
        return True
    return bool(
        agent_active_session and getattr(item_space, "id", None) == agent_active_session.get("session_id")
    )


def get_layer_summary(session: Session) -> dict[str, Any]:
    """统计 L1 个人 / L2 项目 / L3 协作会话 三层记忆分布。"""
    spaces = list(session.scalars(select(KnowledgeSpace)).all())
    space_kind_map = {s.id: s.kind for s in spaces}

    counts_rows = session.execute(
        select(KnowledgeItemORM.space_id, func.count(KnowledgeItemORM.id))
        .where(KnowledgeItemORM.status != "archived")
        .group_by(KnowledgeItemORM.space_id)
    ).all()

    l1_items = 0
    l2_items = 0
    l3_items = 0
    for space_id, count in counts_rows:
        if space_id is None:
            l1_items += int(count)
            continue
        kind = space_kind_map.get(space_id, "project")
        if kind == "personal":
            l1_items += int(count)
        elif kind == "session":
            l3_items += int(count)
        else:
            l2_items += int(count)

    return {
        "l1_personal": {
            "spaces": sum(1 for s in spaces if s.kind == "personal"),
            "items": l1_items,
        },
        "l2_project": {
            "spaces": sum(1 for s in spaces if s.kind == "project"),
            "items": l2_items,
        },
        "l3_session": {
            "spaces": sum(1 for s in spaces if s.kind == "session"),
            "items": l3_items,
        },
    }


def get_collaboration_state(session: Session, settings: Settings) -> dict[str, Any]:
    """返回三层记忆汇总、内置预设、活跃/历史协作房间以及各 Agent 实时绑定表。"""
    state = _load_state(settings)
    session_spaces = {
        s.id: s
        for s in session.scalars(
            select(KnowledgeSpace).where(KnowledgeSpace.kind == "session")
        ).all()
    }
    item_counts = {
        sid: int(cnt)
        for sid, cnt in session.execute(
            select(KnowledgeItemORM.space_id, func.count(KnowledgeItemORM.id))
            .where(
                KnowledgeItemORM.space_id.in_(list(session_spaces.keys()) or ["__none__"]),
                KnowledgeItemORM.status != "archived",
            )
            .group_by(KnowledgeItemORM.space_id)
        ).all()
    }

    sessions_out: list[dict[str, Any]] = []
    for sid, meta in state["sessions"].items():
        space = session_spaces.get(sid)
        if space is None:
            continue
        bound_agents = [
            info.get("agent_name", key)
            for key, info in state["bindings"].items()
            if info.get("session_id") == sid
        ]
        sessions_out.append(
            {
                "session_id": sid,
                "space_id": sid,
                "title": meta.get("title") or space.name,
                "space_name": space.name,
                "preset_id": meta.get("preset_id"),
                "project_space_id": meta.get("project_space_id"),
                "participants": meta.get("participants") or [],
                "bound_agents": bound_agents,
                "status": meta.get("status", "active"),
                "item_count": item_counts.get(sid, 0),
                "summary_item_id": meta.get("summary_item_id"),
                "created_at": meta.get("created_at") or space.created_at.isoformat(),
                "closed_at": meta.get("closed_at"),
            }
        )
    sessions_out.sort(key=lambda item: item["created_at"], reverse=True)

    bindings_out = [
        {
            "agent_name": info.get("agent_name", key),
            "session_id": info.get("session_id"),
            "session_title": (state["sessions"].get(info.get("session_id") or "") or {}).get(
                "title"
            ),
            "updated_at": info.get("updated_at"),
        }
        for key, info in state["bindings"].items()
        if info.get("session_id") in session_spaces
    ]

    return {
        "layers": get_layer_summary(session),
        "presets": list_presets(),
        "sessions": sessions_out,
        "bindings": bindings_out,
    }


def create_collaboration_session(
    session: Session,
    settings: Settings,
    *,
    title: str,
    preset_id: str | None = None,
    participants: list[str] | None = None,
    project_space_id: str | None = None,
    auto_bind: bool = True,
) -> dict[str, Any]:
    """创建 L3 协作房间，并可选立即免重启绑定参与 Agent。"""
    if project_space_id is not None:
        proj = get_space(session, project_space_id)
        if proj is None or proj.kind != "project":
            raise ValueError("PROJECT_SPACE_NOT_FOUND")

    preset_map = {p["id"]: p for p in BUILTIN_PRESETS}
    resolved_participants: list[str] = []
    if participants is not None:
        resolved_participants = [
            _normalize_agent(a) for a in participants if a and a.strip()
        ]
    elif preset_id and preset_id in preset_map:
        resolved_participants = list(preset_map[preset_id]["participants"])

    # 去重保序
    seen: set[str] = set()
    dedup_participants: list[str] = []
    for name in resolved_participants:
        low = name.lower()
        if low not in seen:
            seen.add(low)
            dedup_participants.append(name)

    clean_title = title.strip()
    space_name = clean_title if clean_title.startswith("协作 ·") else f"协作 · {clean_title}"
    space = KnowledgeSpace(
        name=space_name[:200],
        kind="session",
        description=f"L3 协作会话（预设: {preset_id or 'custom'}）",
    )
    session.add(space)
    session.flush()

    now_iso = _utcnow_iso()
    state = _load_state(settings)
    state["sessions"][space.id] = {
        "title": clean_title,
        "preset_id": preset_id,
        "project_space_id": project_space_id,
        "participants": dedup_participants,
        "status": "active",
        "summary_item_id": None,
        "created_at": now_iso,
        "closed_at": None,
    }

    if auto_bind:
        for agent_name in dedup_participants:
            state["bindings"][_agent_key(agent_name)] = {
                "agent_name": agent_name,
                "session_id": space.id,
                "updated_at": now_iso,
            }

    _save_state(settings, state)
    return {
        "session_id": space.id,
        "space_id": space.id,
        "title": clean_title,
        "space_name": space.name,
        "preset_id": preset_id,
        "project_space_id": project_space_id,
        "participants": dedup_participants,
        "bound_agents": dedup_participants if auto_bind else [],
        "status": "active",
        "created_at": now_iso,
    }


def bind_agent_to_session(
    session: Session,
    settings: Settings,
    *,
    agent_name: str,
    session_id: str | None,
) -> dict[str, Any]:
    """免重启动态绑定/解绑单个 Agent 的当前 L3 协作房间。"""
    clean_agent = _normalize_agent(agent_name)
    if not clean_agent:
        raise ValueError("AGENT_NAME_REQUIRED")

    state = _load_state(settings)
    key = _agent_key(clean_agent)
    now_iso = _utcnow_iso()

    if session_id is None or not session_id.strip():
        state["bindings"].pop(key, None)
        _save_state(settings, state)
        return {
            "agent_name": clean_agent,
            "session_id": None,
            "bound": False,
            "updated_at": now_iso,
        }

    sid = session_id.strip()
    space = get_space(session, sid)
    meta = state["sessions"].get(sid)
    if space is None or space.kind != "session" or meta is None:
        raise KeyError("COLLAB_SESSION_NOT_FOUND")
    if meta.get("status") != "active":
        raise ValueError("COLLAB_SESSION_CLOSED")

    state["bindings"][key] = {
        "agent_name": clean_agent,
        "session_id": sid,
        "updated_at": now_iso,
    }
    participants = list(meta.get("participants") or [])
    if all(p.lower() != key for p in participants):
        participants.append(clean_agent)
        meta["participants"] = participants
    _save_state(settings, state)
    return {
        "agent_name": clean_agent,
        "session_id": sid,
        "session_title": meta.get("title") or space.name,
        "bound": True,
        "updated_at": now_iso,
    }


def clear_all_bindings(settings: Settings) -> int:
    """单人隔离模式：一键解除全部 Agent 的 L3 协作绑定。"""
    state = _load_state(settings)
    count = len(state["bindings"])
    state["bindings"] = {}
    _save_state(settings, state)
    return count


def resolve_agent_active_session(
    session: Session, settings: Settings, agent_name: str | None
) -> dict[str, Any] | None:
    """查询指定 Agent 当前实时绑定的活跃 L3 协作房间（免重启路由核心）。"""
    if not agent_name or not agent_name.strip():
        return None
    state = _load_state(settings)
    binding = state["bindings"].get(_agent_key(agent_name))
    if not binding:
        return None
    sid = binding.get("session_id")
    if not sid:
        return None
    meta = state["sessions"].get(sid)
    if not meta or meta.get("status") != "active":
        return None
    space = get_space(session, sid)
    if space is None or space.kind != "session":
        return None
    return {
        "session_id": sid,
        "space_id": sid,
        "title": meta.get("title") or space.name,
        "space_name": space.name,
        "project_space_id": meta.get("project_space_id"),
        "preset_id": meta.get("preset_id"),
        "participants": meta.get("participants") or [],
    }


def build_layered_context(
    session: Session,
    settings: Settings,
    *,
    agent_name: str,
    recent_limit: int = 5,
    max_tokens: int = 2000,
) -> dict[str, Any]:
    """按 L1(个人) + L2(绑定项目) + L3(当前协作房间) 三层隔离组装上下文，防止跨任务串味。"""
    active_session = resolve_agent_active_session(session, settings, agent_name)
    project_space = None
    if active_session and active_session.get("project_space_id"):
        candidate = get_space(session, active_session["project_space_id"])
        if candidate is not None and candidate.kind == "project":
            project_space = candidate

    base_pack = build_context_pack(
        session,
        project=project_space,
        recent_limit=recent_limit,
        max_tokens=max_tokens,
        agent_active_session=active_session,
    )

    l3_items: list[dict[str, Any]] = []
    if active_session is not None:
        rows = session.scalars(
            select(KnowledgeItemORM)
            .where(
                KnowledgeItemORM.space_id == active_session["session_id"],
                KnowledgeItemORM.status == "active",
            )
            .order_by(KnowledgeItemORM.updated_at.desc())
            .limit(recent_limit)
        ).all()
        l3_items = [
            {
                "id": r.id,
                "title": r.title,
                "content": r.content[:400],
                "updated_at": r.updated_at.isoformat() if r.updated_at else None,
            }
            for r in rows
        ]

    return {
        "agent_name": agent_name,
        "isolation_mode": "collaborative_l3" if active_session else "solo_isolated",
        "active_session": active_session,
        "l1_l2_context_pack": base_pack,
        "l3_session_items": l3_items,
    }


def close_collaboration_session(
    session: Session,
    settings: Settings,
    *,
    session_id: str,
    summary_title: str | None = None,
    summary_content: str | None = None,
    promote_to_space_id: str | None = None,
) -> dict[str, Any]:
    """结束 L3 协作房间、自动解绑全部参与 Agent，并可选沉淀纪要到 L2/L1。"""
    state = _load_state(settings)
    meta = state["sessions"].get(session_id)
    space = get_space(session, session_id)
    if meta is None or space is None or space.kind != "session":
        raise KeyError("COLLAB_SESSION_NOT_FOUND")

    now_iso = _utcnow_iso()
    meta["status"] = "closed"
    meta["closed_at"] = now_iso

    # 解绑所有指向该房间的 Agent，防止后续会话串味
    unbound_agents: list[str] = []
    for key in list(state["bindings"].keys()):
        if state["bindings"][key].get("session_id") == session_id:
            unbound_agents.append(state["bindings"][key].get("agent_name", key))
            del state["bindings"][key]

    promoted_item_id: str | None = None
    target_space_id = promote_to_space_id
    if target_space_id is None and meta.get("project_space_id"):
        target_space_id = meta["project_space_id"]

    if summary_content and summary_content.strip():
        resolved_target: str | None = None
        if target_space_id == "main" or target_space_id is None:
            personal = get_personal_space(session)
            resolved_target = personal.id if personal is not None else None
        else:
            target = get_space(session, target_space_id)
            if target is None:
                raise ValueError("PROMOTE_TARGET_NOT_FOUND")
            resolved_target = target.id

        item = KnowledgeItemORM(
            space_id=resolved_target,
            title=(summary_title or f"协作沉淀 · {meta.get('title') or space.name}")[:255],
            content=summary_content.strip(),
            status="active",
            extra_metadata=json.dumps(
                {
                    "governance": {
                        "source_agent": "collaboration-close",
                        "auto_activated_at": now_iso,
                        "promoted_from_session_id": session_id,
                    }
                },
                ensure_ascii=False,
            ),
        )
        session.add(item)
        session.flush()
        promoted_item_id = item.id
        meta["summary_item_id"] = promoted_item_id

    _save_state(settings, state)
    return {
        "session_id": session_id,
        "status": "closed",
        "closed_at": now_iso,
        "unbound_agents": unbound_agents,
        "promoted_item_id": promoted_item_id,
    }
