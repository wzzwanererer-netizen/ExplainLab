# ExplainLab V3.1 验收证据索引

本轮补录只写证据。验收源代码为 `codex/explainlab-parser-reuse` 的 `b3890e78395877e3a2c94bca67eda412f511fb88`。三端 CI 语法检查使用本轮开始前已经存在的本地 YAML 修订。

| 宣传点 | 证据文件 | 结论 |
| --- | --- | --- |
| 本地混合检索 FTS5 + 向量 RRF | [中文请求与计时](01-gates/hybrid-request-response.log) | **通过**。中文召回首位同时命中全文和向量。固定本地测试向量、预热后单次 **5.727 ms**。 |
| 4 道防污染闸门 | [Gate01、02、04 原始载荷](01-gates/gate01-gate02-gate04.log) · [Gate03 完整复现](01-gates/Gate03.md) | **不通过**。Gate01、02、04 通过。Gate03 的 MCP 默认阈值为 0.40，仍召回 0.50 的纯向量候选。 |
| PDF / Word 正文进入检索 | [登记、扫描及 FTS](02-doc-search/collection-and-fts.log) · [输入样本和复现命令](02-doc-search/README.md) | **通过**。两个全文关键词分别命中。当前扫描 HTTP 路由缺模型适配器时返回 503，L1 在具备适配器时无需调用模型。 |
| PDF / PPT / Word / 知识长图导出 | [四份文件、格式及原生打开日志](03-export/README.md) | **通过**。四份文件均可打开。 |
| PostgreSQL 兼容性 | [11 处 SQLite 依赖和 PostgreSQL 对应路径](04-postgres/sqlite-dialect-inventory.md) | **未验证**。只做了静态检查，运行结果需在 CI 验证。 |
| 3-OS CI 配置 | [YAML 本地语法校验](05-ci/yaml-validation.log) · [Ubuntu、macOS、Windows 矩阵](05-ci/yaml-matrix.log) | **通过**。仅指本地 YAML 校验。该配置未在真实 CI 执行过。 |

上一轮应用探针的完整终端输出保留在 [prior-local-probes.log](01-gates/prior-local-probes.log)。Gate03 的逐字节 JSON-RPC 流量来自本轮补跑。
