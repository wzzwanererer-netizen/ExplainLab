"""ExplainLab 本地 MCP Server（JSON-RPC 2.0 over stdio）。

让 Antigravity、Claude Desktop、Cursor、Codex、Windsurf、Cline 等任意支持 MCP 的
Agent 直接连接本地运行中的 ExplainLab 后端，实现：
- 检索用户已有知识库（混合 / 全文 / 向量）
- 将外部 Agent 的调研结论、踩坑经验、笔记自动记录进 ExplainLab（带来源追溯）
- 自动建立知识间语义关系（实时呈现在 Obsidian 知识星图中）
- 遵循 ExplainLab 审核门禁（对生效条目的修改自动进入审核队列）

运行方式：
    uv run --project d:\\ExplainLab python -m app.mcp_server
或通过环境变量指定后端地址：
    EXPLAINLAB_API_URL=http://127.0.0.1:8000
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import json
import os
import re
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx

from app.services.collaboration_preset import is_item_visible
from app.services.memory_archive import MAX_ARCHIVE_BYTES

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {
    "name": "explainlab-mcp",
    "version": "1.1.0",
}

DEFAULT_API_URL = "http://127.0.0.1:8000"
DEFAULT_MIN_VECTOR_SCORE = 0.55

_MUTED_SPACE_PREFIXES = ("文件夹 ·", "folder ·")
_MUTED_SPACE_ZH_KEYWORDS = ("测试", "沙箱", "临时")
_MUTED_SPACE_EN_RE = re.compile(
    r"(?:^|[^a-z])(?:test|sandbox)(?:$|[^a-z])",
    re.IGNORECASE,
)
_MUTED_SPACE_CAMEL_RE = re.compile(r"[a-z](?:Test|Sandbox)(?:$|[^a-z])")


def _is_muted_space_name(name: str) -> bool:
    """判断空间是否为默认静音空间（文件夹哨兵 / 测试 / 沙箱 / 临时空间）。"""
    clean = name.strip()
    if not clean:
        return False
    lower = clean.lower()
    if any(lower.startswith(prefix) for prefix in _MUTED_SPACE_PREFIXES):
        return True
    if any(kw in clean for kw in _MUTED_SPACE_ZH_KEYWORDS):
        return True
    return bool(_MUTED_SPACE_EN_RE.search(clean) or _MUTED_SPACE_CAMEL_RE.search(clean))

TOOLS: list[dict[str, Any]] = [
    {
        "name": "explainlab_health",
        "description": "检查本地 ExplainLab 知识库后端运行状态、数据库与模型就绪情况。",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_list_spaces",
        "description": "列出 ExplainLab 中的全部知识空间（个人总知识库及各项目空间）。",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_create_space",
        "description": "在 ExplainLab 中创建一个新的项目知识空间。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "空间名称"},
                "description": {"type": "string", "description": "可选空间说明"},
            },
            "required": ["name"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_search_knowledge",
        "description": (
            "在用户的 ExplainLab 知识库中执行混合检索（全文 + 语义向量），默认开启防上下文污染闸门"
            "（仅召回 active 生效记忆、排除测试/文件夹哨兵空间、过滤低相关纯向量结果，并附带 space_name）。"
            "零正式结果时，relaxed_preview 可列出最多三条低于向量阈值的候选。"
            "建议在回答技术问题或开始新任务前先调用，复用用户已沉淀的知识。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "检索关键词或问题"},
                "space_id": {"type": "string", "description": "可选，限定知识空间 ID"},
                "agent_name": {
                    "type": "string",
                    "description": "可选，当前调用方 Agent 名称（用于 L3 协作会话可见性隔离）",
                },
                "mode": {
                    "type": "string",
                    "enum": ["hybrid", "fts", "vector"],
                    "description": "检索模式，默认 hybrid",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 30,
                    "description": "返回条数上限，默认 8",
                },
                "include_drafts": {
                    "type": "boolean",
                    "description": "是否包含未审核草稿（draft）；默认 false，仅召回已生效（active）记忆以防污染",
                },
                "include_muted_spaces": {
                    "type": "boolean",
                    "description": "是否包含测试空间（*Test/测试/沙箱）与文件夹哨兵空间；默认 false（显式传 space_id 时不受此限）",
                },
                "min_vector_score": {
                    "type": "number",
                    "minimum": 0,
                    "maximum": 1,
                    "description": (
                        f"纯向量召回的最低相似度阈值，默认 {DEFAULT_MIN_VECTOR_SCORE:.2f}；"
                        "低于阈值且全文未命中关键词的结果将被过滤"
                    ),
                },
            },
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_export_knowledge",
        "description": "导出版本化记忆 ZIP。仅对副本脱敏，附 redaction-report.txt。输出路径不得已存在。",
        "inputSchema": {
            "type": "object",
            "properties": {"output_path": {"type": "string", "description": "目标 ZIP 的绝对路径"}},
            "required": ["output_path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_import_knowledge",
        "description": (
            "合并版本化记忆 ZIP。默认逐条跳过脱敏覆盖冲突，"
            "只有显式开启 allow_redacted_overwrite 才覆盖含原文的条目。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "input_path": {"type": "string", "description": "来源 ZIP 的绝对路径"},
                "allow_redacted_overwrite": {"type": "boolean", "default": False},
            },
            "required": ["input_path"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_get_context_pack",
        "description": "取得入场上下文，包括生效的近期知识、偏好和指定项目摘要，最多 2000 字。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_space_id": {"type": "string", "description": "可选的项目空间 ID"},
                "agent_name": {
                    "type": "string",
                    "description": "可选，当前调用方 Agent 名称（用于 L3 协作会话可见性隔离）",
                },
                "recent_limit": {"type": "integer", "minimum": 1, "maximum": 30},
                "max_tokens": {"type": "integer", "minimum": 1, "maximum": 2000},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_list_knowledge",
        "description": (
            "新 agent 接入时用本工具做全量吸收；search 仅用于相关性检索。"
            "按 space_id 列出条目的 id、title、完整 content、space_name 和 status，"
            "包含全部状态。分页从 offset=0 开始，每次加上实际返回条数，直到不足 limit 或返回空列表。"
            "limit 每页 1–200 条；只传 offset 时每页 100 条，两者均不传时一次返回全部。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "space_id": {"type": "string", "description": "可选，知识空间 ID"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 200},
                "offset": {"type": "integer", "minimum": 0},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_get_knowledge",
        "description": "读取某条知识的完整正文、来源引用、语义关系与双向链接。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "item_id": {"type": "string", "description": "知识条目 ID"},
            },
            "required": ["item_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_record_knowledge",
        "description": (
            "将外部 Agent 产生的结论、经验、架构笔记或调研摘要记录到 ExplainLab 知识库。"
            "会自动附加来源追溯（记录是哪个 Agent 写入的），并可选建立与其他知识的关联。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "知识标题（简洁明确）"},
                "content": {"type": "string", "description": "知识正文（支持 Markdown）"},
                "space_id": {
                    "type": "string",
                    "description": (
                        "可选，目标知识空间 ID；填 'main' 表示写入个人总知识库（主库）；"
                        "不填且提供了 agent_name 时，会自动按该 Agent 名称归入/创建专属副库（如 'Agent · Cursor'）"
                    ),
                },
                "auto_agent_space": {
                    "type": "boolean",
                    "description": "未指定 space_id 时是否自动归入/创建该 Agent 专属副库，默认 true",
                },
                "agent_name": {
                    "type": "string",
                    "description": "写入该知识的 Agent 名称，如 Cursor / Claude / Antigravity / Codex",
                },
                "source_uri": {
                    "type": "string",
                    "description": "可选，来源链接或本地文件路径",
                },
                "excerpt": {
                    "type": "string",
                    "description": "可选，上下文摘录（说明该知识是如何得出的）",
                },
                "activate": {
                    "type": "boolean",
                    "description": (
                        "是否直接标记为生效（active）；不传时按受信任 Agent 白名单自动判定"
                        "（白名单内自动生效，否则存为草稿 draft）"
                    ),
                },
                "check_duplicates": {
                    "type": "boolean",
                    "description": (
                        "写入前是否执行同空间 0.92 阈值去重检查（只提示不覆盖，否定词/数值/日期/版本差异强制放行）"
                    ),
                },
                "force_create": {
                    "type": "boolean",
                    "description": "当 check_duplicates=true 发现疑似重复时，设为 true 可强制继续新建",
                },
                "related_to": {
                    "type": "array",
                    "description": "可选，同步建立与其他知识条目的语义关系",
                    "items": {
                        "type": "object",
                        "properties": {
                            "target_id": {"type": "string"},
                            "relation_type": {
                                "type": "string",
                                "enum": [
                                    "related",
                                    "depends_on",
                                    "refines",
                                    "duplicate_of",
                                    "contradicts",
                                ],
                            },
                        },
                        "required": ["target_id"],
                    },
                },
            },
            "required": ["title", "content"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_check_duplicates",
        "description": (
            "检查目标空间中是否存在与候选内容高度相似（默认 >=0.92）的疑似重复条目。"
            "仅返回候选与建议动作，不会自动合并或覆盖；若否定词/数值/日期/版本号存在差异则强制不判重。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "候选知识标题"},
                "content": {"type": "string", "description": "候选知识正文"},
                "space_id": {"type": "string", "description": "可选，目标知识空间 ID（不传表示个人总知识库）"},
                "threshold": {"type": "number", "minimum": 0.5, "maximum": 1.0},
                "exclude_id": {"type": "string", "description": "可选，排除的条目 ID"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 20},
            },
            "required": ["title", "content"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_demote_knowledge",
        "description": (
            "将 24 小时内自动生效（或新建生效）的 active 条目一键快速降级回 draft，立即退出默认检索。"
            "超过 24 小时窗口将返回 409 DEMOTE_WINDOW_EXPIRED。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "item_id": {"type": "string", "description": "知识条目 ID"},
                "reason": {"type": "string", "description": "可选，降级原因说明"},
            },
            "required": ["item_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_governance_health",
        "description": "获取记忆库治理健康度巡检报告：疑似重复对、长期未命中/待复查条目、24 小时内可快速降级条目。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "space_id": {"type": "string", "description": "可选，限定单个空间 ID"},
                "stale_days": {"type": "integer", "minimum": 1, "maximum": 365},
                "dedup_threshold": {"type": "number", "minimum": 0.5, "maximum": 1.0},
                "max_items": {"type": "integer", "minimum": 1, "maximum": 200},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_get_collaboration_context",
        "description": (
            "按三层记忆模型（L1 个人 + L2 绑定项目 + L3 当前免重启协作房间）获取防串味上下文。"
            "不同协作房间与独立模式之间严格隔离。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "agent_name": {"type": "string", "description": "当前调用的 Agent 名称"},
                "recent_limit": {"type": "integer", "minimum": 1, "maximum": 30},
                "max_tokens": {"type": "integer", "minimum": 1, "maximum": 2000},
            },
            "required": ["agent_name"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_start_collaboration",
        "description": "开启一个 L3 多 Agent 协作房间并免重启绑定参与 Agent（支持内置预设如 dev-pair / arch-review / full-squad）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "协作房间标题"},
                "preset_id": {"type": "string", "description": "可选，预设 ID（dev-pair / arch-review / full-squad）"},
                "participants": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "可选，参与协作的 Agent 名称列表",
                },
                "project_space_id": {"type": "string", "description": "可选，关联的 L2 项目空间 ID"},
                "auto_bind": {"type": "boolean", "description": "是否立即免重启绑定参与 Agent，默认 true"},
            },
            "required": ["title"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_bind_collaboration",
        "description": "免重启动态切换某个 Agent 的当前 L3 协作房间（session_id 传 null 或省略则退回独立隔离模式）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "agent_name": {"type": "string", "description": "Agent 名称"},
                "session_id": {"type": ["string", "null"], "description": "目标协作房间 ID，传 null 表示解绑"},
            },
            "required": ["agent_name"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_close_collaboration",
        "description": "结束 L3 协作房间并自动解绑全部参与 Agent，可选将协作纪要沉淀到 L2 项目空间或 L1 个人总库。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string", "description": "协作房间 ID"},
                "summary_title": {"type": "string", "description": "可选，沉淀纪要标题"},
                "summary_content": {"type": "string", "description": "可选，沉淀纪要正文"},
                "promote_to_space_id": {"type": "string", "description": "可选，沉淀目标空间 ID（传 main 写入主库）"},
            },
            "required": ["session_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_update_knowledge",
        "description": (
            "更新已有知识条目的标题、正文或状态。"
            "注意：修改已生效（active）条目时，ExplainLab 会自动将其转入审核队列（HTTP 202）等待用户确认。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "item_id": {"type": "string", "description": "知识条目 ID"},
                "title": {"type": "string", "description": "可选，新标题"},
                "content": {"type": "string", "description": "可选，新正文"},
                "status": {
                    "type": "string",
                    "enum": ["draft", "active", "archived"],
                    "description": "可选，新状态",
                },
            },
            "required": ["item_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_link_knowledge",
        "description": "在两条知识之间建立语义关系，实时反映在 ExplainLab 的知识星图中。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "source_id": {"type": "string", "description": "源知识条目 ID"},
                "target_id": {"type": "string", "description": "目标知识条目 ID"},
                "relation_type": {
                    "type": "string",
                    "enum": [
                        "related",
                        "depends_on",
                        "refines",
                        "duplicate_of",
                        "contradicts",
                    ],
                    "description": "关系类型，默认 related",
                },
                "confidence": {
                    "type": "number",
                    "minimum": 0,
                    "maximum": 1,
                    "description": "置信度 0~1，默认 0.9",
                },
            },
            "required": ["source_id", "target_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_get_graph",
        "description": "获取 ExplainLab 知识关系图谱的节点与边，帮助 Agent 理解知识拓扑结构。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "space_id": {"type": "string", "description": "可选，空间 ID"},
                "include_archived": {
                    "type": "boolean",
                    "description": "是否包含已归档条目，默认 false",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_list_reviews",
        "description": "查看 ExplainLab 审核队列中的待审核或已处理条目。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {
                    "type": "string",
                    "enum": ["pending", "approved", "rejected"],
                    "description": "可选，按审核状态筛选",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_list_agent_sessions",
        "description": (
            "跨 Agent 无缝接力（纯只读，不会写入知识库）：列出本机其他 AI 助手"
            "（如 Codex、Claude Code、Antigravity、DSH、Cursor、Qoder）最近的本地对话列表，"
            "便于在某个助手额度用完时快速找到刚才讨论的会话并无缝继续。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "agent_name": {
                    "type": "string",
                    "description": "可选，按助手名筛选，如 codex / claude / antigravity / dsh / cursor / qoder",
                },
                "keyword": {
                    "type": "string",
                    "description": "可选，按项目名或对话内容关键词筛选",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 30,
                    "description": "返回会话条数上限，默认 10",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "explainlab_read_agent_session",
        "description": (
            "跨 Agent 无缝接力（纯只读，零污染知识库，自动脱敏）：读取 explainlab_list_agent_sessions 返回的"
            "某条本地会话对话内容（保留开头目标与最新进展），让当前 Agent 无缝接着上一个 Agent 继续工作。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "file_path": {
                    "type": "string",
                    "description": "会话文件路径（从 explainlab_list_agent_sessions 返回的 file_path 字段获取）",
                },
                "max_chars": {
                    "type": "integer",
                    "minimum": 1000,
                    "maximum": 30000,
                    "description": "最大返回字符数，默认 12000",
                },
            },
            "required": ["file_path"],
            "additionalProperties": False,
        },
    },
]

RESOURCES: list[dict[str, Any]] = [
    {
        "uri": "explainlab://spaces",
        "name": "ExplainLab Knowledge Spaces",
        "description": "全部知识空间列表（JSON）",
        "mimeType": "application/json",
    },
    {
        "uri": "explainlab://graph",
        "name": "ExplainLab Knowledge Graph",
        "description": "当前知识关系图谱快照（JSON）",
        "mimeType": "application/json",
    },
]


class ExplainLabBackendError(RuntimeError):
    """调用本地 ExplainLab 后端失败时抛出的结构化错误。"""


class ExplainLabMCPServer:
    """MCP JSON-RPC 2.0 处理器，解耦传输层便于单元测试。"""

    def __init__(
        self,
        api_url: str | None = None,
        client: httpx.Client | None = None,
    ) -> None:
        base = (api_url or os.environ.get("EXPLAINLAB_API_URL") or DEFAULT_API_URL).rstrip("/")
        self.api_url = base
        self._owns_client = client is None
        self._client = client or httpx.Client(
            base_url=base,
            timeout=15.0,
            trust_env=False,
        )

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        allow_not_found: bool = False,
        binary: bool = False,
    ) -> tuple[int, Any]:
        try:
            resp = self._client.request(
                method,
                path,
                params=params,
                json=json_body,
            )
        except httpx.ConnectError as exc:
            raise ExplainLabBackendError(
                f"无法连接到本地 ExplainLab 后端 ({self.api_url})，请确认 ExplainLab 已启动。"
            ) from exc
        except httpx.TimeoutException as exc:
            raise ExplainLabBackendError(
                f"请求 ExplainLab 后端超时 ({self.api_url}{path})。"
            ) from exc

        if allow_not_found and resp.status_code == 404:
            return resp.status_code, None
        if resp.status_code >= 400:
            detail = ""
            try:
                body = resp.json()
                if isinstance(body, dict) and isinstance(body.get("detail"), str):
                    detail = body["detail"]
            except Exception:
                detail = resp.text[:200]
            raise ExplainLabBackendError(
                f"ExplainLab API 错误 (HTTP {resp.status_code}): {detail or path}"
            )

        if resp.status_code == 204 or not resp.content:
            return resp.status_code, None
        return resp.status_code, resp.content if binary else resp.json()

    def _ensure_agent_space(self, agent_name: str) -> dict[str, Any]:
        """按 Agent 名称查找或动态创建专属知识副库（如 'Agent · Cursor'）。"""
        clean_name = agent_name.strip() or "External"
        target_name = (
            clean_name if clean_name.lower().startswith("agent ·") else f"Agent · {clean_name}"
        )
        _, spaces = self._request("GET", "/api/spaces")
        if isinstance(spaces, list):
            for sp in spaces:
                if (
                    isinstance(sp, dict)
                    and isinstance(sp.get("name"), str)
                    and sp["name"].strip().lower() == target_name.lower()
                ):
                    return sp
        _, created_space = self._request(
            "POST",
            "/api/spaces",
            json_body={
                "name": target_name,
                "description": f"由 {clean_name} 自动沉淀的专属知识副库（可独立查看知识与关系图，也可在全部空间中与主库联合查看）",
            },
        )
        return created_space

    def _fetch_space_objects(self) -> dict[str, Any]:
        """获取 {space_id: SimpleNamespace(id, name, kind)} 映射，供可见性判定与名称展示使用。"""
        try:
            _, spaces = self._request("GET", "/api/spaces")
        except ExplainLabBackendError:
            return {}
        if not isinstance(spaces, list):
            return {}
        return {
            sp["id"]: SimpleNamespace(
                id=sp["id"],
                name=sp["name"],
                kind=sp.get("kind", "project"),
            )
            for sp in spaces
            if isinstance(sp, dict)
            and isinstance(sp.get("id"), str)
            and isinstance(sp.get("name"), str)
        }

    def _fetch_space_map(self) -> dict[str, str]:
        """获取 {space_id: space_name} 映射；后端不支持或失败时优雅回退空映射。"""
        return {sid: sp.name for sid, sp in self._fetch_space_objects().items()}

    def _search_knowledge(self, args: dict[str, Any]) -> Any:
        """执行带防上下文污染闸门与 L3 会话可见性隔离的 MCP 知识检索。"""
        limit = max(1, min(int(args.get("limit") or 8), 30))
        explicit_space_id = args.get("space_id")
        agent_name = args.get("agent_name")
        include_drafts = bool(args.get("include_drafts", False))
        include_muted_spaces = bool(args.get("include_muted_spaces", False))
        raw_min_score = args.get("min_vector_score")
        min_vector_score = (
            float(raw_min_score) if raw_min_score is not None else DEFAULT_MIN_VECTOR_SCORE
        )

        # 放大后端候选集，避免有效 active 记忆被前置的 draft/测试空间挤出 top-K
        fetch_limit = min(max(limit * 3, 24), 100)
        params: dict[str, Any] = {"query": args["query"], "limit": fetch_limit}
        if explicit_space_id:
            params["space_id"] = explicit_space_id
        if args.get("mode"):
            params["mode"] = args["mode"]

        status_code, data = self._request(
            "GET", "/api/search/candidates", params=params, allow_not_found=True
        )
        if status_code == 404:
            # 旧版后端由 /api/search 返回未过滤候选。
            _, data = self._request("GET", "/api/search", params=params)
        if not isinstance(data, dict) or not isinstance(data.get("results"), list):
            return data

        space_objs = self._fetch_space_objects()
        active_session: dict[str, Any] | None = None
        if isinstance(agent_name, str) and agent_name.strip():
            with contextlib.suppress(ExplainLabBackendError):
                _, route_data = self._request(
                    "GET",
                    "/api/memory/collaboration/route",
                    params={"agent_name": agent_name.strip()},
                )
                if isinstance(route_data, dict):
                    active_session = route_data.get("active_session")

        filtered_out: dict[str, int] = {
            "draft_or_archived": 0,
            "muted_space": 0,
            "low_vector_score": 0,
        }
        session_isolated = 0
        kept: list[dict[str, Any]] = []
        relaxed_candidates: list[dict[str, Any]] = []

        for hit in data["results"]:
            if not isinstance(hit, dict):
                continue

            status = hit.get("status")
            if status != "active" and not (include_drafts and status == "draft"):
                filtered_out["draft_or_archived"] += 1
                continue

            hit_space_id = hit.get("space_id")
            space_obj = space_objs.get(str(hit_space_id)) if hit_space_id is not None else None
            if not is_item_visible(space_obj, active_session):
                session_isolated += 1
                continue

            if hit_space_id is None:
                space_name = "个人总知识库"
            else:
                space_name = space_obj.name if space_obj is not None else "未知空间"

            if (
                not explicit_space_id
                and not include_muted_spaces
                and _is_muted_space_name(space_name)
            ):
                filtered_out["muted_space"] += 1
                continue

            channels = hit.get("channels")
            if isinstance(channels, dict) and "fts" not in channels and "vector" in channels:
                vector_score = float(channels["vector"])
                if vector_score < min_vector_score:
                    filtered_out["low_vector_score"] += 1
                    relaxed_candidates.append(
                        {
                            "item_id": hit["item_id"],
                            "title": hit["title"],
                            "vector_score": vector_score,
                            "space_name": space_name,
                        }
                    )
                    continue

            enriched = dict(hit)
            enriched["space_name"] = space_name

            kept.append(enriched)
            if len(kept) >= limit:
                break

        if session_isolated > 0:
            filtered_out["session_isolated"] = session_isolated

        result = dict(data)
        result["results"] = kept
        result["count"] = len(kept)
        result["guardrails"] = {
            "include_drafts": include_drafts,
            "include_muted_spaces": include_muted_spaces,
            "min_vector_score": min_vector_score,
            "draft_fallback_used": False,
            "filtered_out": filtered_out,
        }
        if not kept and relaxed_candidates:
            result["relaxed_preview"] = sorted(
                relaxed_candidates, key=lambda candidate: candidate["vector_score"], reverse=True
            )[:3]
            result["hint"] = "以下候选相关度低于阈值，未计入结果"
        return result

    def import_knowledge(self, path: Path, *, allow_redacted_overwrite: bool = False) -> Any:
        if not path.is_absolute() or path.suffix.lower() != ".zip":
            raise ExplainLabBackendError("请提供 ZIP 文件的绝对路径。")
        try:
            with path.open("rb") as archive:
                content = archive.read(MAX_ARCHIVE_BYTES + 1)
        except OSError as exc:
            raise ExplainLabBackendError("无法读取来源 ZIP。") from exc
        if len(content) > MAX_ARCHIVE_BYTES:
            raise ExplainLabBackendError("MEMORY_ARCHIVE_TOO_LARGE")
        _, result = self._request(
            "POST", "/api/memory/archive",
            json_body={
                "archive_base64": base64.b64encode(content).decode("ascii"),
                "allow_redacted_overwrite": allow_redacted_overwrite,
            },
        )
        return result

    def _call_tool(self, name: str, args: dict[str, Any]) -> Any:
        if name == "explainlab_health":
            _, data = self._request("GET", "/api/health")
            return data

        if name == "explainlab_list_spaces":
            _, data = self._request("GET", "/api/spaces")
            return data

        if name == "explainlab_create_space":
            _, data = self._request(
                "POST",
                "/api/spaces",
                json_body={
                    "name": args["name"],
                    "description": args.get("description"),
                },
            )
            return data

        if name == "explainlab_search_knowledge":
            return self._search_knowledge(args)

        if name == "explainlab_export_knowledge":
            path = Path(args["output_path"])
            if not path.is_absolute() or path.suffix.lower() != ".zip":
                raise ExplainLabBackendError("请提供 ZIP 文件的绝对路径。")
            _, content = self._request("GET", "/api/memory/archive", binary=True)
            try:
                with path.open("xb") as archive:
                    archive.write(content)
            except FileExistsError as exc:
                raise ExplainLabBackendError("目标 ZIP 已存在。") from exc
            except OSError as exc:
                raise ExplainLabBackendError("无法写入目标 ZIP。") from exc
            return {"output_path": str(path), "size_bytes": len(content)}

        if name == "explainlab_import_knowledge":
            return self.import_knowledge(
                Path(args["input_path"]),
                allow_redacted_overwrite=args.get("allow_redacted_overwrite") is True,
            )

        if name == "explainlab_get_context_pack":
            _, data = self._request("GET", "/api/memory/context-pack", params=args)
            return data

        if name == "explainlab_list_knowledge":
            params = {}
            if args.get("space_id"):
                params["space_id"] = args["space_id"]
            if "limit" in args or "offset" in args:
                params["limit"] = args.get("limit", 100)
                params["offset"] = args.get("offset", 0)
            _, data = self._request("GET", "/api/knowledge", params=params)
            if data:
                space_map = self._fetch_space_map()
                for item in data:
                    space_id = item["space_id"]
                    item["space_name"] = (
                        "个人总知识库" if space_id is None else space_map.get(space_id, "未知空间")
                    )
            return data

        if name == "explainlab_get_knowledge":
            item_id = args["item_id"]
            _, item = self._request("GET", f"/api/knowledge/{item_id}")
            _, relations = self._request("GET", f"/api/knowledge/{item_id}/relations")
            _, backlinks = self._request("GET", f"/api/knowledge/{item_id}/backlinks")
            return {
                "item": item,
                "relations": relations,
                "backlinks": backlinks,
            }

        if name == "explainlab_record_knowledge":
            agent_name = (args.get("agent_name") or "external-agent").strip()
            raw_space_id = args.get("space_id")
            auto_agent_space = args.get("auto_agent_space", True)

            resolved_space: dict[str, Any] | None = None
            target_space_id: str | None = None

            if isinstance(raw_space_id, str) and raw_space_id.strip():
                stripped = raw_space_id.strip()
                if stripped.lower() == "session":
                    _, route_data = self._request(
                        "GET",
                        "/api/memory/collaboration/route",
                        params={"agent_name": agent_name},
                    )
                    active_session = route_data.get("active_session")
                    if active_session and active_session.get("space_id"):
                        target_space_id = active_session["space_id"]
                        resolved_space = {
                            "id": active_session["space_id"],
                            "name": active_session["space_name"],
                            "kind": "session",
                        }
                    elif auto_agent_space and args.get("agent_name"):
                        resolved_space = self._ensure_agent_space(agent_name)
                        target_space_id = resolved_space["id"]
                elif stripped.lower() != "main":
                    target_space_id = stripped
            elif auto_agent_space and args.get("agent_name"):
                resolved_space = self._ensure_agent_space(agent_name)
                target_space_id = resolved_space["id"]

            if args.get("check_duplicates") is True and not args.get("force_create"):
                dup_payload: dict[str, Any] = {
                    "title": args["title"],
                    "content": args["content"],
                }
                if target_space_id is not None:
                    dup_payload["space_id"] = target_space_id
                _, dup_check = self._request(
                    "POST", "/api/memory/governance/check-duplicates", json_body=dup_payload
                )
                if dup_check.get("has_duplicates"):
                    return {
                        "recorded": False,
                        "suspected_duplicates": dup_check.get("suspected_duplicates", []),
                        "guard_protected": dup_check.get("guard_protected", []),
                        "threshold": dup_check.get("threshold", 0.92),
                        "hint": (
                            "检测到同空间疑似重复条目（未自动合并或覆盖）。"
                            "请确认跳过、更新已有条目，或传入 force_create=true 强制新建。"
                        ),
                    }

            create_payload: dict[str, Any] = {
                "title": args["title"],
                "content": args["content"],
            }
            if target_space_id:
                create_payload["space_id"] = target_space_id

            _, created = self._request("POST", "/api/knowledge", json_body=create_payload)
            item_id = created["id"]

            source_uri = args.get("source_uri") or f"agent://{agent_name}"
            excerpt = args.get("excerpt") or f"由外部 Agent（{agent_name}）通过 MCP 自动记录"
            _, source_ref = self._request(
                "POST",
                f"/api/knowledge/{item_id}/sources",
                json_body={
                    "source_type": "import",
                    "uri": source_uri,
                    "excerpt": excerpt,
                },
            )

            explicit_activate = args.get("activate")
            should_activate = explicit_activate is True
            auto_activated_by_trust = False
            if explicit_activate is None:
                with contextlib.suppress(ExplainLabBackendError):
                    _, trust_data = self._request("GET", "/api/memory/governance/trust")
                    trusted_names = {
                        str(n).strip().lower()
                        for n in (trust_data.get("trusted_agents") or [])
                        if str(n).strip()
                    }
                    if agent_name.lower() in trusted_names:
                        should_activate = True
                        auto_activated_by_trust = True

            activation: dict[str, Any] | None = None
            if should_activate:
                status_code, patch_data = self._request(
                    "PATCH",
                    f"/api/knowledge/{item_id}",
                    json_body={"status": "active"},
                )
                if status_code == 202:
                    activation = {"state": "pending_review", "review": patch_data}
                else:
                    created = patch_data
                    if auto_activated_by_trust:
                        with contextlib.suppress(ExplainLabBackendError):
                            self._request(
                                "POST",
                                f"/api/memory/governance/items/{item_id}/stamp",
                                json_body={
                                    "source_agent": agent_name,
                                    "auto_activated": True,
                                },
                            )
                        activation = {
                            "state": "active",
                            "auto_activated": True,
                            "trusted_agent": agent_name,
                        }
                    else:
                        activation = {"state": "active"}

            linked_relations: list[Any] = []
            for rel in args.get("related_to") or []:
                target_id = rel.get("target_id")
                if not target_id:
                    continue
                _, rel_data = self._request(
                    "POST",
                    f"/api/knowledge/{item_id}/relations",
                    json_body={
                        "target_id": target_id,
                        "relation_type": rel.get("relation_type") or "related",
                        "confidence": 0.9,
                    },
                )
                linked_relations.append(rel_data)

            return {
                "recorded": True,
                "space": resolved_space,
                "item": created,
                "source_ref": source_ref,
                "activation": activation,
                "relations_created": linked_relations,
            }

        if name == "explainlab_check_duplicates":
            payload: dict[str, Any] = {
                "title": args["title"],
                "content": args["content"],
            }
            for key in ("space_id", "threshold", "exclude_id", "limit"):
                if key in args and args[key] is not None:
                    payload[key] = args[key]
            _, data = self._request(
                "POST", "/api/memory/governance/check-duplicates", json_body=payload
            )
            return data

        if name == "explainlab_demote_knowledge":
            item_id = args["item_id"]
            body: dict[str, Any] = {}
            if args.get("reason"):
                body["reason"] = args["reason"]
            _, data = self._request(
                "POST", f"/api/memory/governance/items/{item_id}/demote", json_body=body
            )
            return data

        if name == "explainlab_governance_health":
            params = {k: v for k, v in args.items() if v is not None}
            _, data = self._request("GET", "/api/memory/governance/health", params=params)
            return data

        if name == "explainlab_get_collaboration_context":
            params = {k: v for k, v in args.items() if v is not None}
            _, data = self._request("GET", "/api/memory/collaboration/context", params=params)
            return data

        if name == "explainlab_start_collaboration":
            body = {k: v for k, v in args.items() if v is not None}
            _, data = self._request("POST", "/api/memory/collaboration/sessions", json_body=body)
            return data

        if name == "explainlab_bind_collaboration":
            _, data = self._request(
                "POST",
                "/api/memory/collaboration/bindings",
                json_body={
                    "agent_name": args["agent_name"],
                    "session_id": args.get("session_id"),
                },
            )
            return data

        if name == "explainlab_close_collaboration":
            session_id = args["session_id"]
            body = {
                k: v
                for k, v in args.items()
                if k != "session_id" and v is not None
            }
            _, data = self._request(
                "POST",
                f"/api/memory/collaboration/sessions/{session_id}/close",
                json_body=body,
            )
            return data

        if name == "explainlab_update_knowledge":
            item_id = args["item_id"]
            patch: dict[str, Any] = {}
            for key in ("title", "content", "status"):
                if key in args and args[key] is not None:
                    patch[key] = args[key]
            status_code, data = self._request(
                "PATCH",
                f"/api/knowledge/{item_id}",
                json_body=patch,
            )
            if status_code == 202:
                return {
                    "applied": False,
                    "submitted_for_review": True,
                    "review": data,
                }
            return {"applied": True, "item": data}

        if name == "explainlab_link_knowledge":
            _, data = self._request(
                "POST",
                f"/api/knowledge/{args['source_id']}/relations",
                json_body={
                    "target_id": args["target_id"],
                    "relation_type": args.get("relation_type") or "related",
                    "confidence": float(args.get("confidence", 0.9)),
                },
            )
            return data

        if name == "explainlab_get_graph":
            params = {}
            if args.get("space_id"):
                params["space_id"] = args["space_id"]
            if args.get("include_archived"):
                params["include_archived"] = "true"
            _, data = self._request("GET", "/api/graph", params=params)
            return data

        if name == "explainlab_list_reviews":
            params = {}
            if args.get("status"):
                params["status"] = args["status"]
            _, data = self._request("GET", "/api/reviews", params=params)
            return data

        if name == "explainlab_list_agent_sessions":
            params = {"limit": int(args.get("limit") or 10)}
            if args.get("agent_name"):
                params["agent_name"] = args["agent_name"]
            if args.get("keyword"):
                params["keyword"] = args["keyword"]
            _, data = self._request("GET", "/api/agents/handoff/sessions", params=params)
            return data

        if name == "explainlab_read_agent_session":
            _, data = self._request(
                "POST",
                "/api/agents/handoff/read",
                json_body={
                    "file_path": args["file_path"],
                    "max_chars": int(args.get("max_chars") or 12000),
                },
            )
            return data

        raise ValueError(f"Unknown tool: {name}")

    def _read_resource(self, uri: str) -> dict[str, Any]:
        if uri == "explainlab://spaces":
            _, data = self._request("GET", "/api/spaces")
        elif uri == "explainlab://graph":
            _, data = self._request("GET", "/api/graph")
        else:
            raise ValueError(f"Unknown resource URI: {uri}")
        return {
            "contents": [
                {
                    "uri": uri,
                    "mimeType": "application/json",
                    "text": json.dumps(data, ensure_ascii=False, indent=2),
                }
            ]
        }

    def handle_message(self, message: dict[str, Any]) -> dict[str, Any] | None:
        """处理单条 JSON-RPC 2.0 消息；通知类消息返回 None。"""
        method = message.get("method")
        msg_id = message.get("id")
        params = message.get("params") or {}

        # 通知（无 id）不返回响应
        if msg_id is None:
            return None

        try:
            if method == "initialize":
                result: Any = {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {
                        "tools": {},
                        "resources": {},
                    },
                    "serverInfo": SERVER_INFO,
                }
            elif method == "ping":
                result = {}
            elif method == "tools/list":
                result = {"tools": TOOLS}
            elif method == "tools/call":
                tool_name = params.get("name")
                tool_args = params.get("arguments") or {}
                if not isinstance(tool_name, str):
                    raise ValueError("Missing tool name")
                try:
                    output = self._call_tool(tool_name, tool_args)
                    result = {
                        "content": [
                            {
                                "type": "text",
                                "text": json.dumps(output, ensure_ascii=False, indent=2),
                            }
                        ],
                        "isError": False,
                    }
                except ExplainLabBackendError as exc:
                    result = {
                        "content": [{"type": "text", "text": str(exc)}],
                        "isError": True,
                    }
            elif method == "resources/list":
                result = {"resources": RESOURCES}
            elif method == "resources/read":
                uri = params.get("uri")
                if not isinstance(uri, str):
                    raise ValueError("Missing resource uri")
                result = self._read_resource(uri)
            else:
                return {
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "error": {"code": -32601, "message": f"Method not found: {method}"},
                }

            return {"jsonrpc": "2.0", "id": msg_id, "result": result}
        except ValueError as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32602, "message": str(exc)},
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32603, "message": f"Internal error: {type(exc).__name__}"},
            }


def serve_stdio() -> None:
    """运行 MCP stdio 事件循环（newline-delimited JSON-RPC 2.0）。"""
    # Windows 下强制 UTF-8，避免中文知识标题/内容乱码
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    server = ExplainLabMCPServer()
    try:
        for raw_line in sys.stdin:
            line = raw_line.lstrip("\ufeff").strip()
            if not line:
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError:
                err_resp = {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32700, "message": "Parse error"},
                }
                sys.stdout.write(json.dumps(err_resp, ensure_ascii=False) + "\n")
                sys.stdout.flush()
                continue

            if not isinstance(message, dict):
                continue

            response = server.handle_message(message)
            if response is not None:
                sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
                sys.stdout.flush()
    finally:
        server.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="ExplainLab MCP Server")
    subcommands = parser.add_subparsers(dest="command")
    command = subcommands.add_parser("import-knowledge", help="导入版本化记忆 ZIP")
    command.add_argument("input_path", type=Path)
    command.add_argument("--allow-redacted-overwrite", action="store_true")
    options = parser.parse_args()
    if options.command is None:
        serve_stdio()
        return
    server = ExplainLabMCPServer()
    try:
        result = server.import_knowledge(
            options.input_path.resolve(),
            allow_redacted_overwrite=options.allow_redacted_overwrite,
        )
        print(json.dumps(result, ensure_ascii=True))
    except ExplainLabBackendError as exc:
        parser.exit(1, f"{exc}\n")
    finally:
        server.close()


if __name__ == "__main__":
    main()
