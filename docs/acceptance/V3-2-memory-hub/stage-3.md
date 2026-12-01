# 阶段 3 · 记忆治理（Memory Governance）

本地门禁通过。所有信任分级、24h 快速降级、0.92 去重护栏与健康度巡检均在 pytest 独立临时 SQLite 库中完成端到端（HTTP + MCP + FTS5 检索）真实验证。本阶段严格仅涉及后端、MCP 与测试文档，未改动任何前端代码。

| 要求 | 改动 | 验证 |
| --- | --- | --- |
| 3.1 受信任写入分级（Q1） | `backend/app/core/config.py`、`backend/app/api/routes/health.py`、`backend/app/services/memory_governance.py`、`backend/app/api/routes/memory.py`、`backend/app/mcp_server.py` | 支持 `EXPLAINLAB_TRUSTED_AGENTS` 逗号分隔白名单并在 `/api/health` 与 `/api/memory/governance/trust` 暴露；白名单 Agent 与用户手动写入默认 `active`，非受信任 Agent 默认 `draft`。 |
| 3.2 24h 快速降级（Q1） | `backend/app/services/memory_governance.py`、`backend/app/api/routes/memory.py`、`backend/app/mcp_server.py` | `POST /api/memory/governance/items/{item_id}/demote` 与 MCP 工具 `explainlab_demote_knowledge` 可在 24 小时窗口内将 `active` 一键降回 `draft` 并立即同步索引退出默认检索；超窗返回 HTTP 409 `DEMOTE_WINDOW_EXPIRED`。 |
| 3.3 0.92 去重与否定词/数值硬护栏（Q2） | `backend/app/services/memory_governance.py`、`backend/app/api/routes/memory.py`、`backend/app/mcp_server.py` | 同空间相似度 `>= 0.92` 时仅返回候选与 `suggested_actions`（绝不自动合并或覆盖）；否定词（`允许/禁止`、`开启/不开启`、`Enable/Disable` 等）或数值/金额/日期/版本号（`¥100/¥200`、`2026-11-30/2026-12-15`、`0.40/0.55`、`v1.0/v2.0`）任一不同时强制不判重并记入 `guard_protected`。MCP `explainlab_record_knowledge` 支持 `check_duplicates` 与 `force_create`。 |
| 3.4 治理健康度与命中追踪 | `backend/app/services/memory_governance.py`、`backend/app/api/routes/memory.py`、`backend/app/mcp_server.py` | `POST /api/memory/governance/hits` 记录检索命中次数与最近命中时间；`GET /api/memory/governance/health` 与 MCP `explainlab_governance_health` 输出重复候选对、长期未命中/待复查条目及 24h 可降级条目汇总。 |

## 门禁原始输出

```text
All checks passed!
63 passed, 1 warning in 23.19s
```

覆盖测试集：`test_memory_governance.py`（4 组端到端 + 护栏矩阵用例）、`test_memory_archive.py`、`test_context_pack.py`、`test_search.py`、`test_mcp_server.py`、`test_media_and_folders.py`、`test_knowledge.py`、`knowledge-core/tests/test_interfaces.py`（含无 Web 框架依赖守护测试）。

## 复现命令

从工作树根目录运行，使用 Python 3.11 和 `uv sync --locked` 锁定环境：

```powershell
$env:PYTHONPATH = "$PWD/backend;$PWD/knowledge-core/src"
$env:PYTHONUTF8 = "1"
uv run --locked ruff check --no-cache backend/app backend/tests
uv run --locked python -B -m pytest -o "addopts=--import-mode=importlib" -p no:cacheprovider -q backend/tests/test_memory_governance.py backend/tests/test_memory_archive.py backend/tests/test_context_pack.py backend/tests/test_search.py backend/tests/test_mcp_server.py backend/tests/test_media_and_folders.py backend/tests/test_knowledge.py knowledge-core/tests/test_interfaces.py
```

## 验证边界

- 治理溯源字段（`source_agent`、`auto_activated_at`、`demoted_at`、`demote_reason`、`hit_count`、`last_hit_at`）存储在 `knowledge_items.extra_metadata` JSON 文本列中，零 Alembic 迁移、SQLite 与 PostgreSQL 双方言兼容；PostgreSQL 实例与 CI 未在本机实连。
- 去重相似度基于标准库字符 3-gram 余弦与序列相似度，健康度巡检在已有向量时叠加向量余弦；零新增外部依赖。
- 现有 `explainlab_record_knowledge` 保持 100% 向后兼容：显式传入 `activate` 且不传 `check_duplicates` 时原有调用序列不变。
