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
from app.services.collaboration_preset import (
    bind_agent_to_session,
    build_layered_context,
    clear_all_bindings,
    close_collaboration_session,
    create_collaboration_session,
    export_collaboration_bindings_bytes,
    get_collaboration_state,
    resolve_agent_active_session,
)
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
def export_archive(
    session: Annotated[Session, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> Response:
    try:
        archive = export_memory_zip(
            session,
            collaboration_bindings=export_collaboration_bindings_bytes(settings),
        )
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
    settings: Annotated[Settings, Depends(get_settings)],
    embedder: Annotated[Embedder | None, Depends(get_embedder)],
) -> dict[str, Any]:
    try:
        data = base64.b64decode(payload.archive_base64, validate=True)
        report, index_ids = merge_memory_zip(
            session,
            data,
            allow_redacted_overwrite=payload.allow_redacted_overwrite,
            settings=settings,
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
    settings: Annotated[Settings, Depends(get_settings)],
    project_space_id: str | None = None,
    agent_name: str | None = None,
    recent_limit: Annotated[int, Query(ge=1, le=30)] = 5,
    max_tokens: Annotated[int, Query(ge=1, le=2000)] = 2000,
) -> dict[str, Any]:
    project = get_space(session, project_space_id) if project_space_id is not None else None
    if project_space_id is not None and (project is None or project.kind != "project"):
        raise HTTPException(status_code=404, detail="MEMORY_PROJECT_NOT_FOUND")
    active_session = resolve_agent_active_session(session, settings, agent_name)
    return build_context_pack(
        session,
        project=project,
        recent_limit=recent_limit,
        max_tokens=max_tokens,
        agent_active_session=active_session,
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


class CollaborationSessionCreateIn(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    preset_id: str | None = Field(default=None, max_length=64)
    participants: list[str] | None = Field(default=None, max_length=20)
    project_space_id: str | None = None
    auto_bind: bool = True


class CollaborationBindIn(BaseModel):
    agent_name: str = Field(min_length=1, max_length=100)
    session_id: str | None = None


class CollaborationCloseIn(BaseModel):
    summary_title: str | None = Field(default=None, max_length=255)
    summary_content: str | None = None
    promote_to_space_id: str | None = None


@router.get("/collaboration/state")
def get_collaboration_overview(
    session: Annotated[Session, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """返回三层记忆（L1/L2/L3）汇总、协作预设、协作房间与免重启实时绑定表。"""
    return get_collaboration_state(session, settings)


@router.post("/collaboration/sessions", status_code=201)
def start_collaboration(
    payload: CollaborationSessionCreateIn,
    session: Annotated[Session, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """创建 L3 协作房间并可选立即免重启绑定参与 Agent。"""
    try:
        result = create_collaboration_session(
            session,
            settings,
            title=payload.title,
            preset_id=payload.preset_id,
            participants=payload.participants,
            project_space_id=payload.project_space_id,
            auto_bind=payload.auto_bind,
        )
        session.commit()
    except ValueError as exc:
        session.rollback()
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return result


@router.post("/collaboration/bindings")
def update_collaboration_binding(
    payload: CollaborationBindIn,
    session: Annotated[Session, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """免重启动态绑定或解绑单个 Agent 的当前 L3 协作房间。"""
    try:
        return bind_agent_to_session(
            session,
            settings,
            agent_name=payload.agent_name,
            session_id=payload.session_id,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0])) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/collaboration/bindings/clear")
def clear_collaboration_bindings(
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, int]:
    """一键切换单人隔离模式：解除全部 Agent 的 L3 协作绑定。"""
    return {"cleared": clear_all_bindings(settings)}


@router.get("/collaboration/context")
def get_collaboration_context(
    agent_name: Annotated[str, Query(min_length=1, max_length=100)],
    session: Annotated[Session, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
    recent_limit: Annotated[int, Query(ge=1, le=30)] = 5,
    max_tokens: Annotated[int, Query(ge=1, le=2000)] = 2000,
) -> dict[str, Any]:
    """按 L1(个人) + L2(绑定项目) + L3(当前协作房间) 返回防串味分层上下文。"""
    return build_layered_context(
        session,
        settings,
        agent_name=agent_name,
        recent_limit=recent_limit,
        max_tokens=max_tokens,
    )


@router.get("/collaboration/route")
def resolve_collaboration_route(
    agent_name: Annotated[str, Query(min_length=1, max_length=100)],
    session: Annotated[Session, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """查询指定 Agent 当前实时绑定的 L3 协作房间（无绑定时返回 active_session=None）。"""
    active = resolve_agent_active_session(session, settings, agent_name)
    return {"agent_name": agent_name, "active_session": active}


@router.post("/collaboration/sessions/{session_id}/close")
async def close_collaboration(
    session_id: str,
    payload: CollaborationCloseIn,
    session: Annotated[Session, Depends(get_session)],
    settings: Annotated[Settings, Depends(get_settings)],
    embedder: Annotated[Embedder | None, Depends(get_embedder)],
) -> dict[str, Any]:
    """结束 L3 协作房间、自动解绑参与 Agent，并可选沉淀纪要到 L2/L1。"""
    try:
        result = close_collaboration_session(
            session,
            settings,
            session_id=session_id,
            summary_title=payload.summary_title,
            summary_content=payload.summary_content,
            promote_to_space_id=payload.promote_to_space_id,
        )
        session.commit()
    except KeyError as exc:
        session.rollback()
        raise HTTPException(status_code=404, detail=str(exc.args[0])) from exc
    except ValueError as exc:
        session.rollback()
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    promoted_id = result.get("promoted_item_id")
    if promoted_id:
        await sync_index(session, embedder, index_ids=[UUID(promoted_id)])
        session.commit()
    return result
