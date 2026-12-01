# Nesti · AI 工作空间（ExplainLab V3）

[![CI (Windows / macOS / Linux)](https://github.com/wzzwanererer-netizen/ExplainLab/actions/workflows/ci.yml/badge.svg)](https://github.com/wzzwanererer-netizen/ExplainLab/actions/workflows/ci.yml)
[![Release v3.0.0](https://img.shields.io/github/v/release/wzzwanererer-netizen/ExplainLab)](https://github.com/wzzwanererer-netizen/ExplainLab/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![ExplainLab Banner](docs/assets/explainlab-banner.png)

> **给电脑里所有 AI 助手装上同一个本地「长期海马体」** · 100% 本地隐私、跨 22 款主流 AI 助手共享记忆、乱文件夹资产化管理、一键生成办公成品、多层级知识宇宙 V2.5，以及可扩展的 Theme Studio 3.0 整站换装引擎。

- **产品官网**：https://wzzwanererer-netizen.github.io/ExplainLab/
- **Windows 一键体验包**：https://github.com/wzzwanererer-netizen/ExplainLab/releases/latest
- **演示视频（B站）**：https://www.bilibili.com/video/BV1dgykzrE7h/

| 平台 | 支持状态 | 启动方式 |
| :--- | :--- | :--- |
| **Windows 10 / 11** | ✅ 真机完整验证 | 下载 Release 一键体验包，双击 `一键启动-Nesti工作空间.bat` |
| **macOS (Apple Silicon / Intel)** | 🧪 跨平台源码支持（GitHub Actions `macos-latest` CI 验证） | 克隆仓库后运行 `chmod +x start-nesti.sh scripts/explainlab-mcp.sh && ./start-nesti.sh` |
| **Linux (Ubuntu / WSL2 等)** | 🧪 跨平台源码支持（GitHub Actions `ubuntu-latest` CI 验证） | 克隆仓库后运行 `chmod +x start-nesti.sh scripts/explainlab-mcp.sh && ./start-nesti.sh` |

---

## 为什么做 Nesti / ExplainLab V3？

你电脑里可能同时装了 Claude Code、Cursor、Codex、Antigravity、Trae、CodeBuddy、Qoder、豆包工作、千问办公……但它们彼此孤立，过几天就「金鱼脑失忆」；桌面和下载文件夹里也堆满了散落的 Word / PDF / PPT / Excel。

**ExplainLab V3（Nesti · AI 工作空间）** 就是为此而生的 **本地 AI 长期记忆中枢 + 个人知识资产工作台**。

---

## 核心特性（V3 完整版）

1. **多 Agent 统一记忆外脑（支持 22 款主流 AI 助手 + MCP 共享记忆）**
   - 内置标准 MCP Server（JSON-RPC 2.0 over stdio），支持一键接入 **Antigravity、Claude Code、Cursor、Codex、Trae CN、CodeBuddy、WorkBuddy、Qoder、Kimi、QwenWork、DSH、OpenCode、GitHub Copilot** 等主流助手；
   - 每个外部 Agent 自动拥有独立副库（`Agent · xxx`），与个人主知识库隔离，同时支持 **自动对话吸尘**、**自选对话精炼入库** 与 **跨 Agent 只读无缝接力**（零污染知识库）；
   - **MCP 防上下文污染 4 道闸门**：`explainlab_search_knowledge` 默认仅召回 `active` 生效记忆、自动静音测试空间（`*Test/测试/沙箱`）与文件夹哨兵空间、设置纯向量相关性地板（默认 `0.55`，拒绝硬凑 Top-K），并在结果中附带 `space_name` 与 `guardrails.filtered_out` 透明过滤统计，彻底防止多 Agent 串戏；
   - **任务完成临时悬浮弹窗**：AI 助手完成任务后右下角自动滑出透明悬浮窗询问是否入库，不抢焦点、不点 12 秒自动消失。

2. **全局快捷键「一键闪记」（`Alt + Shift + Space`） & 网址一键剪藏**
   - 在电脑任意软件里按下 `Alt + Shift + Space` 呼出居中极简悬浮输入条：支持文字灵感、`Ctrl + V` 粘贴截图秒存附件，粘贴 `https://` 链接自动触发 **网址一键剪藏**（剥离杂乱脚本/导航，转为干净 Markdown 卡片）。

3. **一键生成办公成品（支持自选保存目录）**
   - 纯本地零重依赖生成，无需安装 Office：在知识库顶部或卡片右键一键生成 **总结报告 PDF (.pdf)**、**16:9 汇报演示 PPT (.pptx)**、**可编辑 Word (.docx)** 与 **高清知识卡片长图 (.png)**。

4. **乱文件夹哨兵 + 内置文件资产库**
   - 只读监听本机桌面/下载等杂乱目录，一键收编 Word / Excel / PPT / PDF / ZIP / 图片 / 音视频（不搬运原文件）；
   - 内置 **原位阅读器**（Word/Excel/PPT/PDF/音视频直接看），右键一键在 Windows 资源管理器中精确定位。

5. **多层级知识宇宙 V2.5（L0 星系总览 → L3 记忆细节 + 时间演化）**
   - 彻底解决大规模知识图谱视觉拥挤：支持 **L0 宇宙总览**（HiDPI 旋臂星云 + 贝塞尔跨库光弧 + 雷达小地图）、**L1 知识星系**（半透明主题玻璃泡 + 微缩星座）、**L2 关系网络**（四叉树 Barnes-Hut $O(N \log N)$ 力导向加速）与 **L3 记忆细节** 四级钻取；
   - 支持 **按空间星系 / 零 Token 社区聚类**、**跟随明暗皮肤自动切换浅色星图/深空星云**、以及 **时间演化播放器与知识增长曲线**；
   - 支持 **卡片批量管理**（多选批量生效 / 批量移动空间 / 批量删除）、`[[双链]]` 自动补全、版本回滚与审核门禁（Review Queue）。

6. **Theme Studio 3.0 · 整站外壳布局 × 物理材质 × AI 换装引擎**
   - 内置 **11 套旗舰整站皮肤**（含 **Nesti Fluent、液态玻璃、猩红协议、京都和纸、小科书房、肥鱼咖啡馆、森系护眼、极简墨水屏、未来赛博、复古图书馆、爵士黑金**）；
   - 支持 **4 种外壳布局**（经典侧栏 / 顶部导航 / 悬浮玻璃岛 / 沉浸阅读）、**8 种物理材质**（液态玻璃 / 磨砂 / 拉丝金属 / 软陶 / 和纸 / CRT 等）、**6 套组件形态** 与 **4 档交互动效**；
   - 支持 **「AI 主题架构师」**（全新整站生成 + 局部微调）、**对比度自动自愈**、**本地 JSON 持久化重启不丢失** 以及 `.nesti-style.json` 风格插件导入导出。

7. **全原生 Windows 桌面体验**
   - Electron 无边框集成标题栏 + 系统托盘常驻 + 开机静默自启 + `Ctrl + K` 全局瞬搜 + 可视化「模型与 Key 设置」（支持 DeepSeek、通义千问、智谱 GLM、Kimi、SiliconFlow 及本地免费 Ollama）。

8. **V3.2 记忆中枢 · 三层记忆免重启协作 & 记忆治理护栏**
   - **三层隔离不串味（L1 个人 / L2 项目 / L3 协作会话）**：单一出口可见性判定 `is_item_visible` 覆盖 `build_context_pack`、`GET /api/search` 与 MCP `explainlab_search_knowledge`，非成员 Agent 无法检索或读取其他协作房间的 `active` 记忆（透明计入 `filtered_out.session_isolated`）；
   - **免重启预设协作控制台（`Alt + 8`）**：内置「双核开发协作 / 架构评审团 / 全员联合作战 / 单人隔离模式」4 套预设，前端一键切换任意 Agent 的当前协作房间，**无需修改客户端配置或重启**；结束房间时自动解绑防串味并可选一键沉淀纪要至 L2/L1；
   - **记忆治理双护栏**：支持 `EXPLAINLAB_TRUSTED_AGENTS` 受信任写入白名单与 **24 小时快速降级后悔药**（一键退回草稿立即退出默认检索）；支持同空间 **0.92 疑似去重**（只提示不覆盖，否定词/数值/日期/版本号不同强制放行）与记忆健康度巡检；
   - **一键脱敏 ZIP 跨机迁移**：导出包自动脱敏密钥/Token 并携带 `collaboration_bindings.json`，换机导入时一键恢复知识图谱、版本历史与活跃协作绑定。

---

## 架构概览

```text
外部 Agent 生态 (22 款主流 AI 助手 · Claude / Cursor / Codex / Antigravity / Trae / CodeBuddy ...)
        │  MCP (JSON-RPC 2.0 over stdio) + 本地会话只读接力
        ▼
  ExplainLab MCP Server ──┐
                          ├──HTTP + SSE /api──▶ FastAPI Backend (SQLAlchemy 2 + Alembic + 双库方言适配)
  Nesti 原生桌面端 ───────┘                              │  Protocol 端口注入
  (Electron + Theme Studio 3.0)                          ▼
                                            knowledge-core (纯 Python 领域核心，零 Web/ORM 依赖)
                                                         │
                                                         ▼
                                      SQLite FTS5 (桌面默认) / PostgreSQL tsvector (部署目标)
```

---

## 快速开始（Windows / macOS / Linux）

### 环境要求
- Python `3.11+` + [uv](https://docs.astral.sh/uv/)
- Node.js `>= 22.23.2`

### 1. 安装依赖与初始化数据库
```bash
# 安装 Python 后端与独立核心依赖（国内可加 UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple）
uv sync --locked

# 复制配置模板（也可启动后在软件「模型与 Key 设置」页面可视化配置）
cp backend/.env.example backend/.env

# 初始化本地 SQLite 数据库
cd backend && uv run alembic upgrade head
```

### 2. 启动原生 Electron 桌面端（推荐）
```bash
cd frontend && npm ci && npm run build
cd ../desktop && npm ci && npm start
```

### 3. 开发模式（Web 浏览器）
```bash
# 终端 1：启动 FastAPI 后端（http://127.0.0.1:8000）
cd backend && uv run uvicorn app.main:app --reload

# 终端 2：启动前端（http://localhost:5173）
cd frontend && npm ci && npm run dev
```

### 4. 接入本机 AI 助手（MCP）
详见 [docs/agent-mcp-setup.md](docs/agent-mcp-setup.md)，在任意支持 MCP 的客户端配置 `scripts/explainlab-mcp.cmd` 即可共享长期记忆。

---

## 测试与质量保障

```bash
# 后端 + knowledge-core 根级全量测试
uv run pytest -o addopts="--import-mode=importlib"

# 代码检查
uv run ruff check

# 前端单元测试、类型检查与构建（79 项）
cd frontend && npm run test && npm run typecheck && npm run build
```

---

## License

本项目采用 [MIT License](LICENSE) 开源。欢迎提交 Issue、PR 或分享你创作的 `.nesti-style.json` UI 风格插件！
