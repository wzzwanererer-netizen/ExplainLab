"""Validation and transactional merge for versioned memory archives."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from io import BytesIO
from typing import Annotated, Any, Literal
from uuid import UUID
from zipfile import BadZipFile, ZipFile
from zlib import error as ZipDataError

from pydantic import BaseModel, Field, JsonValue, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    KnowledgeItemORM,
    KnowledgeRelationORM,
    KnowledgeSpace,
    KnowledgeVersionORM,
    SourceRefORM,
)
from app.services.collaboration_preset import (
    COLLAB_STATE_FILENAME,
    restore_collaboration_bindings,
)
from app.services.memory_archive import (
    ARCHIVE_FORMAT,
    ARCHIVE_VERSION,
    MAX_ARCHIVE_BYTES,
    MAX_MANIFEST_BYTES,
    REDACTED,
)
from app.services.repositories_v2 import SQLAlchemyTagRepository
from knowledge_core.domain.entities import KnowledgeStatus, RelationOrigin, RelationType, SourceType


class MemoryArchiveError(ValueError):
    """Invalid or unsupported archive."""


class _Space(BaseModel):
    id: UUID
    name: str = Field(min_length=1, max_length=200)
    kind: Literal["personal", "project", "session"]
    description: str | None
    created_at: datetime
    updated_at: datetime


class _Ref(BaseModel):
    id: UUID
    source_type: SourceType
    uri: str | None
    conversation_id: str | None = Field(max_length=36)
    excerpt: str | None
    created_at: datetime


class _Item(BaseModel):
    id: UUID
    space_id: UUID | None
    title: str = Field(min_length=1, max_length=500)
    content: str
    status: KnowledgeStatus
    extra_metadata: JsonValue
    tags: list[Annotated[str, Field(min_length=1, max_length=100)]] | None = None
    source_refs: list[_Ref]
    created_at: datetime
    updated_at: datetime


class _Relation(BaseModel):
    id: UUID
    source_id: UUID
    target_id: UUID
    relation_type: RelationType
    confidence: float = Field(ge=0, le=1)
    origin: RelationOrigin
    created_at: datetime


class _Version(BaseModel):
    id: UUID
    item_id: UUID
    version: int = Field(ge=1)
    title: str = Field(min_length=1, max_length=500)
    content: str
    change_summary: str | None
    created_at: datetime


class _Archive(BaseModel):
    format: str
    version: int
    spaces: list[_Space]
    knowledge: list[_Item]
    relations: list[_Relation]
    versions: list[_Version]


def _read_archive(payload: bytes) -> _Archive:
    if len(payload) > MAX_ARCHIVE_BYTES:
        raise MemoryArchiveError("MEMORY_ARCHIVE_TOO_LARGE")
    try:
        with ZipFile(BytesIO(payload)) as archive:
            members = archive.infolist()
            names = sorted(member.filename for member in members)
            if names not in (
                ["memory.json", "redaction-report.txt"],
                sorted(["memory.json", "redaction-report.txt", COLLAB_STATE_FILENAME]),
            ):
                raise MemoryArchiveError("MEMORY_ARCHIVE_INVALID")
            if sum(member.file_size for member in members) > MAX_MANIFEST_BYTES:
                raise MemoryArchiveError("MEMORY_ARCHIVE_TOO_LARGE")
            manifest = _Archive.model_validate_json(archive.read("memory.json"))
    except (BadZipFile, RuntimeError, NotImplementedError, ValidationError, ZipDataError) as exc:
        raise MemoryArchiveError("MEMORY_ARCHIVE_INVALID") from exc
    if manifest.format != ARCHIVE_FORMAT or manifest.version != ARCHIVE_VERSION:
        raise MemoryArchiveError("MEMORY_ARCHIVE_UNSUPPORTED")
    item_ids = {item.id for item in manifest.knowledge}
    space_ids = {space.id for space in manifest.spaces}
    refs = [ref.id for item in manifest.knowledge for ref in item.source_refs]
    if (
        len(item_ids) != len(manifest.knowledge)
        or len(space_ids) != len(manifest.spaces)
        or len(refs) != len(set(refs))
        or sum(space.kind == "personal" for space in manifest.spaces) > 1
        or any(item.space_id is not None and item.space_id not in space_ids
               for item in manifest.knowledge)
        or any(edge.source_id not in item_ids or edge.target_id not in item_ids
               for edge in manifest.relations)
        or any(version.item_id not in item_ids for version in manifest.versions)
    ):
        raise MemoryArchiveError("MEMORY_ARCHIVE_INVALID_REFERENCES")
    return manifest


def _has_marker(value: Any) -> bool:
    if isinstance(value, str):
        return REDACTED in value
    if isinstance(value, dict):
        return any(_has_marker(key) or _has_marker(entry) for key, entry in value.items())
    if isinstance(value, list):
        return any(_has_marker(entry) for entry in value)
    return False


def _redaction_conflicts(incoming: Any, saved: Any) -> bool:
    return _has_marker(incoming) and incoming != saved


def _item_conflicts(
    item: _Item, saved: KnowledgeItemORM,
    versions: list[_Version], saved_versions: dict[tuple[str, int], KnowledgeVersionORM],
) -> bool:
    try:
        saved_metadata = json.loads(saved.extra_metadata)
    except (TypeError, ValueError):
        saved_metadata = saved.extra_metadata
    if any((
        _redaction_conflicts(item.title, saved.title),
        _redaction_conflicts(item.content, saved.content),
        _redaction_conflicts(item.extra_metadata, saved_metadata),
    )):
        return True
    refs = {ref.id: ref for ref in saved.source_refs}
    for ref in item.source_refs:
        existing = refs.get(str(ref.id))
        if existing and any(_redaction_conflicts(getattr(ref, key), getattr(existing, key))
                            for key in ("uri", "excerpt")):
            return True
    for version in versions:
        existing = saved_versions.get((saved.id, version.version))
        if existing and any(_redaction_conflicts(getattr(version, key), getattr(existing, key))
                            for key in ("title", "content", "change_summary")):
            return True
    return False


def _signature(space_id: str | None, title: str, content: str) -> tuple[str | None, str, str]:
    return space_id, title, hashlib.sha256(content.encode()).hexdigest()


def _space_ids(
    session: Session, spaces: list[_Space], *, allow_redacted: bool,
) -> dict[str | None, str | None]:
    existing = {row.id: row for row in session.scalars(select(KnowledgeSpace))}
    personal = next((row for row in existing.values() if row.kind == "personal"), None)
    ids: dict[str | None, str | None] = {None: None}
    for space in spaces:
        source_id = str(space.id)
        if space.kind == "personal" and personal is not None:
            ids[source_id] = personal.id
            if personal.id != source_id:
                continue
        row = existing.get(source_id)
        if row is None:
            row = KnowledgeSpace(id=source_id, created_at=space.created_at)
            session.add(row)
        elif row.kind != space.kind:
            raise MemoryArchiveError("MEMORY_ARCHIVE_SPACE_KIND_CONFLICT")
        elif not allow_redacted and (
            _redaction_conflicts(space.name, row.name)
            or _redaction_conflicts(space.description, row.description)
        ):
            ids[source_id] = row.id
            continue
        row.kind = space.kind
        row.name = space.name
        row.description = space.description
        row.updated_at = space.updated_at
        ids[source_id] = row.id
    session.flush()
    return ids


def _write_item(row: KnowledgeItemORM, item: _Item, space_id: str | None) -> None:
    row.title = item.title
    row.content = item.content
    row.status = item.status.value
    row.space_id = space_id
    row.extra_metadata = json.dumps(item.extra_metadata, ensure_ascii=False, sort_keys=True)
    row.created_at = item.created_at
    row.updated_at = item.updated_at
    known_refs = {ref.id: ref for ref in row.source_refs}
    refs = []
    for ref in item.source_refs:
        ref_id = str(ref.id)
        saved = known_refs.get(ref_id)
        if saved is None:
            saved = SourceRefORM(id=ref_id)
        saved.source_type = ref.source_type.value
        saved.uri = ref.uri
        saved.conversation_id = ref.conversation_id
        saved.excerpt = ref.excerpt
        saved.created_at = ref.created_at
        refs.append(saved)
    row.source_refs = refs


def _merge_graph(
    session: Session, archive: _Archive, item_ids: dict[str, str],
    skipped_ids: set[str], versions: dict[tuple[str, int], KnowledgeVersionORM],
) -> None:
    relations = {
        (row.source_id, row.target_id, row.relation_type): row
        for row in session.scalars(select(KnowledgeRelationORM))
    }
    relation_ids = {row.id for row in relations.values()}
    for edge in archive.relations:
        source = item_ids[str(edge.source_id)]
        target = item_ids[str(edge.target_id)]
        if source == target:
            continue
        key = (source, target, edge.relation_type.value)
        if key in relations:
            continue
        row = KnowledgeRelationORM(
            id=str(edge.id) if str(edge.id) not in relation_ids else None,
            source_id=source, target_id=target, relation_type=edge.relation_type.value,
            confidence=edge.confidence, origin=edge.origin.value, created_at=edge.created_at,
        )
        session.add(row)
        relations[key] = row
        relation_ids.add(str(edge.id))

    version_ids = {row.id for row in versions.values()}
    for version in archive.versions:
        source = str(version.item_id)
        if source in skipped_ids:
            continue
        key = (item_ids[source], version.version)
        row = versions.get(key)
        if row is None:
            row = KnowledgeVersionORM(
                id=str(version.id) if str(version.id) not in version_ids else None,
                item_id=key[0], version=key[1],
            )
            version_ids.add(str(version.id))
            versions[key] = row
            session.add(row)
        elif source != key[0]:
            continue
        row.title = version.title
        row.content = version.content
        row.change_summary = version.change_summary
        row.created_at = version.created_at


def _read_collaboration_bindings(payload: bytes) -> bytes | None:
    try:
        with ZipFile(BytesIO(payload)) as zip_file:
            if COLLAB_STATE_FILENAME not in zip_file.namelist():
                return None
            with zip_file.open(COLLAB_STATE_FILENAME) as stream:
                raw = stream.read(1024 * 1024 + 1)
                if len(raw) > 1024 * 1024:
                    return None
                return raw
    except (BadZipFile, KeyError, ZipDataError):
        return None


def merge_memory_zip(
    session: Session,
    payload: bytes,
    *,
    allow_redacted_overwrite: bool = False,
    settings: Settings | None = None,
) -> tuple[dict[str, Any], list[UUID]]:
    archive = _read_archive(payload)
    rows = {
        row.id: row
        for row in session.scalars(select(KnowledgeItemORM).order_by(KnowledgeItemORM.id))
    }
    key_to_id = {_signature(row.space_id, row.title, row.content): row.id for row in rows.values()}
    db_versions = {
        (row.item_id, row.version): row for row in session.scalars(select(KnowledgeVersionORM))
    }
    incoming_versions: dict[UUID, list[_Version]] = {}
    for version in archive.versions:
        incoming_versions.setdefault(version.item_id, []).append(version)

    report: dict[str, Any] = {
        "created": 0, "updated": 0, "deduplicated": 0, "skipped": [],
        "overwritten_with_redacted": 0, "archive_unusable": False,
    }
    tags = SQLAlchemyTagRepository(session)
    mapped: dict[str, str] = {}
    skipped_ids: set[str] = set()
    index_ids: list[UUID] = []
    for item in archive.knowledge:
        source = str(item.id)
        saved = rows.get(source)
        conflict = saved is not None and _item_conflicts(
            item, saved, incoming_versions.get(item.id, []), db_versions,
        )
        if saved is not None and item.tags is not None and _has_marker(item.tags):
            conflict = conflict or set(item.tags) != set(tags.list_item_tags(item.id))
        if conflict and not allow_redacted_overwrite:
            report["skipped"].append({
                "item_id": source, "title": item.title, "reason": "redacted_conflict",
            })
            skipped_ids.add(source)
            mapped[source] = source
        elif conflict:
            report["overwritten_with_redacted"] += 1

    if archive.knowledge and len(skipped_ids) == len(archive.knowledge):
        report["archive_unusable"] = True
        report["hint"] = "全部知识条目因脱敏覆盖冲突被跳过，原库未修改。"
        return report, index_ids

    spaces = _space_ids(session, archive.spaces, allow_redacted=allow_redacted_overwrite)
    for item in archive.knowledge:
        source = str(item.id)
        if source in skipped_ids:
            continue
        space_id = spaces[str(item.space_id) if item.space_id is not None else None]
        key = _signature(space_id, item.title, item.content)
        row = rows.get(source)
        if row is None and key in key_to_id:
            mapped[source] = key_to_id[key]
            report["deduplicated"] += 1
            continue
        if row is None:
            row = KnowledgeItemORM(id=source)
            session.add(row)
            report["created"] += 1
        else:
            previous = _signature(row.space_id, row.title, row.content)
            if key_to_id.get(previous) == source:
                del key_to_id[previous]
            report["updated"] += 1
        _write_item(row, item, space_id)
        mapped[source] = source
        key_to_id[key] = source
        index_ids.append(item.id)
    session.flush()
    for item in archive.knowledge:
        if (
            item.tags is not None
            and str(item.id) not in skipped_ids
            and mapped[str(item.id)] == str(item.id)
            and set(item.tags) != set(tags.list_item_tags(item.id))
        ):
            tags.set_item_tags(item.id, item.tags)
    _merge_graph(session, archive, mapped, skipped_ids, db_versions)
    if settings is not None:
        raw_bindings = _read_collaboration_bindings(payload)
        if raw_bindings is not None:
            report["collaboration_restored"] = restore_collaboration_bindings(
                session, settings, raw_bindings
            )
    return report, index_ids
