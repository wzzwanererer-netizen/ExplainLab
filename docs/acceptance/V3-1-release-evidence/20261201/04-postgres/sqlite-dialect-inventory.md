# PostgreSQL 静态兼容性清单

本报告仅静态检查，PostgreSQL 运行状态未验证。

| 代码位置 | SQLite 依赖 | PostgreSQL 对应实现与验证边界 |
| --- | --- | --- |
| [app/db/fts.py](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/db/fts.py:31>) · [检索迁移 0004](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/alembic/versions/0004_m3_retrieval.py:42>) | FTS5 trigram 虚表和 rowid 同步触发器，迁移时回填。 | **有**。tsvector、GIN、按 item_id 更新的触发器和幂等回填。迁移升级、降级和历史数据回填需在 CI 验证。 |
| [app/services/retrieval.py](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/services/retrieval.py:45>) | `MATCH`、`bm25`、`rowid`、短词 `LIKE`。 | **有**。按方言选择原生 `plainto_tsquery`、`ts_rank` 和 `ILIKE` 回退。中文回退和排序行为与 SQLite trigram 有差异，需在 CI 验证。 |
| [app/db/session.py](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/db/session.py:74>) · [ORM 外键](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/models.py:270>) | 文件型 DSN、`check_same_thread=False`、`PRAGMA foreign_keys=ON`、连接 `busy_timeout`。 | **有对应路径**。SQLAlchemy 的 psycopg 连接与预检机制，外键由 PostgreSQL 原生强制。没有同名 PRAGMA。 |
| [SQLite 写入事务](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/db/session.py:306>) · [PostgreSQL 锁预算](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/db/storage_lock.py:732>) | `BEGIN IMMEDIATE`、`busy_timeout`、`SQLITE_BUSY/LOCKED` 重试。 | **部分对应**。通用 PostgreSQL 短写使用普通事务，存储锁有专用超时预算和异常分类。跨方言重试及超时边界需在 CI 验证。 |
| [存储键锁](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/db/storage_lock.py:1259>) | SQLite 租约行、短写竞争与校验。 | **有**。PostgreSQL advisory lock、租约行和 `FOR UPDATE` 校验。并发、心跳和故障恢复需在 CI 验证。 |
| [链接重建锁](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/db/locking.py:35>) · [时区归一](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/services/links.py:59>) | 单写者事务语义，读取阶段用乐观条件保护。SQLite 无时区时间按 UTC 归一。 | **有**。表锁加行锁，带时区的时间戳归一为 UTC。Phantom、锁竞争和时区边界需在 CI 验证。 |
| [附件归档防护](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/services/attachments.py:387>) · [孤儿扫描领导锁](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/db/orphan_scan_lock.py:12>) | 条件更新保护附件写入。非 PostgreSQL 路径跳过数据库 advisory lock。 | **有**。附件条目 `SELECT FOR UPDATE`，孤儿扫描通过单独的 PostgreSQL advisory lock 选主。并发需在 CI 验证。 |
| [GC 数据库时间](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/services/repositories_v2.py:470>) | `strftime('%Y-%m-%d %H:%M:%f000', 'now')`。 | **有**。`clock_timestamp()`。租约过期边界需在 CI 验证。 |
| [Alembic 环境](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/alembic/env.py:43>) · [迁移 0006](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/alembic/versions/0006_v2_markdown_kb.py:220>) | SQLite 的 batch 选项和 `sqlite_version()` 降级保护。 | **有**。PostgreSQL 不启用 SQLite batch，使用原生列操作。目标版本迁移需在 CI 验证。 |
| [默认数据库配置](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/core/config.py:19>) · [附件保留路径](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/services/attachment_storage.py:283>) | 默认本地 SQLite 文件、相对路径处理与数据库文件的保护。 | **不适用同一文件操作**。非 SQLite DSN 原样通过，PostgreSQL 无本地数据库文件可纳入媒体目录保护。 |
| [Codex 会话目录读取](<C:/Users/wzz/Documents/ChatGPT/nesti工作区/ExplainLab-audit-fixes/backend/app/services/agent_hub.py:1118>) | `sqlite3.connect(..., mode=ro)` 读取 Codex 本地目录。 | **无 PostgreSQL 替代，也不需要**。这是第三方本地数据源，独立于 ExplainLab 主库方言。 |

