# ExplainLab 记忆包迁移

版本化 ZIP 包含 `memory.json` 和 `redaction-report.txt`。清单包含包版本号、知识正文、空间、关系、来源、扩展元数据和历史版本。脱敏只处理导出副本。报告按条目或空间 ID、Key / Token / 密码 / 连接串类别列出替换次数，敏感值统一显示为 `[已脱敏]`。

## 导入规则

脱敏包的标准用途是迁移到新环境。新库无对应条目 ID 时正常导入，包括脱敏后的正文。同 ID 的常规条目覆盖。同空间、同标题、同正文哈希的不同 ID 去重，相关关系指向实际保留的条目。

回灌原库属于误用。遇到同 ID 且会把既有内容替换成脱敏占位符的条目，默认跳过整条，继续处理其他条目。`skipped` 返回 `item_id`、`title` 和 `reason=redacted_conflict`。全部条目都因该冲突跳过时，返回 `archive_unusable=true`，原库保持原状。

在明确接受脱敏值覆盖原内容时，MCP 可传 `allow_redacted_overwrite=true`，命令行可使用 `--allow-redacted-overwrite`。返回的 `overwritten_with_redacted` 单列实际被替换的条目数。覆盖以整条为单位。

从仓库根目录运行，先启动本机 ExplainLab 后端并安装 Python 依赖。

```powershell
$env:PYTHONPATH = "$PWD/backend;$PWD/knowledge-core/src"
uv run --locked python -m app.mcp_server import-knowledge "C:\path\memory.zip"
uv run --locked python -m app.mcp_server import-knowledge "C:\path\memory.zip" --allow-redacted-overwrite
```
