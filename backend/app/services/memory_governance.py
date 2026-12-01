"""V3.2 阶段 3 · 记忆治理服务（信任分级写入、24h 快速降级、0.92 去重护栏、健康度巡检）。

设计约束：
- 零新增外部依赖，完全基于标准库与现有 SQLAlchemy 模型（extra_metadata JSON 文本列，双数据库方言兼容）。
- 不自动覆盖或合并疑似重复条目，仅返回候选与建议动作。
- 否定词 / 数值 / 日期 / 版本号存在差异时，强制不判重（防止“允许/禁止”“100/200”误合并）。
"""

from __future__ import annotations

import json
import math
import re
from datetime import UTC, datetime, timedelta
from difflib import SequenceMatcher
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import KnowledgeItemORM, KnowledgeVectorORM

DEFAULT_DEDUP_THRESHOLD = 0.92
DEFAULT_DEMOTE_WINDOW_HOURS = 24
DEFAULT_STALE_DAYS = 30

# 否定与极性限定词（任一差异即视为语义反转，强制不判重）
_ZH_NEGATION_TOKENS = (
    "严禁",
    "禁止",
    "不得",
    "不能",
    "不要",
    "不可",
    "不是",
    "没有",
    "未",
    "不",
    "错误",
    "取消",
    "除了",
    "拒绝",
    "关闭",
    "禁用",
)
_EN_NEGATION_RE = re.compile(
    r"\b(?:not|no|never|forbid|forbidden|prohibit|prohibited|disallow|disable|disabled|false|without|cancel|cancelled|canceled|deny|denied|reject|rejected)\b",
    re.IGNORECASE,
)
# 数值、金额、日期、版本号提取（顺序优先匹配复合模式）
_NUMERIC_TOKEN_RE = re.compile(
    r"(?:v?\d+(?:\.\d+){1,3}"
    r"|\d{4}[-/年]\d{1,2}(?:[-/月]\d{1,2}日?)?"
    r"|[¥$€£]?\d+(?:,\d{3})*(?:\.\d+)?%?)",
    re.IGNORECASE,
)
_WHITESPACE_RE = re.compile(r"\s+")


def _utcnow() -> datetime:
    return datetime.now(UTC)


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _load_extra_metadata(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _dump_extra_metadata(meta: dict[str, Any]) -> str:
    return json.dumps(meta, ensure_ascii=False, sort_keys=True)


def is_trusted_agent(source_agent: str | None, settings: Settings) -> bool:
    """判断写入来源是否属于受信任写入方（用户手动写入或 EXPLAINLAB_TRUSTED_AGENTS 名单内）。"""
    if source_agent is None:
        return True
    cleaned = source_agent.strip()
    if not cleaned or cleaned.lower() == "user":
        return True
    trusted_lower = {name.lower() for name in settings.trusted_agents}
    return cleaned.lower() in trusted_lower


def resolve_initial_status(
    source_agent: str | None,
    settings: Settings,
    *,
    explicit_activate: bool | None = None,
) -> tuple[str, bool]:
    """根据显式参数与信任分级决定新条目初始状态，返回 (status, auto_activated)。"""
    if explicit_activate is True:
        return ("active", True)
    if explicit_activate is False:
        return ("draft", False)
    if is_trusted_agent(source_agent, settings):
        return ("active", True)
    return ("draft", False)


def mark_governance_metadata(
    row: KnowledgeItemORM,
    *,
    source_agent: str | None,
    auto_activated: bool,
    now: datetime | None = None,
) -> None:
    """在 extra_metadata 中记录治理溯源字段（source_agent 与 auto_activated_at）。"""
    meta = _load_extra_metadata(row.extra_metadata)
    gov = dict(meta.get("governance") or {})
    if source_agent and source_agent.strip():
        gov["source_agent"] = source_agent.strip()
    elif "source_agent" not in gov:
        gov["source_agent"] = "user"
    if auto_activated and row.status == "active":
        gov["auto_activated_at"] = _as_utc(now or _utcnow()).isoformat()
    meta["governance"] = gov
    row.extra_metadata = _dump_extra_metadata(meta)


def demote_recent_item(
    session: Session,
    item_id: str,
    *,
    reason: str | None = None,
    now: datetime | None = None,
    window_hours: int = DEFAULT_DEMOTE_WINDOW_HOURS,
) -> dict[str, Any]:
    """在 24 小时快速降级窗口内将 active 条目一键降回 draft，立即退出默认检索。"""
    row = session.get(KnowledgeItemORM, item_id)
    if row is None:
        raise KeyError("ITEM_NOT_FOUND")
    if row.status != "active":
        raise ValueError("ITEM_NOT_ACTIVE")

    current_time = _as_utc(now or _utcnow())
    meta = _load_extra_metadata(row.extra_metadata)
    gov = dict(meta.get("governance") or {})
    anchor_raw = gov.get("auto_activated_at")
    if isinstance(anchor_raw, str):
        try:
            anchor = _as_utc(datetime.fromisoformat(anchor_raw))
        except ValueError:
            anchor = _as_utc(row.created_at)
    else:
        anchor = _as_utc(row.created_at)

    if current_time - anchor > timedelta(hours=window_hours):
        raise PermissionError("DEMOTE_WINDOW_EXPIRED")

    row.status = "draft"
    row.updated_at = current_time
    gov["demoted_at"] = current_time.isoformat()
    if reason and reason.strip():
        gov["demote_reason"] = reason.strip()[:200]
    meta["governance"] = gov
    row.extra_metadata = _dump_extra_metadata(meta)
    session.flush()

    return {
        "item_id": row.id,
        "title": row.title,
        "status": row.status,
        "demoted_at": gov["demoted_at"],
        "source_agent": gov.get("source_agent"),
    }


def extract_guard_tokens(text: str) -> dict[str, list[str]]:
    """提取用于防误判重的否定词与数值/日期/版本特征。"""
    negations: list[str] = []
    # 中文否定词按长词优先扫描，避免“禁止”与“不”互相覆盖遗漏
    cursor = text
    for kw in _ZH_NEGATION_TOKENS:
        count = cursor.count(kw)
        if count > 0:
            negations.extend([kw] * count)
            cursor = cursor.replace(kw, " ")
    for m in _EN_NEGATION_RE.finditer(text):
        negations.append(m.group(0).lower())
    negations.sort()

    numbers = sorted(m.group(0).lower().replace(",", "") for m in _NUMERIC_TOKEN_RE.finditer(text))
    return {"negations": negations, "numbers": numbers}


def has_guard_conflict(text_a: str, text_b: str) -> tuple[bool, list[str]]:
    """若两条正文在否定词或数值/日期/版本号上不同，返回 (True, reasons)，强制不判重。"""
    tok_a = extract_guard_tokens(text_a)
    tok_b = extract_guard_tokens(text_b)
    reasons: list[str] = []
    if tok_a["negations"] != tok_b["negations"]:
        reasons.append("negation_difference")
    if tok_a["numbers"] != tok_b["numbers"]:
        reasons.append("numeric_or_date_difference")
    return (bool(reasons), reasons)


def _normalize_for_similarity(text: str) -> str:
    return _WHITESPACE_RE.sub(" ", text.strip().lower())


def _char_trigram_cosine(a: str, b: str) -> float:
    if len(a) < 3 or len(b) < 3:
        return 1.0 if a == b and a else 0.0
    counts_a: dict[str, int] = {}
    for i in range(len(a) - 2):
        gram = a[i : i + 3]
        counts_a[gram] = counts_a.get(gram, 0) + 1
    counts_b: dict[str, int] = {}
    for i in range(len(b) - 2):
        gram = b[i : i + 3]
        counts_b[gram] = counts_b.get(gram, 0) + 1
    dot = sum(v * counts_b.get(k, 0) for k, v in counts_a.items())
    if dot == 0:
        return 0.0
    norm_a = math.sqrt(sum(v * v for v in counts_a.values()))
    norm_b = math.sqrt(sum(v * v for v in counts_b.values()))
    return dot / (norm_a * norm_b) if norm_a > 0 and norm_b > 0 else 0.0


def compute_text_similarity(text_a: str, text_b: str) -> float:
    """计算中英文兼容的规范化文本相似度（0.0–1.0）。"""
    norm_a = _normalize_for_similarity(text_a)
    norm_b = _normalize_for_similarity(text_b)
    if not norm_a or not norm_b:
        return 0.0
    if norm_a == norm_b:
        return 1.0
    seq_ratio = SequenceMatcher(None, norm_a, norm_b).ratio()
    tri_cos = _char_trigram_cosine(norm_a, norm_b)
    return round(max(seq_ratio, tri_cos), 4)


def _vector_cosine(vec_a: list[float], vec_b: list[float]) -> float:
    if not vec_a or len(vec_a) != len(vec_b):
        return 0.0
    dot = sum(x * y for x, y in zip(vec_a, vec_b, strict=False))
    na = math.sqrt(sum(x * x for x in vec_a))
    nb = math.sqrt(sum(y * y for y in vec_b))
    return dot / (na * nb) if na > 0 and nb > 0 else 0.0


def check_duplicates(
    session: Session,
    *,
    title: str,
    content: str,
    space_id: str | None,
    threshold: float = DEFAULT_DEDUP_THRESHOLD,
    exclude_id: str | None = None,
    limit: int = 5,
) -> dict[str, Any]:
    """在同空间内检测疑似重复条目；只提示不自动合并，且受否定词/数值硬规则保护。"""
    stmt = select(KnowledgeItemORM).where(KnowledgeItemORM.status != "archived")
    if space_id is None:
        stmt = stmt.where(KnowledgeItemORM.space_id.is_(None))
    else:
        stmt = stmt.where(KnowledgeItemORM.space_id == space_id)

    rows = session.scalars(stmt).all()
    suspected: list[dict[str, Any]] = []
    guard_protected: list[dict[str, Any]] = []

    candidate_full = f"{title}\n{content}".strip()
    for row in rows:
        if exclude_id and row.id == exclude_id:
            continue
        existing_full = f"{row.title}\n{row.content}".strip()
        sim = max(
            compute_text_similarity(content, row.content),
            compute_text_similarity(candidate_full, existing_full),
        )
        if sim < threshold:
            continue

        conflict, reasons = has_guard_conflict(candidate_full, existing_full)
        if conflict:
            guard_protected.append(
                {
                    "item_id": row.id,
                    "title": row.title,
                    "similarity": round(sim, 4),
                    "guard_reasons": reasons,
                }
            )
            continue

        suspected.append(
            {
                "item_id": row.id,
                "title": row.title,
                "status": row.status,
                "similarity": round(sim, 4),
                "snippet": row.content[:140],
                "suggested_actions": ["skip_duplicate", "update_existing", "create_separate"],
            }
        )

    suspected.sort(key=lambda item: item["similarity"], reverse=True)
    return {
        "has_duplicates": bool(suspected),
        "threshold": threshold,
        "suspected_duplicates": suspected[:limit],
        "guard_protected": guard_protected[:limit],
    }


def record_search_hits(
    session: Session,
    item_ids: list[str],
    *,
    now: datetime | None = None,
) -> int:
    """记录检索命中次数与最近命中时间，用于后续健康度与过期识别。"""
    if not item_ids:
        return 0
    unique_ids = list(dict.fromkeys(str(i) for i in item_ids if i))
    rows = session.scalars(
        select(KnowledgeItemORM).where(KnowledgeItemORM.id.in_(unique_ids))
    ).all()
    ts = _as_utc(now or _utcnow()).isoformat()
    updated = 0
    for row in rows:
        meta = _load_extra_metadata(row.extra_metadata)
        gov = dict(meta.get("governance") or {})
        gov["hit_count"] = int(gov.get("hit_count") or 0) + 1
        gov["last_hit_at"] = ts
        meta["governance"] = gov
        row.extra_metadata = _dump_extra_metadata(meta)
        updated += 1
    if updated:
        session.flush()
    return updated


def build_governance_health(
    session: Session,
    *,
    space_id: str | None = None,
    stale_days: int = DEFAULT_STALE_DAYS,
    dedup_threshold: float = DEFAULT_DEDUP_THRESHOLD,
    now: datetime | None = None,
    max_items: int = 50,
) -> dict[str, Any]:
    """生成记忆健康度报告：重复候选、长期未命中/待复查条目、24h 可降级条目。"""
    current_time = _as_utc(now or _utcnow())
    stale_cutoff = current_time - timedelta(days=stale_days)
    demote_cutoff = current_time - timedelta(hours=DEFAULT_DEMOTE_WINDOW_HOURS)

    stmt = select(KnowledgeItemORM).where(KnowledgeItemORM.status != "archived")
    if space_id is not None:
        stmt = stmt.where(KnowledgeItemORM.space_id == space_id)
    rows = session.scalars(stmt).all()

    # 加载已有向量以辅助同空间重复识别（可选）
    vec_map: dict[str, list[float]] = {}
    if rows:
        vec_rows = session.scalars(
            select(KnowledgeVectorORM).where(
                KnowledgeVectorORM.item_id.in_([r.id for r in rows])
            )
        ).all()
        for vr in vec_rows:
            try:
                parsed_vec = json.loads(vr.vector_json)
                if isinstance(parsed_vec, list):
                    vec_map[vr.item_id] = [float(x) for x in parsed_vec]
            except Exception:
                continue

    active_count = 0
    draft_count = 0
    never_hit_count = 0
    stale_candidates: list[dict[str, Any]] = []
    recent_auto_activated: list[dict[str, Any]] = []

    by_space: dict[str | None, list[KnowledgeItemORM]] = {}
    for row in rows:
        by_space.setdefault(row.space_id, []).append(row)
        if row.status == "active":
            active_count += 1
        else:
            draft_count += 1

        meta = _load_extra_metadata(row.extra_metadata)
        gov = meta.get("governance") if isinstance(meta.get("governance"), dict) else {}
        hit_count = int(gov.get("hit_count") or 0)
        if hit_count == 0:
            never_hit_count += 1

        last_hit_raw = gov.get("last_hit_at")
        last_activity = _as_utc(row.updated_at or row.created_at)
        if isinstance(last_hit_raw, str):
            try:
                last_hit_dt = _as_utc(datetime.fromisoformat(last_hit_raw))
                if last_hit_dt > last_activity:
                    last_activity = last_hit_dt
            except ValueError:
                pass

        if row.status == "active" and last_activity < stale_cutoff:
            stale_candidates.append(
                {
                    "item_id": row.id,
                    "title": row.title,
                    "space_id": row.space_id,
                    "hit_count": hit_count,
                    "last_activity_at": last_activity.isoformat(),
                    "source_agent": gov.get("source_agent"),
                }
            )

        auto_at_raw = gov.get("auto_activated_at")
        if row.status == "active" and isinstance(auto_at_raw, str):
            try:
                auto_dt = _as_utc(datetime.fromisoformat(auto_at_raw))
                if auto_dt >= demote_cutoff:
                    recent_auto_activated.append(
                        {
                            "item_id": row.id,
                            "title": row.title,
                            "space_id": row.space_id,
                            "source_agent": gov.get("source_agent"),
                            "auto_activated_at": auto_dt.isoformat(),
                        }
                    )
            except ValueError:
                pass

    duplicate_pairs: list[dict[str, Any]] = []
    for sp_rows in by_space.values():
        n = len(sp_rows)
        for i in range(n):
            a = sp_rows[i]
            full_a = f"{a.title}\n{a.content}".strip()
            for j in range(i + 1, n):
                b = sp_rows[j]
                full_b = f"{b.title}\n{b.content}".strip()
                sim = max(
                    compute_text_similarity(a.content, b.content),
                    compute_text_similarity(full_a, full_b),
                )
                if a.id in vec_map and b.id in vec_map:
                    sim = max(sim, round(_vector_cosine(vec_map[a.id], vec_map[b.id]), 4))
                if sim < dedup_threshold:
                    continue
                conflict, _ = has_guard_conflict(full_a, full_b)
                if conflict:
                    continue
                duplicate_pairs.append(
                    {
                        "space_id": a.space_id,
                        "similarity": round(sim, 4),
                        "item_a": {"id": a.id, "title": a.title, "status": a.status},
                        "item_b": {"id": b.id, "title": b.title, "status": b.status},
                    }
                )

    duplicate_pairs.sort(key=lambda pair: pair["similarity"], reverse=True)
    stale_candidates.sort(key=lambda item: item["last_activity_at"])

    return {
        "summary": {
            "total_items": len(rows),
            "active_items": active_count,
            "draft_items": draft_count,
            "never_hit_items": never_hit_count,
            "stale_items": len(stale_candidates),
            "duplicate_pairs": len(duplicate_pairs),
            "demotable_recent_items": len(recent_auto_activated),
        },
        "stale_days": stale_days,
        "dedup_threshold": dedup_threshold,
        "duplicate_pairs": duplicate_pairs[:max_items],
        "stale_candidates": stale_candidates[:max_items],
        "recent_auto_activated": recent_auto_activated[:max_items],
    }
