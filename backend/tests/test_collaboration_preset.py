from __future__ import annotations

import base64
import json
from io import BytesIO
from zipfile import ZipFile

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db.session import session_scope
from app.mcp_server import ExplainLabMCPServer
from app.models import KnowledgeItemORM, KnowledgeSpace
from app.services.collaboration_preset import COLLAB_STATE_FILENAME


def _call_mcp(client: TestClient, name: str, arguments: dict) -> dict:
    server = ExplainLabMCPServer(client=client)
    resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        }
    )
    assert resp is not None
    assert resp["result"]["isError"] is False, resp["result"]
    return json.loads(resp["result"]["content"][0]["text"])


def test_three_layer_memory_and_restart_free_collaboration_preset(
    settings: Settings, client: TestClient
) -> None:
    settings.explainlab_trusted_agents = "Antigravity,Codex,Claude"

    # 创建 L2 项目空间
    project = client.post(
        "/api/spaces", json={"name": "ExplainLab V3.2", "description": "三层记忆与预设协作项目"}
    ).raise_for_status().json()

    # 1) 启动 dev-pair 协作预设（免重启自动绑定 Antigravity + Codex）
    started = _call_mcp(
        client,
        "explainlab_start_collaboration",
        {
            "title": "阶段4前后端联调",
            "preset_id": "dev-pair",
            "project_space_id": project["id"],
        },
    )
    session_id = started["session_id"]
    assert started["status"] == "active"
    assert started["bound_agents"] == ["Antigravity", "Codex"]

    # 2) Antigravity 写入 space_id="session"，自动路由到当前 L3 协作房间
    recorded = _call_mcp(
        client,
        "explainlab_record_knowledge",
        {
            "title": "联调接口约定",
            "content": "前端通过 /api/memory/collaboration/state 读取三层记忆和免重启绑定表。",
            "space_id": "session",
            "agent_name": "Antigravity",
        },
    )
    assert recorded["recorded"] is True
    assert recorded["item"]["space_id"] == session_id
    assert recorded["item"]["status"] == "active"

    # 3) Codex 免重启直接拉取三层上下文 -> 看到 L3 协作房间内容
    codex_ctx = _call_mcp(
        client,
        "explainlab_get_collaboration_context",
        {"agent_name": "Codex"},
    )
    assert codex_ctx["isolation_mode"] == "collaborative_l3"
    assert codex_ctx["active_session"]["session_id"] == session_id
    assert any(item["title"] == "联调接口约定" for item in codex_ctx["l3_session_items"])

    # 4) 未绑定的 Claude 拉取上下文 -> 严格隔离（不串味）
    claude_ctx = _call_mcp(
        client,
        "explainlab_get_collaboration_context",
        {"agent_name": "Claude"},
    )
    assert claude_ctx["isolation_mode"] == "solo_isolated"
    assert claude_ctx["active_session"] is None
    assert claude_ctx["l3_session_items"] == []

    # 5) 动态免重启将 Claude 拉入同一协作房间 -> 立刻共享 L3 上下文；解绑后立刻隔离
    bound = _call_mcp(
        client,
        "explainlab_bind_collaboration",
        {"agent_name": "Claude", "session_id": session_id},
    )
    assert bound["bound"] is True
    claude_joined = _call_mcp(
        client,
        "explainlab_get_collaboration_context",
        {"agent_name": "Claude"},
    )
    assert claude_joined["isolation_mode"] == "collaborative_l3"
    assert len(claude_joined["l3_session_items"]) == 1

    unbound = _call_mcp(
        client,
        "explainlab_bind_collaboration",
        {"agent_name": "Claude", "session_id": None},
    )
    assert unbound["bound"] is False

    # 检查三层统计
    state = client.get("/api/memory/collaboration/state").raise_for_status().json()
    assert state["layers"]["l3_session"]["spaces"] == 1
    assert state["layers"]["l3_session"]["items"] == 1
    assert len(state["presets"]) >= 4

    # 6) 结束协作房间 -> 自动解绑 Antigravity/Codex 并沉淀纪要到 L2 项目空间
    closed = _call_mcp(
        client,
        "explainlab_close_collaboration",
        {
            "session_id": session_id,
            "summary_title": "阶段4联调总结",
            "summary_content": "三层记忆与免重启预设协作接口已全量打通并验证通过。",
            "promote_to_space_id": project["id"],
        },
    )
    assert closed["status"] == "closed"
    assert set(closed["unbound_agents"]) == {"Antigravity", "Codex"}
    assert closed["promoted_item_id"] is not None

    # 结束后 Codex 回归独立隔离态
    codex_after = _call_mcp(
        client,
        "explainlab_get_collaboration_context",
        {"agent_name": "Codex"},
    )
    assert codex_after["isolation_mode"] == "solo_isolated"

    # 沉淀纪要已自动生效并可在 L2 项目空间检索命中
    hit = client.get(
        "/api/search",
        params={"query": "阶段4联调总结", "space_id": project["id"]},
    ).raise_for_status().json()
    assert any(r["item_id"] == closed["promoted_item_id"] for r in hit["results"])


def test_clear_all_collaboration_bindings(client: TestClient) -> None:
    created = client.post(
        "/api/memory/collaboration/sessions",
        json={"title": "临时排查", "preset_id": "full-squad"},
    ).raise_for_status().json()
    assert len(created["bound_agents"]) == 4

    cleared = client.post("/api/memory/collaboration/bindings/clear").raise_for_status().json()
    assert cleared["cleared"] == 4

    state = client.get("/api/memory/collaboration/state").raise_for_status().json()
    assert state["bindings"] == []


def _seed_session_item(client: TestClient, title: str, participants: list[str], item_title: str, item_content: str) -> tuple[str, str]:
    sess = client.post(
        "/api/memory/collaboration/sessions",
        json={"title": title, "participants": participants, "auto_bind": True},
    ).raise_for_status().json()
    item = client.post(
        "/api/knowledge",
        json={"title": item_title, "content": item_content, "space_id": sess["session_id"]},
    ).raise_for_status().json()
    client.patch(f"/api/knowledge/{item['id']}", json={"status": "active"}).raise_for_status()
    return sess["session_id"], item["id"]


def test_l3_session_invisible_to_unbound_agent_in_search(client: TestClient) -> None:
    """a) 会话 A 有 1 条 active，agent 未绑定任何会话 -> 检索不到它，且 session_isolated 计数为 1。"""
    _seed_session_item(
        client,
        "机密会话A",
        ["Antigravity"],
        "会话A专属密钥策略",
        "会话A内部联调令牌轮换方案 alpha-secret-901",
    )

    # MCP 检索（未绑定任何会话的 Claude）
    mcp_res = _call_mcp(
        client,
        "explainlab_search_knowledge",
        {"query": "会话A专属密钥策略", "agent_name": "Claude"},
    )
    assert mcp_res["count"] == 0
    assert mcp_res["results"] == []
    assert mcp_res["guardrails"]["filtered_out"]["session_isolated"] == 1

    # HTTP /api/search（未绑定会话的匿名或 Claude 视角）
    http_res = client.get(
        "/api/search", params={"query": "会话A专属密钥策略", "agent_name": "Claude"}
    ).raise_for_status().json()
    assert http_res["count"] == 0
    assert http_res["results"] == []
    assert http_res["guardrails"]["filtered_out"]["session_isolated"] == 1


def test_l3_session_visible_to_member_and_isolated_from_other_session(client: TestClient) -> None:
    """b) agent 绑定会话 A -> 能检索到；改绑会话 B -> 检索不到 A 的。"""
    sess_a, item_a = _seed_session_item(
        client,
        "会话A",
        ["Codex"],
        "会话A架构蓝图",
        "会话A独占架构设计细节 blueprint-alpha",
    )
    sess_b, _ = _seed_session_item(
        client,
        "会话B",
        ["Cursor"],
        "会话B排错记录",
        "会话B独立排错日志 debug-beta",
    )

    # Codex 当前绑定会话 A -> MCP 与 HTTP 均可检索到会话 A 条目
    hit_a_mcp = _call_mcp(
        client,
        "explainlab_search_knowledge",
        {"query": "会话A架构蓝图", "agent_name": "Codex"},
    )
    assert hit_a_mcp["count"] == 1
    assert hit_a_mcp["results"][0]["item_id"] == item_a
    assert "session_isolated" not in hit_a_mcp["guardrails"]["filtered_out"]

    hit_a_http = client.get(
        "/api/search", params={"query": "会话A架构蓝图", "agent_name": "Codex"}
    ).raise_for_status().json()
    assert hit_a_http["count"] == 1
    assert hit_a_http["results"][0]["item_id"] == item_a

    # Codex 动态免重启改绑至会话 B -> 立刻检索不到会话 A 的条目
    client.post(
        "/api/memory/collaboration/bindings",
        json={"agent_name": "Codex", "session_id": sess_b},
    ).raise_for_status()
    assert sess_a != sess_b

    blocked_mcp = _call_mcp(
        client,
        "explainlab_search_knowledge",
        {"query": "会话A架构蓝图", "agent_name": "Codex"},
    )
    assert blocked_mcp["count"] == 0
    assert blocked_mcp["results"] == []
    assert blocked_mcp["guardrails"]["filtered_out"]["session_isolated"] == 1

    blocked_http = client.get(
        "/api/search", params={"query": "会话A架构蓝图", "agent_name": "Codex"}
    ).raise_for_status().json()
    assert blocked_http["count"] == 0
    assert blocked_http["guardrails"]["filtered_out"]["session_isolated"] == 1


def test_l3_session_item_excluded_from_unbound_agent_context_pack(client: TestClient) -> None:
    """c) 会话 A 的条目不出现在未绑定 agent 的 context pack 里；绑定会话 A 的成员可见。"""
    _seed_session_item(
        client,
        "会话A上下文隔离",
        ["Antigravity"],
        "会话A私密结论",
        "仅限会话A成员可见的内部结论 ctx-secret-a",
    )
    # 写入一条 L1 个人总库生效条目作为对照
    l1_item = client.post(
        "/api/knowledge",
        json={"title": "个人通用规范", "content": "全端共享的个人通用规范 ctx-public-l1"},
    ).raise_for_status().json()
    client.patch(f"/api/knowledge/{l1_item['id']}", json={"status": "active"}).raise_for_status()

    # 未绑定任何会话的 Claude 拉取 context pack -> 包含 L1，不包含会话 A
    unbound_pack = _call_mcp(
        client,
        "explainlab_get_context_pack",
        {"agent_name": "Claude", "recent_limit": 10},
    )
    assert "个人通用规范" in unbound_pack["context"]
    assert "会话A私密结论" not in unbound_pack["context"]
    assert "ctx-secret-a" not in unbound_pack["context"]

    # 绑定了会话 A 的 Antigravity 拉取 context pack -> 同时包含 L1 与会话 A
    member_pack = _call_mcp(
        client,
        "explainlab_get_context_pack",
        {"agent_name": "Antigravity", "recent_limit": 10},
    )
    assert "个人通用规范" in member_pack["context"]
    assert "会话A私密结论" in member_pack["context"]


def test_archive_export_and_import_restores_collaboration_bindings(
    settings: Settings, client: TestClient
) -> None:
    """换机迁移：导出 ZIP 携带 collaboration_bindings.json，清空后导入完整恢复会话绑定与隔离。"""
    sess_id, item_id = _seed_session_item(
        client,
        "跨机迁移会话",
        ["Codex"],
        "迁移会话专属条目",
        "验证换机导入后 Codex 仍自动绑定该会话 migrate-l3-888",
    )

    exported = client.get("/api/memory/archive").raise_for_status().content
    with ZipFile(BytesIO(exported)) as zf:
        assert COLLAB_STATE_FILENAME in zf.namelist()

    # 模拟换机：清空所有知识与 session 空间，并删除本地 collaboration_bindings.json
    with session_scope() as session:
        session.query(KnowledgeItemORM).delete()
        session.query(KnowledgeSpace).filter(KnowledgeSpace.kind == "session").delete()
    bindings_file = settings.data_dir / COLLAB_STATE_FILENAME
    if bindings_file.exists():
        bindings_file.unlink()

    # 新机导入 ZIP
    imported = client.post(
        "/api/memory/archive",
        json={"archive_base64": base64.b64encode(exported).decode("ascii")},
    ).raise_for_status().json()
    assert imported["collaboration_restored"] == {
        "sessions_restored": 1,
        "bindings_restored": 1,
    }

    # 导入后 Codex 的绑定已自动恢复，能搜到该 L3 条目；未绑定的 Claude 仍隔离不可见
    codex_hit = client.get(
        "/api/search", params={"query": "迁移会话专属条目", "agent_name": "Codex"}
    ).raise_for_status().json()
    assert codex_hit["count"] == 1
    assert codex_hit["results"][0]["item_id"] == item_id

    claude_miss = client.get(
        "/api/search", params={"query": "迁移会话专属条目", "agent_name": "Claude"}
    ).raise_for_status().json()
    assert claude_miss["count"] == 0
    assert claude_miss["guardrails"]["filtered_out"]["session_isolated"] == 1

    state = client.get("/api/memory/collaboration/state").raise_for_status().json()
    assert any(b["agent_name"] == "Codex" and b["session_id"] == sess_id for b in state["bindings"])


