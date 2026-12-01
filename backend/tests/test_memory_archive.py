"""Real SQLite and local MCP tests for memory interchange."""

from __future__ import annotations

import json
from pathlib import Path
from uuid import UUID, uuid4
from zipfile import ZipFile

from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select

from app.db.session import session_scope
from app.mcp_server import ExplainLabMCPServer
from app.models import KnowledgeItemORM, KnowledgeRelationORM, KnowledgeSpace, KnowledgeVersionORM
from app.services.repositories_v2 import SQLAlchemyTagRepository


def test_mcp_exports_memory_zip_with_copy_only_redaction(
    client: TestClient, tmp_path: Path,
) -> None:
    space = client.post(
        "/api/spaces", json={"name": "归档验证", "description": "项目空间"}
    ).raise_for_status().json()
    secrets = {
        "Key": "example-apikey-one",
        "Token": "ghp_example_test_only_token123456",
        "密码": "example-password-two",
        "连接串": "postgresql://example:fixture-pass@localhost/example",
    }
    original = (
        f"api_key={secrets['Key']}\n"
        f"{secrets['Token']}\n"
        f"password={secrets['密码']}\n"
        f"{secrets['连接串']}\n"
        "保留的正文。"
    )
    first = client.post(
        "/api/knowledge",
        json={"title": "第一条", "content": original, "space_id": space["id"]},
    ).raise_for_status().json()
    second = client.post(
        "/api/knowledge",
        json={"title": "第二条", "content": "可检索", "space_id": space["id"]},
    ).raise_for_status().json()
    metadata = {"tags": ["归档样本"], "nested": {"token": "nested-example-value"}}
    with session_scope() as session:
        row = session.get(KnowledgeItemORM, first["id"])
        assert row is not None
        row.extra_metadata = json.dumps(metadata, ensure_ascii=False)
        session.add(KnowledgeRelationORM(
            source_id=first["id"], target_id=second["id"], relation_type="related",
        ))
        session.add(KnowledgeVersionORM(
            item_id=first["id"], version=1, title="第一条", content=original,
        ))

    target = tmp_path / "export.zip"
    server = ExplainLabMCPServer(client=client)
    request = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "explainlab_export_knowledge",
            "arguments": {"output_path": str(target)},
        },
    }
    out = server.handle_message(request)
    assert out is not None and out["result"]["isError"] is False
    assert json.loads(out["result"]["content"][0]["text"]) == {
        "output_path": str(target), "size_bytes": target.stat().st_size,
    }
    with ZipFile(target) as bundle:
        archive = json.loads(bundle.read("memory.json"))
        report = bundle.read("redaction-report.txt").decode()
    assert archive["format"] == "explainlab-memory" and archive["version"] == 1
    assert len(archive["spaces"]) == 2
    assert len(archive["knowledge"]) == 2
    assert len(archive["relations"]) == 1
    assert len(archive["versions"]) == 1
    exported = next(item for item in archive["knowledge"] if item["id"] == first["id"])
    assert exported["extra_metadata"] == {
        "tags": ["归档样本"], "nested": {"token": "[已脱敏]"},
    }
    assert "保留的正文。" in exported["content"]
    assert set(archive["redacted_fields"][f"knowledge:{first['id']}"]) == {
        "content",
        "extra_metadata",
        f"versions.{archive['versions'][0]['id']}.content",
    }
    serialized = json.dumps(archive)
    for category, secret in secrets.items():
        assert secret not in serialized and secret not in report
        count = 3 if category == "Token" else 2
        assert f"knowledge:{first['id']}\t{category}\t{count}" in report
    original_zip = target.read_bytes()
    repeat = server.handle_message(request)
    assert repeat is not None and repeat["result"]["isError"] is True
    assert target.read_bytes() == original_zip
    with session_scope() as session:
        row = session.get(KnowledgeItemORM, first["id"])
        assert row is not None and row.content == original
        assert json.loads(row.extra_metadata) == metadata
        version = session.get(KnowledgeVersionORM, archive["versions"][0]["id"])
        assert version is not None and version.content == original


def _mcp(server: ExplainLabMCPServer, name: str, **arguments: object) -> dict:
    response = server.handle_message({
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": {"name": name, "arguments": arguments},
    })
    assert response is not None and response["result"]["isError"] is False
    return json.loads(response["result"]["content"][0]["text"])


def test_roundtrip_new_library_and_repeated_import_preserve_counts(
    client: TestClient, tmp_path: Path,
) -> None:
    space = client.post("/api/spaces", json={"name": "迁移空间"}).raise_for_status().json()
    ids = []
    for n in range(2):
        row = client.post("/api/knowledge", json={
            "title": f"条目 {n}", "content": "迁移正文关键字", "space_id": space["id"],
        }).raise_for_status().json()
        ids.append(row["id"])
    with session_scope() as session:
        session.add(KnowledgeRelationORM(
            source_id=ids[0], target_id=ids[1], relation_type="related",
        ))
        session.add(KnowledgeVersionORM(
            item_id=ids[0], version=1, title="旧标题", content="历史正文",
        ))

        SQLAlchemyTagRepository(session).set_item_tags(UUID(ids[0]), ["偏好"])

    def counts() -> tuple[int, int, int]:
        with session_scope() as session:
            models = (KnowledgeItemORM, KnowledgeRelationORM, KnowledgeVersionORM)
            return tuple(session.scalar(select(func.count()).select_from(model)) for model in models)

    server = ExplainLabMCPServer(client=client)
    path = tmp_path / "portable.zip"
    _mcp(server, "explainlab_export_knowledge", output_path=str(path))
    before = counts()
    with session_scope() as session:
        assert Path(session.get_bind().url.database).parent == tmp_path
        session.execute(delete(KnowledgeItemORM))
        session.execute(delete(KnowledgeSpace).where(KnowledgeSpace.kind == "project"))
    empty = counts()
    assert before == (2, 1, 1) and empty == (0, 0, 0)
    first = _mcp(server, "explainlab_import_knowledge", input_path=str(path))
    after_first = counts()
    assert first["created"] == 2 and first["skipped"] == []
    repeat1 = _mcp(server, "explainlab_import_knowledge", input_path=str(path))
    after_repeat1 = counts()
    repeat2 = _mcp(server, "explainlab_import_knowledge", input_path=str(path))
    after_repeat2 = counts()
    assert repeat1["created"] == repeat2["created"] == 0
    assert before == after_first == after_repeat1 == after_repeat2
    with session_scope() as session:
        assert SQLAlchemyTagRepository(session).list_item_tags(UUID(ids[0])) == ["偏好"]
    print(f"条目/关系/版本 {before} → 清空 {empty} → 导入 {after_first} "
          f"→ 重复一 {after_repeat1} → 重复二 {after_repeat2}")
    hits = client.get(
        "/api/search", params={"query": "迁移正文关键字", "include_drafts": True},
    ).raise_for_status().json()
    assert {hit["item_id"] for hit in hits["results"]} == set(ids)


def test_same_id_redaction_skips_only_conflicts_unless_explicitly_overwritten(
    client: TestClient, tmp_path: Path,
) -> None:
    def add(title: str, content: str) -> str:
        return client.post(
            "/api/knowledge", json={"title": title, "content": content},
        ).raise_for_status().json()["id"]

    original = "配置示例 api_key=fixture-key-for-testing"
    sensitive = add("含密钥条目", original)
    with session_scope() as session:
        SQLAlchemyTagRepository(session).set_item_tags(
            UUID(sensitive), ["a", "ghp_fixture_secret_for_tag_ordering123"],
        )
    server = ExplainLabMCPServer(client=client)
    single = tmp_path / "single.zip"
    _mcp(server, "explainlab_export_knowledge", output_path=str(single))
    skip = {"item_id": sensitive, "title": "含密钥条目", "reason": "redacted_conflict"}
    conflict = _mcp(server, "explainlab_import_knowledge", input_path=str(single))
    assert conflict["skipped"] == [skip]
    assert conflict["archive_unusable"] is True and conflict["overwritten_with_redacted"] == 0
    assert client.get(f"/api/knowledge/{sensitive}").json()["content"] == original

    other = add("普通条目", "导出时的正文")
    mixed = tmp_path / "mixed.zip"
    _mcp(server, "explainlab_export_knowledge", output_path=str(mixed))
    client.patch(
        f"/api/knowledge/{other}", json={"content": "导出以后修改"},
    ).raise_for_status()
    continued = _mcp(server, "explainlab_import_knowledge", input_path=str(mixed))
    assert continued["skipped"] == [skip] and continued["archive_unusable"] is False
    assert continued["updated"] == 1 and continued["overwritten_with_redacted"] == 0
    assert client.get(f"/api/knowledge/{other}").json()["content"] == "导出时的正文"
    assert client.get(f"/api/knowledge/{sensitive}").json()["content"] == original

    allowed = _mcp(
        server, "explainlab_import_knowledge",
        input_path=str(mixed), allow_redacted_overwrite=True,
    )
    assert allowed["overwritten_with_redacted"] == 1 and allowed["skipped"] == []
    assert client.get(f"/api/knowledge/{sensitive}").json()["content"] == "配置示例 api_key=[已脱敏]"
    repeat = _mcp(server, "explainlab_import_knowledge", input_path=str(mixed))
    assert repeat["skipped"] == [] and repeat["overwritten_with_redacted"] == 0
    with session_scope() as session:
        assert SQLAlchemyTagRepository(session).list_item_tags(UUID(sensitive)) == ["[已脱敏]", "a"]


def test_archive_deduplicates_different_ids_with_same_space_title_content(
    client: TestClient, tmp_path: Path,
) -> None:
    item = client.post(
        "/api/knowledge", json={"title": "重复标题", "content": "完全一致的正文"},
    ).raise_for_status().json()
    server = ExplainLabMCPServer(client=client)
    path = tmp_path / "memory.zip"
    _mcp(server, "explainlab_export_knowledge", output_path=str(path))
    with ZipFile(path) as original:
        bundle = json.loads(original.read("memory.json"))
        metadata = original.read("redaction-report.txt")
    original_id = bundle["knowledge"][0]["id"]
    assert original_id == item["id"]
    bundle["knowledge"][0]["id"] = str(uuid4())
    with ZipFile(path, "w") as edited:
        edited.writestr("memory.json", json.dumps(bundle))
        edited.writestr("redaction-report.txt", metadata)
    result = _mcp(server, "explainlab_import_knowledge", input_path=str(path))
    assert result["deduplicated"] == 1 and result["created"] == 0
    assert [row["id"] for row in client.get("/api/knowledge").json()] == [original_id]
