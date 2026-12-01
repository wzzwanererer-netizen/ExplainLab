"""Versioned memory interchange endpoints used by the local MCP server."""

import base64
import binascii
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.session import get_session
from app.dependencies import get_embedder
from app.services.context_pack import build_context_pack
from app.services.memory_archive import MAX_ARCHIVE_BYTES, export_memory_zip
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
