"""知识星图 V2 只读宇宙聚合接口（GET /api/graph/universe）单元测试。"""

from __future__ import annotations

from fastapi.testclient import TestClient


def test_graph_universe_space_and_community_modes(client: TestClient) -> None:
    sp1 = client.post("/api/spaces", json={"name": "Agent · Codex", "kind": "project"}).json()
    sp2 = client.post("/api/spaces", json={"name": "Agent · Antigravity", "kind": "project"}).json()

    items = []
    for i in range(5):
        r = client.post(
            "/api/knowledge",
            json={
                "space_id": sp1["id"],
                "title": f"Nesti 架构设计要点 {i}",
                "content": "关于 #nesti 和 #主题引擎 的核心讨论",
            },
        )
        assert r.status_code == 201
        items.append(r.json())

    for i in range(4):
        r = client.post(
            "/api/knowledge",
            json={
                "space_id": sp2["id"],
                "title": f"Nesti 知识星图规划 {i}",
                "content": "关于 #nesti 与 #星图 的架构同步",
            },
        )
        assert r.status_code == 201
        items.append(r.json())

    # 建立一条显式跨空间依赖边，验证聚合边保留类型与可追溯明细
    rel = client.post(
        f"/api/knowledge/{items[0]['id']}/relations",
        json={
            "target_id": items[5]["id"],
            "relation_type": "depends_on",
            "confidence": 0.9,
        },
    )
    assert rel.status_code == 201

    res_space = client.get("/api/graph/universe?mode=space")
    assert res_space.status_code == 200
    data = res_space.json()
    assert data["mode"] == "space"
    assert data["total_nodes"] == 9
    assert len(data["galaxies"]) == 2
    assert len(data["edges"]) >= 1
    assert data["edges"][0]["weight"] >= 1
    assert "depends_on" in data["edges"][0]["type_breakdown"]
    assert len(data["edges"][0]["sample_edges"]) >= 1

    res_comm = client.get("/api/graph/universe?mode=community")
    assert res_comm.status_code == 200
    comm_data = res_comm.json()
    assert comm_data["mode"] == "community"
    assert comm_data["total_nodes"] == 9
    assert len(comm_data["galaxies"]) >= 1
