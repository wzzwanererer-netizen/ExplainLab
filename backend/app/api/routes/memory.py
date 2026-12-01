"""Versioned memory interchange endpoints used by the local MCP server."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.db.session import get_session
from app.services.memory_archive import export_memory_zip

router = APIRouter(prefix="/memory", tags=["memory"])


@router.get("/archive")
def export_archive(session: Annotated[Session, Depends(get_session)]) -> Response:
    return Response(
        content=export_memory_zip(session),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="explainlab-memory.zip"'},
    )
