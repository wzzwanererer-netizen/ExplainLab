# PDF 和 Word 正文检索

[采集和检索原始日志](collection-and-fts.log)包括无适配器时的 HTTP 503、配置测试适配器后的 HTTP 200 扫描报告，以及两个 FTS HTTP 200 响应。扫描报告为 2 个文件、2 个条目、0 跳过、0 错误。

| 输入样本 | 唯一正文词 | 结果 |
| --- | --- | --- |
| [压缩正文 PDF](inputs/source-document.pdf) | `quartz orbit validation ux4729` | 1 条，ID `a361bad6-7fd8-45ff-a330-82e346fae252`，与扫描结果一致。 |
| [Word DOCX](inputs/source-word.docx) | `cedar archive validation wx1375` | 1 条，ID `4786b0f4-b809-4779-8ea8-be8c84bb4d1c`，与扫描结果一致。 |

复跑使用上一轮原样归档的脚本文本和新建临时目录。临时目录也用于保存新日志和生成样本。

```powershell
$ErrorActionPreference = 'Stop'
$repo = 'C:\Users\wzz\Documents\ChatGPT\nesti工作区\ExplainLab-audit-fixes'
Set-Location -LiteralPath $repo
uv sync --locked
if ($LASTEXITCODE -ne 0) { throw 'uv sync --locked failed' }
$env:PYTHONUTF8 = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONPATH = (Join-Path $repo 'backend') + ';' + (Join-Path $repo 'knowledge-core/src')
$tempDir = New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ('explainlab-doc-search-' + [guid]::NewGuid()))
Copy-Item -LiteralPath '.\docs\acceptance\V3-1-release-evidence\20261201\02-doc-search\verify-local.py.txt' -Destination $tempDir.FullName
& '.\.venv\Scripts\python.exe' -B (Join-Path $tempDir.FullName 'verify-local.py.txt') $repo 2>&1 |
  Tee-Object -LiteralPath (Join-Path $tempDir.FullName 'local-probes.log')
if ($LASTEXITCODE -ne 0) { throw 'Document search reproduction failed' }
```
