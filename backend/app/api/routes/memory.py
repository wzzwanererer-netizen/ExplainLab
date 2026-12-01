"""Versioned memory interchange endpoints used by the local MCP server."""

import base64
import binascii
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.session import get_session
from app.dependencies import get_embedder
from app.models import KnowledgeItemORM
from app.services.context_pack import build_context_pack
from app.services.memory_archive import MAX_ARCHIVE_BYTES, export_memory_zip
from app.services.memory_governance import (
    DEFAULT_DEDUP_THRESHOLD,
    DEFAULT_DEMOTE_WINDOW_HOURS,
    DEFAULT_STALE_DAYS,
    build_governance_health,
    check_duplicates,
    demote_recent_item,
    mark_governance_metadata,
    record_search_hits,
)
from app.services.memory_import import MemoryArchiveError, merge_memory_zip
from app.services.retrieval import sync_index
from app.services.spaces import get_space
from knowledge_core.ports import Embedder

router = APIRouter(prefix="/memory", tags=["memory"])


@router.get("/archive")
def export_archive(session: Annotated[Session, Depends(get_session)]) -> Response:
    try:
        archive = export_memory_zip(session)
    except ValueError as exc:
        if str(exc) != "MEMORY_ARCHIVE_TOO_LARGE":
            raise
        raise HTTPException(status_code=413, detail="MEMORY_ARCHIVE_TOO_LARGE") from exc
    return Response(
        content=archive,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="explainlab-memory.zip"'},
    )


class MemoryArchiveIn(BaseModel):
    archive_base64: str = Field(min_length=1, max_length=4 * ((MAX_ARCHIVE_BYTES + 2) // 3))
    allow_redacted_overwrite: bool = False


@router.post("/archive")
async def import_archive(
    payload: MemoryArchiveIn,
    session: Annotated[Session, Depends(get_session)],
    embedder: Annotated[Embedder | None, Depends(get_embedder)],
) -> dict[str, Any]:
    try:
        data = base64.b64decode(payload.archive_base64, validate=True)
        report, index_ids = merge_memory_zip(
            session, data, allow_redacted_overwrite=payload.allow_redacted_overwrite,
        )
        session.commit()
    except binascii.Error as exc:
        raise HTTPException(status_code=422, detail="MEMORY_ARCHIVE_INVALID") from exc
    except MemoryArchiveError as exc:
        session.rollback()
        status = 413 if str(exc) == "MEMORY_ARCHIVE_TOO_LARGE" else 422
        raise HTTPException(status_code=status, detail=str(exc)) from exc
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail="MEMORY_ARCHIVE_CONFLICT") from exc
    if index_ids:
        await sync_index(session, embedder, index_ids=index_ids)
        session.commit()
    return report


@router.get("/context-pack")
def get_context_pack(
    session: Annotated[Session, Depends(get_session)],
    project_space_id: str | None = None,
    recent_limit: Annotated[int, Query(ge=1, le=30)] = 5,
    max_tokens: Annotated[int, Query(ge=1, le=2000)] = 2000,
) -> dict[str, Any]:
    project = get_space(session, project_space_id) if project_space_id is not None else None
    if project_space_id is not None and (project is None or project.kind != "project"):
        raise HTTPException(status_code=404, detail="MEMORY_PROJECT_NOT_FOUND")
    return build_context_pack(
        session, project=project, recent_limit=recent_limit, max_tokens=max_tokens,
    )


class DuplicateCheckIn(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    content: str = Field(min_length=1)
    space_id: str | None = None
    threshold: float = Field(default=DEFAULT_DEDUP_THRESHOLD, ge=0.5, le=1.0)
    exclude_id: str | None = None
    limit: int = Field(default=5, ge=1, le=20)


class DemoteItemIn(BaseModel):
    reason: str | None = Field(default=None, max_length=200)


class GovernanceStampIn(BaseModel):
    source_agent: str | None = Field(default=None, max_length=100)
    auto_activated: bool = False


class SearchHitsIn(BaseModel):
    item_ids: list[str] = Field(default_factory=list, max_length=100)


@router.get("/governance/trust")
def get_governance_trust(
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """返回当前受信任 Agent 白名单与 24h 快速降级窗口配置。"""
    return {
        "trusted_agents": settings.trusted_agents,
        "demote_window_hours": DEFAULT_DEMOTE_WINDOW_HOURS,
        "dedup_threshold": DEFAULT_DEDUP_THRESHOLD,
    }


@router.post("/governance/check-duplicates")
def check_memory_duplicates(
    payload: DuplicateCheckIn,
    session: Annotated[Session, Depends(get_session)],
) -> dict[str, Any]:
    """同空间 0.92 阈值疑似去重检查（只提示不合并，否定词/数值/日期/版本差异强制放行）。"""
    return check_duplicates(
        session,
        title=payload.title,
        content=payload.content,
        space_id=payload.space_id,
        threshold=payload.threshold,
        exclude_id=payload.exclude_id,
        limit=payload.limit,
    )


@router.post("/governance/items/{item_id}/demote")
async def demote_memory_item(
    item_id: str,
    payload: DemoteItemIn,
    session: Annotated[Session, Depends(get_session)],
    embedder: Annotated[Embedder | None, Depends(get_embedder)],
) -> dict[str, Any]:
    """在 24 小时快速降级窗口内将 active 条目一键降回 draft，立即退出默认检索。"""
    try:
        result = demote_recent_item(session, item_id, reason=payload.reason)
        session.commit()
    except KeyError as exc:
        session.rollback()
        raise HTTPException(status_code=404, detail=str(exc.args[0])) from exc
    except ValueError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except PermissionError as exc:
        session.rollback()
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    try:
        item_uuid = UUID(item_id)
    except ValueError:
        item_uuid = None
    if item_uuid is not None:
        await sync_index(session, embedder, index_ids=[item_uuid])
        session.commit()
    return result


@router.post("/governance/items/{item_id}/stamp")
def stamp_memory_governance(
    item_id: str,
    payload: GovernanceStampIn,
    session: Annotated[Session, Depends(get_session)],
) -> dict[str, Any]:
    """写入条目的治理溯源字段（source_agent / auto_activated_at）。"""
    row = session.get(KnowledgeItemORM, item_id)
    if row is None:
        raise HTTPException(status_code=404, detail="ITEM_NOT_FOUND")
    mark_governance_metadata(
        row,
        source_agent=payload.source_agent,
        auto_activated=payload.auto_activated,
    )
    session.commit()
    return {
        "item_id": row.id,
        "status": row.status,
        "source_agent": payload.source_agent or "user",
        "auto_activated": payload.auto_activated,
    }


@router.post("/governance/hits")
def record_memory_hits(
    payload: SearchHitsIn,
    session: Annotated[Session, Depends(get_session)],
) -> dict[str, int]:
    """记录检索命中次数与最近命中时间。"""
    updated = record_search_hits(session, payload.item_ids)
    session.commit()
    return {"updated": updated}


@router.get("/governance/health")
def get_governance_health(
    session: Annotated[Session, Depends(get_session)],
    space_id: str | None = None,
    stale_days: Annotated[int, Query(ge=1, le=365)] = DEFAULT_STALE_DAYS,
    dedup_threshold: Annotated[float, Query(ge=0.5, le=1.0)] = DEFAULT_DEDUP_THRESHOLD,
    max_items: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict[str, Any]:
    """记忆健康度巡检：重复候选、长期未命中/待复查条目、24h 可快速降级条目。"""
    if space_id is not None and get_space(session, space_id) is None:
        raise HTTPException(status_code=404, detail="SPACE_NOT_FOUND")
    return build_governance_health(
        session,
        space_id=space_id,
        stale_days=stale_days,
        dedup_threshold=dedup_threshold,
        max_items=max_items,
    )
