# Gate03 复现证据

**结论为不通过。** 在该工作树的 MCP `explainlab_search_knowledge` 中，对未显式传 `min_vector_score` 的 `mode="vector"` 查询，默认阈值是 `0.40`。纯向量候选 `0.5000000000000001` 被保留。对照请求显式传 `0.55`，该候选被拒。两次请求使用同一测试库和上一轮的固定向量。

## 服务实例

上一轮的 [进程内 MCP 载荷](prior-gate03-payloads.log)没有记录 PID、启动时间和 JSON-RPC 外层信封。以下信息为本轮重新运行的实际进程记录。工作目录均为 `C:\Users\wzz\Documents\ChatGPT\nesti工作区\ExplainLab-audit-fixes`。

| 进程 | PID | Windows 记录的启动时间（UTC） | 接入 |
| --- | --- | --- | --- |
| Uvicorn 测试 HTTP 后端 | 30112 | `2026-12-01T09:05:11.578916+00:00` | `http://127.0.0.1:58050`，临时 SQLite |
| ExplainLab MCP stdio | 41748 | `2026-12-01T09:05:14.338051+00:00` | `EXPLAINLAB_API_URL=http://127.0.0.1:58050` |

完整命令行、参数和显式环境变量见 [instances.json](gate03-complete/instances.json)。[后端日志](gate03-complete/backend.log)同时记录了实际服务 PID、HTTP 请求和正常退出。

```text
D:\Dev\Python\Python311\python.exe -B C:\Users\wzz\Documents\ChatGPT\nesti工作区\ExplainLab-audit-fixes\docs\acceptance\V3-1-release-evidence\20261201\01-gates\gate03-driver.py.txt --serve C:\Users\wzz\AppData\Local\Temp\explainlab-gate03-121cs7at
D:\Dev\Python\Python311\python.exe -B -m app.mcp_server
```

## 完整请求及原始响应

默认请求的完整 JSON 如下。没有显式传阈值。

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"explainlab_search_knowledge","arguments":{"query":"向量纯语义阈值","mode":"vector"}}}
```

对照请求显式传 `min_vector_score=0.55`。

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"explainlab_search_knowledge","arguments":{"query":"向量纯语义阈值","mode":"vector","min_vector_score":0.55}}}
```

| 调用 | 请求文件 | 原始 JSON 全文 | 可读的 MCP 文本载荷全文 |
| --- | --- | --- | --- |
| MCP 默认 | [request-default.json](gate03-complete/request-default.json) | [response-default.json](gate03-complete/response-default.json) | [response-default.payload.json](gate03-complete/response-default.payload.json) |
| MCP 显式 0.55 | [request-explicit-055.json](gate03-complete/request-explicit-055.json) | [response-explicit-055.json](gate03-complete/response-explicit-055.json) | [response-explicit-055.payload.json](gate03-complete/response-explicit-055.payload.json) |
| 直接 HTTP 搜索 | [http-control-request.txt](gate03-complete/http-control-request.txt) | [http-control-response.json](gate03-complete/http-control-response.json) | 不适用 |

[MCP stdin 原文](gate03-complete/mcp-stdin.jsonl) · [MCP stdout 原文](gate03-complete/mcp-stdout.jsonl) · [程序断言结果](gate03-complete/verified-summary.json)

默认响应保留候选 ID `04dff511-c92b-4e27-8cf4-cc5d6ffa41f8`，`guardrails.min_vector_score=0.4`，`filtered_out.low_vector_score=1`。显式 0.55 的响应去掉该候选，`filtered_out.low_vector_score=2`。直接调用 HTTP `GET /api/search` 时两个低分候选都返回，响应没有 `guardrails`。阈值在 MCP 收到后端候选之后执行，作用于有 `vector` 且没有 `fts` 的候选。测试使用的是由同一组固定向量计算出的余弦分数。

## 0.40 的来源

[backend/app/mcp_server.py 第 33 行](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/mcp_server.py:33>) 原文如下。第 481–484 行从工具参数读值，未传时使用这一常量。

```python
DEFAULT_MIN_VECTOR_SCORE = 0.40
```

[带行号的源码原文及 SHA-256](gate03-complete/source-lines.txt)。运行态独立证据是默认 MCP 响应里的 `"min_vector_score": 0.4`。

## 最小复现命令

前置条件为 Windows PowerShell、可运行的 `uv` 和此工作树中的锁文件。首次准备依赖用 `uv sync --locked`。复现时只访问本机环回，不需要模型 Key、Docker 或 WSL。下面命令把新结果写到新的子目录，原归档保持原样。

```powershell
$ErrorActionPreference = 'Stop'
$repo = 'C:\Users\wzz\Documents\ChatGPT\nesti工作区\ExplainLab-audit-fixes'
Set-Location -LiteralPath $repo
uv sync --locked
if ($LASTEXITCODE -ne 0) { throw 'uv sync --locked failed' }
$env:PYTHONUTF8 = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$gate = Join-Path $repo 'docs/acceptance/V3-1-release-evidence/20261201/01-gates'
$out = Join-Path $gate ('gate03-rerun-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
& (Join-Path $repo '.venv/Scripts/python.exe') -B (Join-Path $gate 'gate03-driver.py.txt') $out
if ($LASTEXITCODE -ne 0) { throw 'Gate03 reproduction failed' }
Get-Content -LiteralPath (Join-Path $out 'instances.json') -Raw
Get-Content -LiteralPath (Join-Path $out 'request-default.json') -Raw
Get-Content -LiteralPath (Join-Path $out 'response-default.json') -Raw
Get-Content -LiteralPath (Join-Path $out 'response-explicit-055.json') -Raw
Get-Content -LiteralPath (Join-Path $out 'verified-summary.json') -Raw
```
