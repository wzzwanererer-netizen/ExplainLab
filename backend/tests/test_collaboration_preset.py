from __future__ import annotations

import json

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.mcp_server import ExplainLabMCPServer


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
