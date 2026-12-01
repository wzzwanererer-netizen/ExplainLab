"""Real SQLite and local MCP tests for memory interchange."""

from __future__ import annotations

import json
from pathlib import Path
from zipfile import ZipFile

from fastapi.testclient import TestClient

from app.db.session import session_scope
from app.mcp_server import ExplainLabMCPServer
from app.models import KnowledgeItemORM, KnowledgeRelationORM, KnowledgeVersionORM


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
