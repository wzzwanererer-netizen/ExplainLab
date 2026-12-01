"""M3 检索路由：跨会话 / 跨空间混合检索 + 索引重建（backfill）。

GET /api/search：全文 + 向量混合（RRF），mode=hybrid|fts|vector。
向量来源未配置时如实降级为仅全文（embed_capability=not_configured）；
配置但端点不可用时降级并上报 unsupported，绝不以假数据冒充向量能力。
POST /api/search/reindex：为存量条目重建全文 + 向量索引（管理入口）。
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.api.schemas import (
    ReindexResponse,
    RelaxedSearchHitOut,
    SearchCandidatesResponse,
    SearchGuardrailsOut,
    SearchHitOut,
    SearchMode,
    SearchResponse,
)
from app.core.config import Settings, get_settings
from app.db.session import get_session
from app.dependencies import get_embedder
from app.services.collaboration_preset import is_item_visible, resolve_agent_active_session
from app.services.retrieval import (
    RetrievalIndexer,
    build_retrieval_service,
    probe_embed_capability,
)
from app.services.spaces import get_personal_space, get_space, list_spaces
from knowledge_core.model_adapter import ModelAdapterError
from knowledge_core.ports import Embedder

router = APIRouter(tags=["search"])
HTTP_MIN_VECTOR_SCORE = 0.40


@router.get(
    "/search/candidates", response_model=SearchCandidatesResponse, include_in_schema=False
)
async def search_candidates(
    session: Annotated[Session, Depends(get_session)],
    embedder: Annotated[Embedder | None, Depends(get_embedder)],
    query: Annotated[str, Query(min_length=1)],
    space_id: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    mode: SearchMode = "hybrid",
) -> SearchCandidatesResponse:
    if space_id is not None and get_space(session, space_id) is None:
        raise HTTPException(status_code=404, detail=f"知识空间不存在: {space_id}")
    personal = get_personal_space(session)
    service = build_retrieval_service(
        session, embedder, personal_space_id=personal.id if personal else None
    )
    capability = "not_configured" if embedder is None else "configured"
    effective_mode = mode
    if embedder is None and mode in ("hybrid", "vector"):
        # 向量通道如实关闭：未配置 embed 时仅全文检索
        effective_mode = "fts"
    try:
        results = await service.search(
            query, space_id=space_id, limit=limit, mode=effective_mode
        )
    except ModelAdapterError:
        # embed 端点不可用（如 DeepSeek 无 /embeddings）：如实降级为仅全文
        capability = "unsupported"
        effective_mode = "fts"
        results = await service.search(query, space_id=space_id, limit=limit, mode="fts")
    else:
        if embedder is not None and effective_mode in ("hybrid", "vector"):
            capability = "supported"
    return SearchCandidatesResponse(
        query=query,
        mode=effective_mode,
        count=len(results),
        embed_capability=capability,
        results=[SearchHitOut.model_validate(r) for r in results],
    )


@router.get("/search", response_model=SearchResponse, response_model_exclude_unset=True)
async def search(
    session: Annotated[Session, Depends(get_session)],
    embedder: Annotated[Embedder | None, Depends(get_embedder)],
    settings: Annotated[Settings, Depends(get_settings)],
    query: Annotated[str, Query(min_length=1)],
    space_id: str | None = None,
    agent_name: str | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    mode: SearchMode = "hybrid",
    include_drafts: bool = False,
) -> SearchResponse:
    candidate_limit = min(max(limit * 3, 24), 100)
    candidates = await search_candidates(session, embedder, query, space_id, candidate_limit, mode)
    spaces_list = list_spaces(session)
    spaces_by_id = {space.id: space for space in spaces_list}
    space_names = {space.id: space.name for space in spaces_list}
    active_session = resolve_agent_active_session(session, settings, agent_name)
    muted_ids = {
        sid for sid, name in space_names.items() if name.strip().startswith("文件夹 ·")
    } if space_id is None else set()
    filtered_out = {"draft_or_archived": 0, "muted_space": 0, "low_vector_score": 0}
    session_isolated = 0
    results: list[SearchHitOut] = []
    preview: list[RelaxedSearchHitOut] = []
    for hit in candidates.results:
        if hit.status != "active" and not (include_drafts and hit.status == "draft"):
            filtered_out["draft_or_archived"] += 1
            continue
        item_space = spaces_by_id.get(hit.space_id) if hit.space_id is not None else None
        if not is_item_visible(item_space, active_session):
            session_isolated += 1
            continue
        if hit.space_id in muted_ids:
            filtered_out["muted_space"] += 1
            continue
        vector_score = hit.channels.get("vector")
        if "fts" not in hit.channels and vector_score is not None and vector_score < HTTP_MIN_VECTOR_SCORE:
            filtered_out["low_vector_score"] += 1
            name = "个人总知识库" if hit.space_id is None else space_names.get(hit.space_id, "未知空间")
            preview.append(RelaxedSearchHitOut(
                item_id=hit.item_id, title=hit.title, vector_score=vector_score, space_name=name
            ))
            continue
        results.append(hit)
        if len(results) == limit:
            break
    if session_isolated > 0:
        filtered_out["session_isolated"] = session_isolated
    response = SearchResponse(
        query=candidates.query,
        mode=candidates.mode,
        embed_capability=candidates.embed_capability,
        count=len(results),
        results=results,
        guardrails=SearchGuardrailsOut(
            include_drafts=include_drafts,
            include_muted_spaces=False,
            min_vector_score=HTTP_MIN_VECTOR_SCORE,
            draft_fallback_used=False,
            filtered_out=filtered_out,
        ),
    )
    if not results and preview:
        response.relaxed_preview = sorted(preview, key=lambda hit: hit.vector_score, reverse=True)[:3]
        response.hint = "以下候选相关度低于阈值，未计入结果"
    return response


@router.post("/search/reindex", response_model=ReindexResponse)
async def reindex(
    session: Annotated[Session, Depends(get_session)],
    embedder: Annotated[Embedder | None, Depends(get_embedder)],
) -> ReindexResponse:
    capability = await probe_embed_capability(embedder)
    model = getattr(embedder, "default_model", "none") if embedder else "none"
    indexer = RetrievalIndexer(session, embedder, model=model)
    count = await indexer.reindex_all()
    session.commit()
    return ReindexResponse(indexed=count, embed_capability=capability)