"""ExplainLab 本地 MCP Server 单元测试（不依赖外部网络，用 MockTransport 验证完整协议）。"""

from __future__ import annotations

import json
from collections.abc import Sequence
from math import sqrt
from typing import Any

import httpx
from fastapi.testclient import TestClient

from app.dependencies import get_embedder
from app.mcp_server import ExplainLabMCPServer


def _make_server(
    handler: Any,
) -> ExplainLabMCPServer:
    transport = httpx.MockTransport(handler)
    client = httpx.Client(base_url="http://explainlab.local", transport=transport)
    return ExplainLabMCPServer(api_url="http://explainlab.local", client=client)


def test_mcp_initialize_and_tools_list() -> None:
    server = _make_server(lambda req: httpx.Response(200, json={}))
    init_resp = server.handle_message(
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}
    )
    assert init_resp is not None
    assert init_resp["result"]["serverInfo"]["name"] == "explainlab-mcp"
    assert "tools" in init_resp["result"]["capabilities"]

    # notifications/initialized 无 id，不应返回响应
    assert (
        server.handle_message({"jsonrpc": "2.0", "method": "notifications/initialized"})
        is None
    )

    tools_resp = server.handle_message({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
    assert tools_resp is not None
    names = {t["name"] for t in tools_resp["result"]["tools"]}
    assert "explainlab_record_knowledge" in names
    assert "explainlab_search_knowledge" in names
    assert "explainlab_link_knowledge" in names


def test_mcp_record_knowledge_creates_agent_space_item_source_and_relation() -> None:
    calls: list[tuple[str, str, dict[str, Any] | None]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content.decode("utf-8")) if req.content else None
        calls.append((req.method, req.url.path, body))
        if req.method == "GET" and req.url.path == "/api/spaces":
            return httpx.Response(
                200,
                json=[{"id": "sp-main", "name": "个人总知识库", "kind": "personal"}],
            )
        if req.method == "POST" and req.url.path == "/api/spaces":
            return httpx.Response(
                201,
                json={"id": "sp-cursor", "name": body["name"], "kind": "project"},
            )
        if req.method == "POST" and req.url.path == "/api/knowledge":
            assert body["space_id"] == "sp-cursor"
            return httpx.Response(
                201,
                json={
                    "id": "k-new",
                    "space_id": body["space_id"],
                    "title": body["title"],
                    "content": body["content"],
                    "status": "draft",
                },
            )
        if req.method == "POST" and req.url.path == "/api/knowledge/k-new/sources":
            return httpx.Response(201, json={"id": "src-1", **body})
        if req.method == "PATCH" and req.url.path == "/api/knowledge/k-new":
            return httpx.Response(
                200,
                json={
                    "id": "k-new",
                    "space_id": "sp-cursor",
                    "title": "MCP 测试笔记",
                    "content": "内容",
                    "status": "active",
                },
            )
        if req.method == "POST" and req.url.path == "/api/knowledge/k-new/relations":
            return httpx.Response(201, json={"id": "rel-1", **body})
        return httpx.Response(404)

    server = _make_server(handler)
    resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "explainlab_record_knowledge",
                "arguments": {
                    "title": "MCP 测试笔记",
                    "content": "由 Cursor 总结的踩坑记录",
                    "agent_name": "Cursor",
                    "activate": True,
                    "related_to": [{"target_id": "k-old", "relation_type": "depends_on"}],
                },
            },
        }
    )
    assert resp is not None
    assert resp["result"]["isError"] is False
    payload = json.loads(resp["result"]["content"][0]["text"])
    assert payload["recorded"] is True
    assert payload["space"]["name"] == "Agent · Cursor"
    assert payload["item"]["space_id"] == "sp-cursor"
    assert payload["item"]["status"] == "active"
    assert payload["source_ref"]["uri"] == "agent://Cursor"
    assert len(payload["relations_created"]) == 1
    assert [c[1] for c in calls] == [
        "/api/spaces",
        "/api/spaces",
        "/api/knowledge",
        "/api/knowledge/k-new/sources",
        "/api/knowledge/k-new",
        "/api/knowledge/k-new/relations",
    ]


def test_mcp_update_knowledge_respects_review_gate_202() -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        if req.method == "PATCH" and req.url.path == "/api/knowledge/k-active":
            return httpx.Response(
                202,
                json={"id": "rev-1", "item_id": "k-active", "status": "pending"},
            )
        return httpx.Response(404)

    server = _make_server(handler)
    resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {
                "name": "explainlab_update_knowledge",
                "arguments": {"item_id": "k-active", "title": "修改后标题"},
            },
        }
    )
    assert resp is not None
    assert resp["result"]["isError"] is False
    payload = json.loads(resp["result"]["content"][0]["text"])
    assert payload["applied"] is False
    assert payload["submitted_for_review"] is True
    assert payload["review"]["id"] == "rev-1"


def test_mcp_search_and_backend_unreachable_error() -> None:
    def ok_handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/api/search":
            assert req.url.params["query"] == "知识图谱"
            return httpx.Response(200, json={"hits": [{"item_id": "k1", "title": "知识图谱"}]})
        return httpx.Response(404)

    server = _make_server(ok_handler)
    resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": {
                "name": "explainlab_search_knowledge",
                "arguments": {"query": "知识图谱", "mode": "hybrid"},
            },
        }
    )
    assert resp is not None
    assert resp["result"]["isError"] is False
    assert "知识图谱" in resp["result"]["content"][0]["text"]

    # 后端不可达时优雅返回 isError=True，不崩溃
    def fail_handler(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=req)

    down_server = _make_server(fail_handler)
    down_resp = down_server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 13,
            "method": "tools/call",
            "params": {"name": "explainlab_health", "arguments": {}},
        }
    )
    assert down_resp is not None
    assert down_resp["result"]["isError"] is True
    assert "无法连接" in down_resp["result"]["content"][0]["text"]


def test_mcp_search_anti_pollution_guardrails_and_overrides() -> None:
    """验证 4 道防上下文污染闸门：去 draft、静音测试/文件夹空间、向量地板、附带 space_name。"""
    spaces_payload = [
        {"id": "sp-main", "name": "个人总知识库", "kind": "personal"},
        {"id": "sp-agy", "name": "Agent · Antigravity", "kind": "project"},
        {"id": "sp-test", "name": "Agent · NestiPetTest", "kind": "project"},
        {"id": "sp-desk", "name": "文件夹 · 桌面", "kind": "project"},
        {"id": "sp-latest", "name": "Latest Notes", "kind": "project"},
    ]
    raw_results = [
        {
            "item_id": "k-good-vec",
            "title": "自媒体运营方案",
            "space_id": "sp-agy",
            "status": "active",
            "channels": {"vector": 0.72},
        },
        {
            "item_id": "k-good-fts",
            "title": "主库关键词命中",
            "space_id": None,
            "status": "active",
            "channels": {"fts": -1.2, "vector": 0.30},
        },
        {
            "item_id": "k-latest-ok",
            "title": "Latest 不是 Test",
            "space_id": "sp-latest",
            "status": "active",
            "channels": {"vector": 0.65},
        },
        {
            "item_id": "k-draft",
            "title": "未审核草稿",
            "space_id": "sp-agy",
            "status": "draft",
            "channels": {"vector": 0.85},
        },
        {
            "item_id": "k-test-space",
            "title": "桌宠测试 · 土豆与冰美式",
            "space_id": "sp-test",
            "status": "active",
            "channels": {"vector": 0.88},
        },
        {
            "item_id": "k-desktop-sentinel",
            "title": "idea.sh 激活脚本",
            "space_id": "sp-desk",
            "status": "active",
            "channels": {"vector": 0.80},
        },
        {
            "item_id": "k-mid-vector",
            "title": "中文口语检索中分命中",
            "space_id": "sp-agy",
            "status": "active",
            "channels": {"vector": 0.50},
        },
        {
            "item_id": "k-low-vec",
            "title": "低相关凑数条目",
            "space_id": "sp-agy",
            "status": "active",
            "channels": {"vector": 0.32},
        },
    ]

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/api/spaces":
            return httpx.Response(200, json=spaces_payload)
        if req.url.path == "/api/search":
            req_space = req.url.params.get("space_id")
            items = (
                [r for r in raw_results if r["space_id"] == req_space]
                if req_space
                else raw_results
            )
            return httpx.Response(
                200,
                json={
                    "query": req.url.params["query"],
                    "mode": "hybrid",
                    "count": len(items),
                    "embed_capability": "supported",
                    "results": items,
                },
            )
        return httpx.Response(404)

    server = _make_server(handler)

    # 1. 默认全局检索：4 道闸门全部生效
    resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 20,
            "method": "tools/call",
            "params": {
                "name": "explainlab_search_knowledge",
                "arguments": {"query": "自媒体"},
            },
        }
    )
    assert resp is not None
    assert resp["result"]["isError"] is False
    payload = json.loads(resp["result"]["content"][0]["text"])
    assert payload["guardrails"]["min_vector_score"] == 0.55
    assert "k-mid-vector" not in {r["item_id"] for r in payload["results"]}
    assert [r["item_id"] for r in payload["results"]] == [
        "k-good-vec",
        "k-good-fts",
        "k-latest-ok",
    ]
    assert payload["count"] == 3
    assert payload["guardrails"]["draft_fallback_used"] is False
    assert payload["results"][0]["space_name"] == "Agent · Antigravity"
    assert payload["results"][1]["space_name"] == "个人总知识库"
    assert payload["results"][2]["space_name"] == "Latest Notes"
    assert payload["guardrails"]["filtered_out"] == {
        "draft_or_archived": 1,
        "muted_space": 2,
        "low_vector_score": 2,
    }

    # 2. 显式指定测试空间 space_id 时，不被静音过滤
    explicit_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 21,
            "method": "tools/call",
            "params": {
                "name": "explainlab_search_knowledge",
                "arguments": {"query": "冰美式", "space_id": "sp-test"},
            },
        }
    )
    assert explicit_resp is not None
    explicit_payload = json.loads(explicit_resp["result"]["content"][0]["text"])
    assert [r["item_id"] for r in explicit_payload["results"]] == ["k-test-space"]
    assert explicit_payload["results"][0]["space_name"] == "Agent · NestiPetTest"

    # 3. 显式放开全部闸门时，可召回草稿、静音空间与低分向量
    open_resp = server.handle_message(
        {
            "jsonrpc": "2.0",
            "id": 22,
            "method": "tools/call",
            "params": {
                "name": "explainlab_search_knowledge",
                "arguments": {
                    "query": "自媒体",
                    "include_drafts": True,
                    "include_muted_spaces": True,
                    "min_vector_score": 0.0,
                },
            },
        }
    )
    assert open_resp is not None
    open_payload = json.loads(open_resp["result"]["content"][0]["text"])
    assert open_payload["count"] == len(raw_results)


def test_mcp_search_drafts_require_explicit_opt_in() -> None:
    spaces_payload = [
        {"id": "sp-dsh", "name": "Agent · DSH", "kind": "project"},
        {"id": "sp-desk", "name": "文件夹 · 桌面", "kind": "project"},
    ]
    raw_results = [
        {
            "item_id": "k-dsh-draft-good",
            "title": "CampusSafetyAgent 接手审计规则",
            "space_id": "sp-dsh",
            "status": "draft",
            "channels": {"vector": 0.65},
        },
        {
            "item_id": "k-dsh-draft-low",
            "title": "低分无关草稿",
            "space_id": "sp-dsh",
            "status": "draft",
            "channels": {"vector": 0.25},
        },
        {
            "item_id": "k-dsh-archived",
            "title": "已归档旧笔记",
            "space_id": "sp-dsh",
            "status": "archived",
            "channels": {"vector": 0.90},
        },
        {
            "item_id": "k-desk-draft",
            "title": "桌面占位 zip",
            "space_id": "sp-desk",
            "status": "draft",
            "channels": {"vector": 0.85},
        },
        {
            "item_id": "k-unknown",
            "title": "条目没有状态",
            "space_id": "sp-dsh",
            "channels": {"fts": -1.0},
        },
    ]

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/api/spaces":
            return httpx.Response(200, json=spaces_payload)
        if req.url.path == "/api/search":
            return httpx.Response(
                200,
                json={
                    "query": req.url.params["query"],
                    "mode": "hybrid",
                    "count": len(raw_results),
                    "embed_capability": "supported",
                    "results": raw_results,
                },
            )
        return httpx.Response(404)

    server = _make_server(handler)

    def search(**options: object) -> dict:
        resp = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": {
                    "name": "explainlab_search_knowledge",
                    "arguments": {"query": "CampusSafetyAgent 接手后下一步该做什么", **options},
                },
            }
        )
        assert resp is not None
        assert resp["result"]["isError"] is False
        return json.loads(resp["result"]["content"][0]["text"])

    default = search()
    assert default["results"] == []
    assert default["count"] == 0
    assert default["guardrails"]["draft_fallback_used"] is False
    assert default["guardrails"]["filtered_out"]["draft_or_archived"] == 5

    explicit = search(include_drafts=True)
    assert [r["item_id"] for r in explicit["results"]] == ["k-dsh-draft-good"]
    assert explicit["guardrails"]["draft_fallback_used"] is False
    assert explicit["guardrails"]["filtered_out"]["muted_space"] == 1
    assert explicit["guardrails"]["filtered_out"]["low_vector_score"] == 1


def test_mcp_list_knowledge_paginates_full_space_for_indexing(client: TestClient) -> None:
    space = client.post("/api/spaces", json={"name": "新助手索引"}).raise_for_status().json()
    created = []
    for title, state in (("草稿", "draft"), ("已审阅", "active"), ("历史", "archived")):
        item = client.post(
            "/api/knowledge",
            json={"title": title, "content": f"{title}的完整正文", "space_id": space["id"]},
        ).raise_for_status().json()
        if state != "draft":
            item = client.patch(
                f"/api/knowledge/{item['id']}", json={"status": state}
            ).raise_for_status().json()
        created.append(item)
    personal = client.post(
        "/api/knowledge", json={"title": "个人条目", "content": "个人正文"}
    ).raise_for_status().json()
    server = ExplainLabMCPServer(client=client)

    def list_knowledge(**arguments: object) -> list[dict[str, Any]]:
        response = server.handle_message(
            {
                "jsonrpc": "2.0",
                "id": 32,
                "method": "tools/call",
                "params": {"name": "explainlab_list_knowledge", "arguments": arguments},
            }
        )
        assert response is not None and response["result"]["isError"] is False
        return json.loads(response["result"]["content"][0]["text"])

    page1 = list_knowledge(space_id=space["id"], limit=2)
    page2 = list_knowledge(space_id=space["id"], limit=2, offset=2)
    assert len(page1) == 2 and len(page2) == 1
    assert list_knowledge(space_id=space["id"], limit=2, offset=3) == []
    assert list_knowledge(space_id=space["id"], offset=2) == page2
    assert list_knowledge(space_id=space["id"]) == page1 + page2
    fields = ("id", "title", "content", "status")
    assert [{field: item[field] for field in fields} for item in page1 + page2] == [
        {field: item[field] for field in fields} for item in reversed(created)
    ]
    unpaged_http = client.get(
        "/api/knowledge", params={"space_id": space["id"]}
    ).raise_for_status().json()
    assert page1 + page2 == [{**item, "space_name": space["name"]} for item in unpaged_http]
    assert {item["id"]: item["space_name"] for item in list_knowledge()}[personal["id"]] == "个人总知识库"


def test_mcp_search_zero_results_previews_low_vector_scores(client: TestClient) -> None:
    class ControlledEmbedder:
        async def embed(self, texts: Sequence[str]) -> list[list[float]]:
            scores = {"备用": 0.45, "弱相关": 0.35, "更弱": 0.30, "草稿": 0.54, "哨兵": 0.53}
            vectors = []
            for text in texts:
                title = text.splitlines()[0]
                if title == "相近候选":
                    vectors.append([0.5, 0.5, 0.5, 0.5])
                else:
                    score = scores.get(title, 1.0)
                    vectors.append([score, sqrt(1 - score**2), 0.0, 0.0])
            return vectors

    def add(title: str, *, active: bool = True, space_id: str | None = None) -> str:
        item_id = client.post(
            "/api/knowledge",
            json={"title": title, "content": "背景材料", "space_id": space_id},
        ).raise_for_status().json()["id"]
        if active:
            client.patch(f"/api/knowledge/{item_id}", json={"status": "active"}).raise_for_status()
        return item_id

    def search(query: str, **options: Any) -> dict[str, Any]:
        response = ExplainLabMCPServer(client=client).handle_message(
            {
                "jsonrpc": "2.0",
                "id": 33,
                "method": "tools/call",
                "params": {
                    "name": "explainlab_search_knowledge",
                    "arguments": {"query": query, "mode": "vector", **options},
                },
            }
        )
        assert response is not None and response["result"]["isError"] is False
        return json.loads(response["result"]["content"][0]["text"])

    client.app.dependency_overrides[get_embedder] = ControlledEmbedder
    try:
        primary = add("相近候选")
        second = add("备用")
        third = add("弱相关")
        add("更弱")
        add("草稿", active=False)
        folder = client.post(
            "/api/spaces", json={"name": "文件夹 · 预览样本"}
        ).raise_for_status().json()
        add("哨兵", space_id=folder["id"])

        query = "低命中查询"
        http = client.get(
            "/api/search", params={"query": query, "mode": "vector"}
        ).raise_for_status().json()
        assert [hit["item_id"] for hit in http["results"]] == [primary, second]

        payload = search(query)
        assert payload["count"] == 0
        assert payload["results"] == []
        assert payload["guardrails"]["min_vector_score"] == 0.55
        assert payload["guardrails"]["filtered_out"] == {
            "draft_or_archived": 1, "muted_space": 1, "low_vector_score": 4,
        }
        preview = payload["relaxed_preview"]
        assert [hit["item_id"] for hit in preview] == [primary, second, third]
        assert preview[0] == {
            "item_id": primary,
            "title": "相近候选",
            "vector_score": 0.50,
            "space_name": "个人总知识库",
        }
        assert payload["hint"] == "以下候选相关度低于阈值，未计入结果"
        print(json.dumps(payload, ensure_ascii=False))

        relaxed = search(query, min_vector_score=0.50)
        assert [hit["item_id"] for hit in relaxed["results"]] == [primary]
        assert "relaxed_preview" not in relaxed and "hint" not in relaxed

        empty = search("没有全文命中", mode="fts")
        assert empty["results"] == []
        assert "relaxed_preview" not in empty and "hint" not in empty
    finally:
        client.app.dependency_overrides.pop(get_embedder, None)
