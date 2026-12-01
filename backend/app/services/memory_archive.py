"""Versioned read-only export of the memory graph."""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from datetime import datetime
from io import BytesIO
from typing import Any
from zipfile import ZIP_DEFLATED, ZipFile

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    ItemTagORM,
    KnowledgeItemORM,
    KnowledgeRelationORM,
    KnowledgeSpace,
    KnowledgeVersionORM,
    TagORM,
)
from knowledge_core.domain.entities import utcnow

ARCHIVE_FORMAT = "explainlab-memory"
ARCHIVE_VERSION = 1
REDACTED = "[已脱敏]"
MAX_ARCHIVE_BYTES = 16 * 1024**2
MAX_MANIFEST_BYTES = 64 * 1024**2

_LABELS = {
    "Key": r"api[ _-]?key|secret[ _-]?key|client[ _-]?secret|秘密密钥|密钥",
    "Token": r"(?:(?:access|refresh|auth)[ _-]?)?token|访问令牌|令牌",
    "密码": r"password|passwd|pwd|密码",
    "连接串": r"database[ _-]?url|connection[ _-]?string|连接串",
}
_CONNECTION_URL = (
    r"\b(?:jdbc:[a-z0-9+]+:|(?:postgres(?:ql)?(?:\+[\w]+)?|mysql(?:\+[\w]+)?|"
    r"mongodb(?:\+srv)?|mssql(?:\+[\w]+)?|redis(?:s)?|amqps?)://|"
    r"https?://[^/\s:@]+:[^/\s@]+@)[^\s<>\"'\x60]+"
)
_VALUE = r"""(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s'",;<>|\[\]\x60]+)"""
_TEXT_RULES = [
    (kind, re.compile(rf"(?i)(?<!\w)((?:{label})[\"']?\s*[:=]\s*){_VALUE}"), rf"\1{REDACTED}")
    for kind, label in _LABELS.items()
] + [
    ("连接串", re.compile(_CONNECTION_URL, re.IGNORECASE), REDACTED),
    ("Key", re.compile(r"\b(?:sk-|AIza)[A-Za-z0-9_-]{16,}\b"), REDACTED),
    (
        "Token",
        re.compile(r"\b(?:gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{16,}\b"),
        REDACTED,
    ),
    (
        "Token",
        re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]{12,}"),
        f"Bearer {REDACTED}",
    ),
    (
        "Token",
        re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{8,}\b"),
        REDACTED,
    ),
]
_METADATA_LABELS = {
    kind: re.compile(label, re.IGNORECASE) for kind, label in _LABELS.items()
}


class _ExportRedaction:
    def __init__(self) -> None:
        self.counts: dict[str, Counter[str]] = defaultdict(Counter)
        self.fields: dict[str, list[str]] = defaultdict(list)

    def _copy(self, value: Any, counts: Counter[str]) -> Any:
        if isinstance(value, str):
            for kind, pattern, replacement in _TEXT_RULES:
                value, matches = pattern.subn(replacement, value)
                if matches:
                    counts[kind] += matches
        elif isinstance(value, dict):
            result = {}
            for key, entry in value.items():
                kind = next(
                    (
                        category for category, label in _METADATA_LABELS.items()
                        if label.fullmatch(key)
                    ),
                    None,
                )
                if kind and entry not in (None, ""):
                    counts[kind] += 1
                    result[key] = REDACTED
                else:
                    result[self._copy(key, counts)] = self._copy(entry, counts)
            return result
        elif isinstance(value, list):
            return [self._copy(entry, counts) for entry in value]
        return value

    def field(self, owner: str, field: str, value: Any) -> Any:
        counts: Counter[str] = Counter()
        result = self._copy(value, counts)
        if counts:
            self.counts[owner].update(counts)
            self.fields[owner].append(field)
        return result

    def report(self) -> str:
        lines = ["条目或空间 ID\t敏感类别\t脱敏次数"]
        for owner, counts in sorted(self.counts.items()):
            lines.extend(f"{owner}\t{kind}\t{count}" for kind, count in sorted(counts.items()))
        if not self.counts:
            lines.append("未发现符合脱敏规则的内容。")
        return "\n".join(lines) + "\n"


def redact_memory_text(text: str) -> str:
    return _ExportRedaction().field("context", "text", text)


def _record(
    row: Any,
    fields: tuple[str, ...],
    *,
    redact: _ExportRedaction,
    owner: str,
    text_fields: tuple[str, ...] = (),
) -> dict[str, Any]:
    record = {}
    for field in fields:
        value = getattr(row, field)
        if isinstance(value, datetime):
            value = value.isoformat()
        if field in text_fields:
            value = redact.field(owner, field, value)
        record[field] = value
    return record


def _export_item(
    row: KnowledgeItemORM, redact: _ExportRedaction, tags: list[str],
) -> dict[str, Any]:
    owner = f"knowledge:{row.id}"
    record = _record(
        row, ("id", "space_id", "title", "content", "status", "created_at", "updated_at"),
        redact=redact, owner=owner, text_fields=("title", "content"),
    )
    try:
        metadata = json.loads(row.extra_metadata)
    except (TypeError, ValueError):
        metadata = row.extra_metadata
    record["extra_metadata"] = redact.field(owner, "extra_metadata", metadata)
    record["tags"] = redact.field(owner, "tags", tags)
    record["source_refs"] = []
    for ref in sorted(row.source_refs, key=lambda source: source.id):
        data = _record(
            ref, ("id", "source_type", "conversation_id", "created_at"),
            redact=redact, owner=owner,
        )
        for field in ("uri", "excerpt"):
            data[field] = redact.field(owner, f"source_refs.{ref.id}.{field}", getattr(ref, field))
        record["source_refs"].append(data)
    return record


def export_memory_zip(
    session: Session,
    *,
    collaboration_bindings: bytes | None = None,
) -> bytes:
    """Serialize selected memory rows with explicit text redaction and no database writes."""
    redact = _ExportRedaction()
    spaces = [
        _record(
            row, ("id", "name", "kind", "description", "created_at", "updated_at"),
            redact=redact, owner=f"space:{row.id}", text_fields=("name", "description"),
        )
        for row in session.scalars(select(KnowledgeSpace).order_by(KnowledgeSpace.id))
    ]
    tags: dict[str, list[str]] = defaultdict(list)
    for item_id, name in session.execute(
        select(ItemTagORM.item_id, TagORM.name)
        .join(TagORM, TagORM.id == ItemTagORM.tag_id)
        .order_by(TagORM.name)
    ):
        tags[item_id].append(name)
    items = [
        _export_item(row, redact, tags[row.id])
        for row in session.scalars(select(KnowledgeItemORM).order_by(KnowledgeItemORM.id))
    ]
    relations = [
        _record(
            row, ("id", "source_id", "target_id", "relation_type", "confidence",
                  "origin", "created_at"),
            redact=redact, owner=f"relation:{row.id}",
        )
        for row in session.scalars(select(KnowledgeRelationORM).order_by(KnowledgeRelationORM.id))
    ]
    versions = []
    for row in session.scalars(select(KnowledgeVersionORM).order_by(KnowledgeVersionORM.id)):
        owner = f"knowledge:{row.item_id}"
        data = _record(row, ("id", "item_id", "version", "created_at"), redact=redact, owner=owner)
        for field in ("title", "content", "change_summary"):
            data[field] = redact.field(owner, f"versions.{row.id}.{field}", getattr(row, field))
        versions.append(data)

    archive = {
        "format": ARCHIVE_FORMAT,
        "version": ARCHIVE_VERSION,
        "exported_at": utcnow().isoformat(),
        "spaces": spaces,
        "knowledge": items,
        "relations": relations,
        "versions": versions,
        "redacted_fields": dict(redact.fields),
    }
    manifest = json.dumps(archive, ensure_ascii=False).encode()
    report = redact.report().encode()
    extra_size = len(collaboration_bindings) if collaboration_bindings else 0
    if len(manifest) + len(report) + extra_size > MAX_MANIFEST_BYTES:
        raise ValueError("MEMORY_ARCHIVE_TOO_LARGE")
    result = BytesIO()
    with ZipFile(result, "w", compression=ZIP_DEFLATED) as zip_file:
        zip_file.writestr("memory.json", manifest)
        zip_file.writestr("redaction-report.txt", report)
        if collaboration_bindings:
            zip_file.writestr("collaboration_bindings.json", collaboration_bindings)
    if result.tell() > MAX_ARCHIVE_BYTES:
        raise ValueError("MEMORY_ARCHIVE_TOO_LARGE")
    return result.getvalue()
