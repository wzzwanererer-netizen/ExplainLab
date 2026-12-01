"""Assemble bounded active context for a newly connected agent."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import ItemTagORM, KnowledgeItemORM, KnowledgeSpace, TagORM
from app.services.memory_archive import redact_memory_text

MAX_CONTEXT_CHARS = 2000
_PREFERENCES = ("偏好", "preference", "preferences")
_PROJECT_SUMMARIES = ("项目摘要", "project-summary", "project_summary")


def _tag_filter(names: tuple[str, ...]):
    return KnowledgeItemORM.id.in_(
        select(ItemTagORM.item_id)
        .join(TagORM, TagORM.id == ItemTagORM.tag_id)
        .where(func.lower(TagORM.name).in_(names))
    )


def _entry(item: KnowledgeItemORM) -> str:
    return redact_memory_text(f"- {item.title}：{item.content}")


def _bounded_block(text: str, limit: int) -> str:
    return text[:MAX_CONTEXT_CHARS].encode()[:limit].decode("utf-8", errors="ignore")


def build_context_pack(
    session: Session,
    *,
    project: KnowledgeSpace | None,
    recent_limit: int,
    max_tokens: int,
    agent_active_session: dict[str, Any] | None = None,
) -> dict:
    from app.services.collaboration_preset import is_item_visible

    active = select(KnowledgeItemORM).where(KnowledgeItemORM.status == "active").order_by(
        KnowledgeItemORM.updated_at.desc(), KnowledgeItemORM.id.desc(),
    )
    all_spaces = list(session.scalars(select(KnowledgeSpace)).all())
    excluded_space_ids = [
        sp.id
        for sp in all_spaces
        if sp.name.startswith("文件夹 ·") or not is_item_visible(sp, agent_active_session)
    ]
    visible = (
        active.where(
            (KnowledgeItemORM.space_id.is_(None))
            | KnowledgeItemORM.space_id.not_in(excluded_space_ids)
        )
        if excluded_space_ids
        else active
    )
    preferences = list(session.scalars(visible.where(_tag_filter(_PREFERENCES)).limit(5)))

    project_lines: list[str] = []
    project_ids: set[str] = set()
    if project is not None:
        project_lines.append(redact_memory_text(project.name))
        if project.description:
            project_lines.append(redact_memory_text(project.description))
        summaries = list(session.scalars(
            active.where(KnowledgeItemORM.space_id == project.id, _tag_filter(_PROJECT_SUMMARIES))
            .limit(3)
        ))
        project_lines.extend(_entry(item) for item in summaries)
        project_ids.update(item.id for item in summaries)

    displayed = project_ids | {item.id for item in preferences}
    recent = list(session.scalars(visible.where(KnowledgeItemORM.id.not_in(displayed)).limit(
        recent_limit
    )))

    def section(heading: str, entries: Iterable[str]) -> str:
        lines = list(entries)
        return f"{heading}\n" + "\n".join(lines) if lines else ""

    sections = [
        section("用户偏好", (_entry(item) for item in preferences)),
        section("指定项目摘要", project_lines),
        section("最近生效知识", (_entry(item) for item in recent)),
    ]
    sections = [text for text in sections if text]
    remaining = max_tokens - max(0, len(sections) - 1) * 2
    parts = []
    for index, text in enumerate(sections):
        # A byte budget bounds byte-based tokenizers without loading a provider model.
        chunk = _bounded_block(text, max(0, remaining // (len(sections) - index)))
        if chunk:
            parts.append(chunk)
            remaining -= len(chunk.encode())
    context = "\n\n".join(parts)
    return {
        "context": context,
        "characters": len(context),
        "max_tokens": max_tokens,
        "token_upper_bound": len(context.encode()),
        "project_space_id": project.id if project else None,
    }
