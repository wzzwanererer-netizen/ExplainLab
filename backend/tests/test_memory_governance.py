from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from app.core.config import Settings, get_settings
from app.db.session import session_scope
from app.mcp_server import ExplainLabMCPServer
from app.models import KnowledgeItemORM
from app.services.memory_governance import (
    has_guard_conflict,
    is_trusted_agent,
    resolve_initial_status,
)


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


def test_trusted_agent_config_and_resolution(
    monkeypatch, settings: Settings, client: TestClient
) -> None:
    monkeypatch.setenv("EXPLAINLAB_TRUSTED_AGENTS", "Antigravity, Codex , antigravity, Claude")
    get_settings.cache_clear()
    try:
        env_settings = get_settings()
        assert env_settings.trusted_agents == ["Antigravity", "Codex", "Claude"]
        assert is_trusted_agent("antigravity", env_settings) is True
        assert is_trusted_agent("user", env_settings) is True
        assert is_trusted_agent(None, env_settings) is True
        assert is_trusted_agent("UnknownBot", env_settings) is False

        assert resolve_initial_status("Antigravity", env_settings) == ("active", True)
        assert resolve_initial_status("UnknownBot", env_settings) == ("draft", False)
        assert resolve_initial_status("UnknownBot", env_settings, explicit_activate=True) == (
            "active",
            True,
        )
        assert resolve_initial_status("Antigravity", env_settings, explicit_activate=False) == (
            "draft",
            False,
        )

        # 同步到测试夹具注入的 settings 实例
        settings.explainlab_trusted_agents = "Antigravity, Codex , antigravity, Claude"
        health = client.get("/api/health").raise_for_status().json()
        assert health["trusted_agents"] == ["Antigravity", "Codex", "Claude"]

        trust = client.get("/api/memory/governance/trust").raise_for_status().json()
        assert trust["trusted_agents"] == ["Antigravity", "Codex", "Claude"]
        assert trust["demote_window_hours"] == 24
        assert trust["dedup_threshold"] == 0.92
    finally:
        get_settings.cache_clear()


def test_mcp_trusted_agent_auto_activates_and_24h_fast_demote(
    settings: Settings, client: TestClient
) -> None:
    settings.explainlab_trusted_agents = "Antigravity,Codex"
    # 1) 受信任 Agent 不传 activate -> 自动生效并进入默认检索
    trusted_res = _call_mcp(
        client,
        "explainlab_record_knowledge",
        {
            "title": "受信任自动生效记忆",
            "content": "这是一条由受信任白名单 Agent 自动生效的架构决议。",
            "space_id": "main",
            "agent_name": "Antigravity",
        },
    )
    assert trusted_res["recorded"] is True
    assert trusted_res["item"]["status"] == "active"
    assert trusted_res["activation"]["auto_activated"] is True
    trusted_id = trusted_res["item"]["id"]

    # 2) 非受信任 Agent 不传 activate -> 默认存为 draft，不进默认检索
    untrusted_res = _call_mcp(
        client,
        "explainlab_record_knowledge",
        {
            "title": "未授权自动降级测试草稿",
            "content": "这是一条由未授权外部脚本写入的候选笔记。",
            "space_id": "main",
            "agent_name": "RandomBot",
        },
    )
    assert untrusted_res["recorded"] is True
    assert untrusted_res["item"]["status"] == "draft"
    assert untrusted_res["activation"] is None

    # 默认检索应命中受信任条目，不命中 draft 条目
    search_hit = client.get("/api/search", params={"query": "受信任自动生效记忆"}).json()
    assert any(r["item_id"] == trusted_id for r in search_hit["results"])
    search_draft = client.get("/api/search", params={"query": "未授权自动降级测试草稿"}).json()
    assert search_draft["count"] == 0

    # 3) 24 小时窗口内快速降级 -> active 转回 draft 并立即退出默认检索
    demoted = _call_mcp(
        client,
        "explainlab_demote_knowledge",
        {"item_id": trusted_id, "reason": "发现上下文不完整，先退回草稿"},
    )
    assert demoted["status"] == "draft"
    assert demoted["source_agent"] == "Antigravity"

    search_after = client.get("/api/search", params={"query": "受信任自动生效记忆"}).json()
    assert all(r["item_id"] != trusted_id for r in search_after["results"])

    # 4) 超过 24 小时窗口 -> 返回 409 DEMOTE_WINDOW_EXPIRED
    old_item = client.post(
        "/api/knowledge",
        json={"title": "超窗老记忆", "content": "超过 24 小时的生效条目"},
    ).raise_for_status().json()
    client.patch(f"/api/knowledge/{old_item['id']}", json={"status": "active"}).raise_for_status()
    with session_scope() as session:
        row = session.get(KnowledgeItemORM, old_item["id"])
        assert row is not None
        expired_ts = datetime.now(UTC) - timedelta(hours=25)
        row.created_at = expired_ts
        row.extra_metadata = json.dumps(
            {
                "governance": {
                    "source_agent": "Antigravity",
                    "auto_activated_at": expired_ts.isoformat(),
                }
            }
        )

    expired_resp = client.post(
        f"/api/memory/governance/items/{old_item['id']}/demote",
        json={"reason": "超时降级"},
    )
    assert expired_resp.status_code == 409
    assert expired_resp.json()["detail"] == "DEMOTE_WINDOW_EXPIRED"


def test_dedup_threshold_and_negation_numeric_hard_guard(client: TestClient) -> None:
    # 单元测试级别先直接校验否定词 / 数值 / 日期 / 版本硬规则
    neg_cases = [
        (
            "允许自动合并高相似记忆条目并直接覆盖旧版本内容",
            "禁止自动合并高相似记忆条目并直接覆盖旧版本内容",
        ),
        (
            "开启后端自动同步模式并启用定时清理任务",
            "不开启后端自动同步模式并启用定时清理任务",
        ),
        (
            "Enable automatic database migration on startup for production environments",
            "Disable automatic database migration on startup for production environments",
        ),
    ]
    for a, b in neg_cases:
        conflict, reasons = has_guard_conflict(a, b)
        assert conflict is True, (a, b)
        assert "negation_difference" in reasons

    num_cases = [
        (
            "团队每月云服务预算上限为 ¥100 元，超出需负责人审批",
            "团队每月云服务预算上限为 ¥200 元，超出需负责人审批",
        ),
        (
            "项目第一阶段正式验收截止日期定于 2026-11-30 下午五点",
            "项目第一阶段正式验收截止日期定于 2026-12-15 下午五点",
        ),
        (
            "默认向量召回最低阈值设置为 0.40 以保证精确度",
            "默认向量召回最低阈值设置为 0.55 以保证精确度",
        ),
        (
            "前端构建节点要求统一升级到 v1.0 稳定发行版本",
            "前端构建节点要求统一升级到 v2.0 稳定发行版本",
        ),
    ]
    for a, b in num_cases:
        conflict, reasons = has_guard_conflict(a, b)
        assert conflict is True, (a, b)
        assert "numeric_or_date_difference" in reasons

    # API 级别：写入基准条目（主空间）
    base_content = "ExplainLab 记忆治理规范要求：默认向量召回最低阈值设置为 0.40，允许受信任代理自动生效，严禁自动覆盖已有条目。"
    existing = client.post(
        "/api/knowledge",
        json={"title": "记忆治理规范", "content": base_content},
    ).raise_for_status().json()

    # 1) 同空间高度相似（>= 0.92 且无护栏冲突）-> 命中疑似重复，只提示不覆盖
    dup_resp = client.post(
        "/api/memory/governance/check-duplicates",
        json={
            "title": "记忆治理规范",
            "content": "ExplainLab 记忆治理规范要求：默认向量召回最低阈值设置为 0.40，允许受信任代理自动生效，严禁自动覆盖已有条目！",
            "space_id": None,
        },
    ).raise_for_status().json()
    assert dup_resp["has_duplicates"] is True
    assert dup_resp["suspected_duplicates"][0]["item_id"] == existing["id"]
    assert "skip_duplicate" in dup_resp["suspected_duplicates"][0]["suggested_actions"]

    # 2) 不同空间 -> 不判重
    other_space = client.post("/api/spaces", json={"name": "独立空间"}).raise_for_status().json()
    other_resp = client.post(
        "/api/memory/governance/check-duplicates",
        json={
            "title": "记忆治理规范",
            "content": base_content,
            "space_id": other_space["id"],
        },
    ).raise_for_status().json()
    assert other_resp["has_duplicates"] is False

    # 3) 数值变化（0.40 -> 0.55）-> 硬规则保护，强制不判重且记入 guard_protected
    num_guard = client.post(
        "/api/memory/governance/check-duplicates",
        json={
            "title": "记忆治理规范",
            "content": base_content.replace("0.40", "0.55"),
            "space_id": None,
        },
    ).raise_for_status().json()
    assert num_guard["has_duplicates"] is False
    assert len(num_guard["guard_protected"]) == 1
    assert "numeric_or_date_difference" in num_guard["guard_protected"][0]["guard_reasons"]

    # 4) 否定词反转（严禁 -> 允许）-> 硬规则保护，强制不判重
    neg_guard = client.post(
        "/api/memory/governance/check-duplicates",
        json={
            "title": "记忆治理规范",
            "content": base_content.replace("严禁自动覆盖", "允许自动覆盖"),
            "space_id": None,
        },
    ).raise_for_status().json()
    assert neg_guard["has_duplicates"] is False
    assert len(neg_guard["guard_protected"]) == 1
    assert "negation_difference" in neg_guard["guard_protected"][0]["guard_reasons"]

    # 5) MCP record_knowledge 开启 check_duplicates=True 时拦截疑似重复且不覆盖；force_create=True 时允许新建
    blocked = _call_mcp(
        client,
        "explainlab_record_knowledge",
        {
            "title": "记忆治理规范",
            "content": base_content,
            "space_id": "main",
            "agent_name": "Codex",
            "check_duplicates": True,
        },
    )
    assert blocked["recorded"] is False
    assert blocked["suspected_duplicates"][0]["item_id"] == existing["id"]

    forced = _call_mcp(
        client,
        "explainlab_record_knowledge",
        {
            "title": "记忆治理规范",
            "content": base_content,
            "space_id": "main",
            "agent_name": "Codex",
            "check_duplicates": True,
            "force_create": True,
        },
    )
    assert forced["recorded"] is True
    assert forced["item"]["id"] != existing["id"]


def test_governance_health_and_hit_tracking(client: TestClient) -> None:
    space = client.post("/api/spaces", json={"name": "治理巡检空间"}).raise_for_status().json()
    sid = space["id"]

    a = client.post(
        "/api/knowledge",
        json={
            "title": "部署步骤说明",
            "content": "执行数据库迁移前先备份生产环境配置文件并校验环境变量完整性。",
            "space_id": sid,
        },
    ).raise_for_status().json()
    b = client.post(
        "/api/knowledge",
        json={
            "title": "部署步骤说明",
            "content": "执行数据库迁移前先备份生产环境配置文件并校验环境变量完整性！",
            "space_id": sid,
        },
    ).raise_for_status().json()
    stale = client.post(
        "/api/knowledge",
        json={
            "title": "长期未命中旧规范",
            "content": "这是一条 45 天前写入且从未被检索命中的旧规范条目。",
            "space_id": sid,
        },
    ).raise_for_status().json()

    for item in (a, b, stale):
        client.patch(f"/api/knowledge/{item['id']}", json={"status": "active"}).raise_for_status()

    # 标记 a 为近期自动生效，记录命中次数
    client.post(
        f"/api/memory/governance/items/{a['id']}/stamp",
        json={"source_agent": "Antigravity", "auto_activated": True},
    ).raise_for_status()
    hits_resp = client.post(
        "/api/memory/governance/hits",
        json={"item_ids": [a["id"], a["id"]]},
    ).raise_for_status().json()
    assert hits_resp["updated"] == 1

    # 把 stale 的更新时间拨回 45 天前
    with session_scope() as session:
        row = session.get(KnowledgeItemORM, stale["id"])
        assert row is not None
        old_dt = datetime.now(UTC) - timedelta(days=45)
        row.created_at = old_dt
        row.updated_at = old_dt

    report = _call_mcp(
        client,
        "explainlab_governance_health",
        {"space_id": sid, "stale_days": 30},
    )
    assert report["summary"]["total_items"] == 3
    assert report["summary"]["active_items"] == 3
    assert report["summary"]["duplicate_pairs"] == 1
    assert report["summary"]["stale_items"] == 1
    assert report["summary"]["demotable_recent_items"] == 1
    assert report["stale_candidates"][0]["item_id"] == stale["id"]
    assert report["recent_auto_activated"][0]["item_id"] == a["id"]
    assert Settings(explainlab_trusted_agents="").trusted_agents == []
