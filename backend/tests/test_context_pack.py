from __future__ import annotations

import json
from uuid import UUID

from fastapi.testclient import TestClient

from app.db.session import session_scope
from app.mcp_server import ExplainLabMCPServer
from app.services.repositories_v2 import SQLAlchemyTagRepository


def test_context_pack_contains_active_entries_and_bounds_utf8_budget(client: TestClient) -> None:
    project = client.post("/api/spaces", json={
        "name": "迭代项目", "description": "项目说明",
    }).raise_for_status().json()

    def add(title: str, content: str, *, active: bool = True, space_id: str | None = None) -> UUID:
        item = client.post(
            "/api/knowledge", json={"title": title, "content": content, "space_id": space_id},
        ).raise_for_status().json()
        if active:
            response = client.patch(f"/api/knowledge/{item['id']}", json={"status": "active"})
            assert response.raise_for_status().json()["status"] == "active"
        return UUID(item["id"])

    preference = add("常用偏好", "先提供代码示例 api_key=context-fixture-value")
    project_summary = add("阶段摘要", "当前处理迁移", space_id=project["id"])
    add("草稿条目", "禁止进入自动上下文", active=False)
    add("近期知识", "正文样例" * 1800)
    with session_scope() as session:
        tags = SQLAlchemyTagRepository(session)
        tags.set_item_tags(preference, ["偏好"])
        tags.set_item_tags(project_summary, ["project-summary"])

    arguments = {"project_space_id": project["id"], "recent_limit": 1, "max_tokens": 500}
    server = ExplainLabMCPServer(client=client)
    response = server.handle_message({
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "explainlab_get_context_pack", "arguments": arguments},
    })
    assert response is not None and response["result"]["isError"] is False
    pack = json.loads(response["result"]["content"][0]["text"])
    text = pack["context"]
    assert all(term in text for term in (
        "常用偏好", "项目说明", "阶段摘要", "近期知识", "[已脱敏]",
    ))
    assert all(term not in text for term in ("草稿条目", "context-fixture-value"))
    assert len(text) == pack["characters"] <= 2000
    assert len(text.encode()) == pack["token_upper_bound"] <= 500
    assert client.get(
        "/api/memory/context-pack", params={"max_tokens": 1},
    ).raise_for_status().json()["token_upper_bound"] <= 1
