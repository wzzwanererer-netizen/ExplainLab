# 阶段 2 · 流转

本地门禁通过。所有导入和覆盖验证使用 pytest 独立的临时 SQLite 库与合成数据。验收期间仅在测试目录创建 ZIP 和 Agent 配置。

| 要求 | 改动 | 验证 |
| --- | --- | --- |
| 2.1 导出 | `backend/app/services/memory_archive.py`、`backend/app/api/routes/memory.py`、`backend/app/main.py`、`backend/app/mcp_server.py` | ZIP 可打开，包含版本化知识清单与 `redaction-report.txt`；Key、Token、密码、连接串均计数，原库正文、历史版本和元数据原样保留。 |
| 2.2 导入 | `backend/app/services/memory_import.py`、`backend/app/api/routes/memory.py`、`backend/app/mcp_server.py` | 同 ID 覆盖、不同 ID 按空间/标题/正文哈希去重、关系重映射；脱敏冲突逐条跳过，逃生开关单独计数。 |
| 2.3 上下文包 | `backend/app/services/context_pack.py`、`backend/app/api/routes/memory.py`、`backend/app/mcp_server.py` | 生效知识、偏好和指定项目摘要可召回，草稿不进入上下文。迁移保留分类标签。 |
| 2.4 预热 | `scripts/connect-agents.ps1` | Windows PowerShell 语法通过。隔离配置与替身请求下，Dry-Run 发出 0 次请求，`-Apply -Warmup` 在完成接入后发出 1 次本地请求。 |

## 门禁原始输出

```text
条目/关系/版本 (2, 1, 1) → 清空 (0, 0, 0) → 导入 (2, 1, 1) → 重复一 (2, 1, 1) → 重复二 (2, 1, 1)
59 passed, 1 warning in 18.17s
All checks passed!
Warmup: parse OK, dry-run requests=0, apply requests=1 after registration
```

单条脱敏包回灌同 ID 时，`skipped` 含 `reason=redacted_conflict`，`archive_unusable=true`，原库正文保持原值。混合包中的普通条目正常覆盖。`allow_redacted_overwrite=true` 显式覆盖 1 条，返回 `overwritten_with_redacted=1`。详见 [pytest 输出](evidence/stage-2-pytest.txt) 和 [迁移规则与 CLI](../../design/memory-archive.md)。

## 复现命令

从阶段 2 工作树根目录运行，使用 Python 3.11 和 `uv sync --locked` 安装依赖。

```powershell
$env:PYTHONPATH = "$PWD/backend;$PWD/knowledge-core/src"
$env:PYTHONUTF8 = "1"
uv run --locked ruff check --no-cache
uv run --locked python -B -m pytest -o "addopts=--import-mode=importlib" -p no:cacheprovider -s -q backend/tests/test_memory_archive.py backend/tests/test_context_pack.py backend/tests/test_search.py backend/tests/test_mcp_server.py backend/tests/test_media_and_folders.py backend/tests/test_knowledge.py knowledge-core/tests/test_interfaces.py
```

前端从干净依赖安装完成构建，输出见 [前端构建](evidence/stage-2-frontend-build.txt)。

## 验证边界

- 偏好取自 `偏好`、`preference` 或 `preferences` 标签。指定项目摘要由空间说明和标记为 `项目摘要`、`project-summary` 或 `project_summary` 的生效条目组成。
- Context Pack 最多 2000 字。`max_tokens` 以 UTF-8 字节数作为字节型 tokenizer 的保守上界，因此中文通常提早截断。未调用厂商 tokenizer。
- ZIP 迁移范围为知识、空间、知识关系、来源、标签、扩展元数据和历史版本。附件二进制及应用配置未包含。PostgreSQL 和真实 CI 未验证。
