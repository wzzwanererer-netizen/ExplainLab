# 阶段 4 · 可观测前端与三层记忆免重启预设协作

本地全栈门禁通过（后端 `ruff check` + 65 条 pytest；前端 14 个测试文件 / 85 条 Vitest + `tsc -b` + `vite build` 全部通过）。

| 要求 | 改动 | 验证 |
| --- | --- | --- |
| 4.1 三层记忆模型（L1/L2/L3） | `backend/app/services/collaboration_preset.py`、`backend/app/api/routes/memory.py` | 区分 L1 个人总库（`personal`）、L2 项目空间（`project`）、L3 协作会话（`session`），支持三层统计与按 Agent 严格防串味的上下文聚合（`GET /api/memory/collaboration/context`）。 |
| 4.2 免重启预设协作模式 | `backend/app/services/collaboration_preset.py`、`backend/app/api/routes/memory.py`、`backend/app/mcp_server.py` | 内置 4 套预设（`dev-pair`、`arch-review`、`full-squad`、`solo-focus`）；Agent 实时路由表持久化于 `data_dir/collaboration_bindings.json`，支持一键开启房间、免重启切换/解绑单个 Agent、结束房间并自动解绑与沉淀纪要（L3 → L2/L1）；MCP 新增 `explainlab_get_collaboration_context`、`explainlab_start_collaboration`、`explainlab_bind_collaboration`、`explainlab_close_collaboration`，并支持 `explainlab_record_knowledge(space_id="session")` 自动路由。 |
| 4.3 记忆中枢与治理可观测前端（Nesti Fluent 2.0） | `frontend/src/components/MemoryHubView.tsx`、`frontend/src/api/types.ts`、`frontend/src/api/client.ts`、`frontend/src/App.tsx` | 严格遵循 `nesti-ui` 冰川机能风规范；新增一级导航「记忆中枢（`Alt+8`）」，集中呈现三层记忆指标、受信任白名单、一键导出脱敏 ZIP、预设协作与 Agent 实时路由表、24h 快速降级（一键退回草稿）、0.92 疑似重复对与 30 天未命中巡检。 |

## 门禁原始输出

```text
Backend:
All checks passed!
65 passed, 1 warning in 24.68s

Frontend:
Test Files  14 passed (14)
     Tests  85 passed (85)
tsc -b: 0 errors
vite build: ✓ built in 701ms
```

## 复现命令

```powershell
# 后端 + 核心
$env:PYTHONPATH = "$PWD/backend;$PWD/knowledge-core/src"
$env:PYTHONUTF8 = "1"
uv run --locked ruff check --no-cache backend/app backend/tests
uv run --locked python -B -m pytest -o "addopts=--import-mode=importlib" -p no:cacheprovider -q backend/tests/test_collaboration_preset.py backend/tests/test_memory_governance.py backend/tests/test_memory_archive.py backend/tests/test_context_pack.py backend/tests/test_search.py backend/tests/test_mcp_server.py backend/tests/test_media_and_folders.py backend/tests/test_knowledge.py knowledge-core/tests/test_interfaces.py

# 前端
Set-Location frontend
npm run test
npm run typecheck
npm run build
```

## 验证边界与换机行为说明

- **L3 会话可见性单一出口**：`is_item_visible(item_space, agent_active_session)` 统一应用于 `build_context_pack`、`GET /api/search` 及 MCP `explainlab_search_knowledge`；非成员 Agent 检索时直接丢弃非所属 `kind="session"` 条目并在 `guardrails.filtered_out.session_isolated` 计数。
- **换机与迁移行为**：
  - 导出记忆 ZIP（`GET /api/memory/archive` / `explainlab_export_knowledge`）时，若本地存在 `collaboration_bindings.json`，会自动随 `memory.json` 一并打入 ZIP 根目录；`memory.json` 同时支持 `kind="session"` 空间的完整导出与导入。
  - 新机导入 ZIP（`POST /api/memory/archive` / `explainlab_import_knowledge`）时，自动校验并恢复库中存在的 `session` 空间元数据及对应 `status="active"` 房间的 Agent 实时绑定（返回 `collaboration_restored` 计数），失效或已关闭房间的绑定不会被误恢复。换机后只需把目标 Agent 连上新机 ExplainLab，即可免重启继续原协作房间与 L3 隔离语义。
- 实连 PostgreSQL 与跨分支合并发布（阶段 5）待审计确认后执行。
