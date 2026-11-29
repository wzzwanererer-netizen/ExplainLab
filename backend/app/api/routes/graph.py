"""M4 知识地图路由：节点 + 边只读视图。

GET /api/graph：装配 Knowledge Core 图服务（空间过滤 + 归档开关）。
图是现有 knowledge_item + knowledge_relation 的视图，无新增表 / 迁移。
"""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Annotated
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import GraphEdgeOut, GraphNodeOut, GraphOut
from app.db.session import get_session
from app.models import KnowledgeItemORM, KnowledgeSpace
from app.services.graph import build_graph_service
from app.services.spaces import get_space

router = APIRouter(tags=["graph"])

_WIKILINK_RE = re.compile(r"\[\[([^\]|]+?)(?:\|[^\]]+)?\]\]")
_TAG_RE = re.compile(r"(?:^|[\s(（\[【])#([\w\u4e00-\u9fff\-_/]{2,24})")
_EN_TOKEN_RE = re.compile(r"[A-Za-z][A-Za-z0-9_]{2,24}")
_ZH_TOKEN_RE = re.compile(r"[\u4e00-\u9fff]{2,6}")

_STOP_TAGS = {"文件夹收编", "桌面", "下载", "导入", "文档", "笔记", "草稿"}
_STOP_TOKENS = {
    "the", "and", "for", "with", "from", "this", "that", "into", "using",
    "项目", "方案", "设计", "规划", "总结", "说明", "文档", "问题", "测试",
    "功能", "系统", "实现", "配置", "分析", "记录", "方法", "机制", "使用",
    "优化", "修复", "更新", "改造", "架构", "指南", "演示", "流程", "管理",
}


def _extract_title_tokens(title: str) -> set[str]:
    tokens: set[str] = set()
    for m in _EN_TOKEN_RE.findall(title):
        low = m.lower()
        if low not in _STOP_TOKENS and not low.isdigit():
            tokens.add(low)
    for m in _ZH_TOKEN_RE.findall(title):
        if m not in _STOP_TOKENS:
            tokens.add(m)
            # 对 4~6 字中文复合词额外取首尾 2 字核心词干（如「网络安全项目」→「网络安全」）
            if len(m) >= 4:
                head2 = m[:2]
                if head2 not in _STOP_TOKENS:
                    tokens.add(head2)
    return tokens


def _infer_implicit_edges(
    session: Session,
    nodes: list[GraphNodeOut],
    existing_edges: list[GraphEdgeOut],
) -> list[GraphEdgeOut]:
    """零 Token 自动发现隐式关联边（[[双链]] + 共享 #标签 + 标题强主题词），让星图不再孤立零连线。"""
    if len(nodes) < 2:
        return []

    node_ids = [str(n.id) for n in nodes]
    rows = session.execute(
        select(KnowledgeItemORM.id, KnowledgeItemORM.title, KnowledgeItemORM.content).where(
            KnowledgeItemORM.id.in_(node_ids)
        )
    ).all()
    by_id = {str(r[0]): (str(r[1] or ""), str(r[2] or "")) for r in rows}
    title_to_id = {t.strip().lower(): nid for nid, (t, _) in by_id.items() if t.strip()}

    seen_pairs: set[tuple[str, str]] = set()
    for e in existing_edges:
        a, b = sorted((str(e.source_id), str(e.target_id)))
        seen_pairs.add((a, b))

    inferred: list[GraphEdgeOut] = []
    auto_degree: dict[str, int] = defaultdict(int)

    def _try_add(src: str, dst: str, confidence: float, key_tag: str) -> None:
        if src == dst:
            return
        a, b = sorted((src, dst))
        if (a, b) in seen_pairs:
            return
        if auto_degree[src] >= 4 or auto_degree[dst] >= 4:
            return
        seen_pairs.add((a, b))
        auto_degree[src] += 1
        auto_degree[dst] += 1
        inferred.append(
            GraphEdgeOut(
                id=uuid5(NAMESPACE_URL, f"auto:{key_tag}:{a}:{b}"),
                source_id=UUID(a),
                target_id=UUID(b),
                relation_type="related",
                confidence=confidence,
                origin="manual",
            )
        )

    # 1. 显式 [[双链]]
    for nid, (_, content) in by_id.items():
        for raw_link in _WIKILINK_RE.findall(content):
            target = title_to_id.get(raw_link.strip().lower())
            if target:
                _try_add(nid, target, 0.95, "wiki")

    # 2. 共享非泛化 #标签
    tag_buckets: dict[str, list[str]] = defaultdict(list)
    for nid, (_, content) in by_id.items():
        for tag in set(_TAG_RE.findall(content)):
            clean_tag = tag.strip().lower()
            if clean_tag and clean_tag not in _STOP_TAGS:
                tag_buckets[clean_tag].append(nid)
    for tag, members in tag_buckets.items():
        if 2 <= len(members) <= 10:
            for i in range(len(members)):
                for j in range(i + 1, len(members)):
                    _try_add(members[i], members[j], 0.85, f"tag-{tag[:6]}")

    # 3. 标题核心项目/主题词共现（每个词仅在 2..10 个节点间连线，避免超级节点糊成毛线团）
    token_buckets: dict[str, list[str]] = defaultdict(list)
    for nid, (title, _) in by_id.items():
        for tok in _extract_title_tokens(title):
            token_buckets[tok].append(nid)

    pair_scores: dict[tuple[str, str], int] = defaultdict(int)
    for members in token_buckets.values():
        if 2 <= len(members) <= 18:
            for i in range(len(members)):
                for j in range(i + 1, len(members)):
                    a, b = sorted((members[i], members[j]))
                    pair_scores[(a, b)] += 1

    for (a, b), score in sorted(pair_scores.items(), key=lambda kv: kv[1], reverse=True):
        conf = min(0.88, 0.68 + 0.08 * score)
        _try_add(a, b, round(conf, 2), "topic")

    return inferred


@router.get("/graph", response_model=GraphOut)
def get_graph(
    session: Annotated[Session, Depends(get_session)],
    space_id: str | None = None,
    include_archived: bool = False,
) -> GraphOut:
    include_unassigned = False
    if space_id is not None:
        space = get_space(session, space_id)
        if space is None:
            raise HTTPException(status_code=404, detail=f"知识空间不存在: {space_id}")
        include_unassigned = space.kind == "personal"
    graph = build_graph_service(session).build_graph(
        space_id=space_id,
        include_unassigned=include_unassigned,
        include_archived=include_archived,
    )
    node_outs = [GraphNodeOut.model_validate(n) for n in graph.nodes]
    edge_outs = [GraphEdgeOut.model_validate(e) for e in graph.edges]
    edge_outs.extend(_infer_implicit_edges(session, node_outs, edge_outs))
    return GraphOut(nodes=node_outs, edges=edge_outs)


class GalaxySubclusterOut(BaseModel):
    id: str
    name: str
    node_count: int
    node_ids: list[str]


class GalaxySupernodeOut(BaseModel):
    id: str
    name: str
    kind: str
    primary_space_id: str | None = None
    node_count: int
    subcluster_count: int
    internal_edge_count: int
    cross_edge_count: int
    top_titles: list[str] = Field(default_factory=list)
    subclusters: list[GalaxySubclusterOut] = Field(default_factory=list)
    node_ids: list[str] = Field(default_factory=list)


class AggregatedEdgeSampleOut(BaseModel):
    source_id: str
    target_id: str
    source_title: str
    target_title: str
    relation_type: str


class AggregatedUniverseEdgeOut(BaseModel):
    id: str
    source_id: str
    target_id: str
    weight: int
    dominant_type: str
    type_breakdown: dict[str, int] = Field(default_factory=dict)
    sample_edges: list[AggregatedEdgeSampleOut] = Field(default_factory=list)


class TimelineBucketOut(BaseModel):
    date: str
    count: int
    cumulative: int


class GraphUniverseOut(BaseModel):
    mode: str
    total_nodes: int
    total_edges: int
    galaxies: list[GalaxySupernodeOut] = Field(default_factory=list)
    edges: list[AggregatedUniverseEdgeOut] = Field(default_factory=list)
    node_dates: dict[str, str] = Field(default_factory=dict)
    timeline: list[TimelineBucketOut] = Field(default_factory=list)


def _build_subclusters(
    galaxy_id: str,
    member_ids: list[str],
    titles_by_id: dict[str, str],
    tags_by_id: dict[str, set[str]],
) -> list[GalaxySubclusterOut]:
    """零 Token 自动划分星系内部 L1 子星团（优先 #标签，其次标题强主题词，未归类保留为独立桶）。"""
    if len(member_ids) <= 8:
        return []

    token_members: dict[str, list[str]] = defaultdict(list)
    for nid in member_ids:
        keys = set(tags_by_id.get(nid, set())) | _extract_title_tokens(titles_by_id.get(nid, ""))
        for k in keys:
            if k and k not in _STOP_TAGS and k not in _STOP_TOKENS:
                token_members[k].append(nid)

    # 选出覆盖度适中（3..60% 节点）的最多 7 个清晰主题子团
    max_bucket = max(4, int(len(member_ids) * 0.65))
    candidates = [
        (tok, ids)
        for tok, ids in token_members.items()
        if 3 <= len(ids) <= max_bucket
    ]
    candidates.sort(key=lambda kv: len(kv[1]), reverse=True)

    assigned: set[str] = set()
    subs: list[GalaxySubclusterOut] = []
    for tok, ids in candidates:
        fresh = [nid for nid in ids if nid not in assigned]
        if len(fresh) < 3:
            continue
        assigned.update(fresh)
        subs.append(
            GalaxySubclusterOut(
                id=f"{galaxy_id}::sub::{tok}",
                name=tok,
                node_count=len(fresh),
                node_ids=fresh,
            )
        )
        if len(subs) >= 7:
            break

    leftover = [nid for nid in member_ids if nid not in assigned]
    if subs and leftover:
        subs.append(
            GalaxySubclusterOut(
                id=f"{galaxy_id}::sub::other",
                name="其他与未归类",
                node_count=len(leftover),
                node_ids=leftover,
            )
        )
    return subs


def _detect_communities(
    node_ids: list[str],
    edges: list[GraphEdgeOut],
    max_iters: int = 8,
) -> dict[str, list[str]]:
    """确定性轻量 Label Propagation 社区发现（纯图算法、0 LLM、O(E) 线性复杂度）。"""
    adj: dict[str, list[tuple[str, float]]] = defaultdict(list)
    for e in edges:
        s, t = str(e.source_id), str(e.target_id)
        if s == t:
            continue
        w = float(e.confidence or 0.7)
        adj[s].append((t, w))
        adj[t].append((s, w))

    labels = {nid: nid for nid in node_ids}
    ordered = sorted(node_ids)
    for _ in range(max_iters):
        changed = 0
        for nid in ordered:
            nbrs = adj.get(nid)
            if not nbrs:
                continue
            scores: dict[str, float] = defaultdict(float)
            for nb, w in nbrs:
                scores[labels[nb]] += w
            best_label = min(scores.items(), key=lambda kv: (-kv[1], kv[0]))[0]
            if best_label != labels[nid]:
                labels[nid] = best_label
                changed += 1
        if changed == 0:
            break

    groups: dict[str, list[str]] = defaultdict(list)
    for nid in ordered:
        groups[labels[nid]].append(nid)
    return groups


@router.get("/graph/universe", response_model=GraphUniverseOut)
def get_graph_universe(
    session: Annotated[Session, Depends(get_session)],
    mode: str = "space",
    include_archived: bool = False,
) -> GraphUniverseOut:
    """知识星图 V2 只读宇宙聚合视图（L0 超级星系 + L1 子星团 + 可追溯聚合边，不修改任何原始数据）。"""
    cluster_mode = "community" if mode == "community" else "space"
    graph = build_graph_service(session).build_graph(
        space_id=None,
        include_unassigned=True,
        include_archived=include_archived,
    )
    node_outs = [GraphNodeOut.model_validate(n) for n in graph.nodes]
    edge_outs = [GraphEdgeOut.model_validate(e) for e in graph.edges]
    edge_outs.extend(_infer_implicit_edges(session, node_outs, edge_outs))

    if not node_outs:
        return GraphUniverseOut(mode=cluster_mode, total_nodes=0, total_edges=0)

    node_ids = [str(n.id) for n in node_outs]
    titles_by_id = {str(n.id): n.title for n in node_outs}
    space_id_by_node = {str(n.id): (str(n.space_id) if n.space_id else None) for n in node_outs}

    # 读取空间元数据与正文 #标签（仅只读查询）
    spaces = {
        str(s.id): s
        for s in session.execute(select(KnowledgeSpace)).scalars().all()
    }
    content_rows = session.execute(
        select(
            KnowledgeItemORM.id,
            KnowledgeItemORM.content,
            KnowledgeItemORM.created_at,
        ).where(KnowledgeItemORM.id.in_(node_ids))
    ).all()
    tags_by_id: dict[str, set[str]] = {}
    node_dates: dict[str, str] = {}
    daily_counts: dict[str, int] = defaultdict(int)
    for row_id, content, created_at in content_rows:
        nid_str = str(row_id)
        tags_by_id[nid_str] = {
            t.strip().lower()
            for t in _TAG_RE.findall(str(content or ""))
            if t.strip() and t.strip().lower() not in _STOP_TAGS
        }
        day_str = created_at.strftime("%Y-%m-%d") if created_at is not None else "2026-01-01"
        node_dates[nid_str] = day_str
        daily_counts[day_str] += 1

    timeline: list[TimelineBucketOut] = []
    running = 0
    for day_str in sorted(daily_counts.keys()):
        cnt = daily_counts[day_str]
        running += cnt
        timeline.append(TimelineBucketOut(date=day_str, count=cnt, cumulative=running))

    # 计算每个节点度数用于挑选星系代表标题
    degree: dict[str, int] = defaultdict(int)
    for e in edge_outs:
        degree[str(e.source_id)] += 1
        degree[str(e.target_id)] += 1

    # 1. 按所选模式分组为 L0 星系
    raw_groups: list[tuple[str, str, str, str | None, list[str]]] = []
    if cluster_mode == "space":
        personal_space = next((s for s in spaces.values() if s.kind == "personal"), None)
        by_space: dict[str, list[str]] = defaultdict(list)
        for nid in node_ids:
            sid = space_id_by_node[nid]
            if sid and sid in spaces:
                by_space[sid].append(nid)
            elif personal_space is not None:
                by_space[str(personal_space.id)].append(nid)
            else:
                by_space["unassigned"].append(nid)

        for sid, members in sorted(by_space.items(), key=lambda kv: len(kv[1]), reverse=True):
            sp = spaces.get(sid)
            if sp is not None:
                lname = sp.name.lower()
                kind = (
                    "personal"
                    if sp.kind == "personal"
                    else "agent"
                    if lname.startswith("agent")
                    else "folder"
                    if "文件夹" in sp.name
                    else "project"
                )
                label = sp.name.replace("Agent · ", "").strip() if kind == "agent" else sp.name
                raw_groups.append((f"space:{sid}", label, kind, sid, members))
            else:
                raw_groups.append(("space:unassigned", "个人总知识库", "personal", None, members))
    else:
        communities = _detect_communities(node_ids, edge_outs)
        major: list[list[str]] = []
        singles: list[str] = []
        for members in sorted(communities.values(), key=len, reverse=True):
            if len(members) >= 4 and len(major) < 16:
                major.append(members)
            else:
                singles.extend(members)
        if singles:
            major.append(singles)

        for idx, members in enumerate(major):
            is_misc = idx == len(major) - 1 and len(singles) > 0 and members is singles
            if is_misc:
                name = "离散与未归类星尘"
            else:
                # 选出该社区最高频主题词作为星系名
                tok_counts: dict[str, int] = defaultdict(int)
                for nid in members:
                    for tok in _extract_title_tokens(titles_by_id.get(nid, "")):
                        tok_counts[tok] += 1
                    for tag in tags_by_id.get(nid, set()):
                        tok_counts[tag] += 2
                top_tok = max(tok_counts.items(), key=lambda kv: kv[1])[0] if tok_counts else ""
                name = f"{top_tok} 主题星系" if top_tok else f"知识社区 #{idx + 1}"
            raw_groups.append((f"comm:{idx}", name, "community", None, members))

    node_to_galaxy: dict[str, str] = {}
    for gid, _, _, _, members in raw_groups:
        for nid in members:
            node_to_galaxy[nid] = gid

    # 2. 统计星系内部边与跨星系聚合边（严格保留关系类型与可追溯明细）
    internal_counts: dict[str, int] = defaultdict(int)
    cross_counts: dict[str, int] = defaultdict(int)
    agg_buckets: dict[tuple[str, str], list[GraphEdgeOut]] = defaultdict(list)

    for e in edge_outs:
        s_gal = node_to_galaxy.get(str(e.source_id))
        t_gal = node_to_galaxy.get(str(e.target_id))
        if not s_gal or not t_gal:
            continue
        if s_gal == t_gal:
            internal_counts[s_gal] += 1
        else:
            cross_counts[s_gal] += 1
            cross_counts[t_gal] += 1
            a, b = sorted((s_gal, t_gal))
            agg_buckets[(a, b)].append(e)

    galaxies: list[GalaxySupernodeOut] = []
    for gid, name, kind, primary_sid, members in raw_groups:
        ranked = sorted(members, key=lambda nid: (-degree[nid], titles_by_id.get(nid, "")))
        subs = _build_subclusters(gid, members, titles_by_id, tags_by_id)
        galaxies.append(
            GalaxySupernodeOut(
                id=gid,
                name=name,
                kind=kind,
                primary_space_id=primary_sid,
                node_count=len(members),
                subcluster_count=len(subs),
                internal_edge_count=internal_counts[gid],
                cross_edge_count=cross_counts[gid],
                top_titles=[titles_by_id[nid] for nid in ranked[:3] if nid in titles_by_id],
                subclusters=subs,
                node_ids=members,
            )
        )

    agg_edges: list[AggregatedUniverseEdgeOut] = []
    for (src_g, dst_g), bucket in sorted(agg_buckets.items(), key=lambda kv: len(kv[1]), reverse=True):
        breakdown: dict[str, int] = defaultdict(int)
        for e in bucket:
            breakdown[e.relation_type] += 1
        dominant = max(breakdown.items(), key=lambda kv: kv[1])[0]
        samples = [
            AggregatedEdgeSampleOut(
                source_id=str(e.source_id),
                target_id=str(e.target_id),
                source_title=titles_by_id.get(str(e.source_id), ""),
                target_title=titles_by_id.get(str(e.target_id), ""),
                relation_type=e.relation_type,
            )
            for e in bucket[:5]
        ]
        agg_edges.append(
            AggregatedUniverseEdgeOut(
                id=f"agg:{src_g}__{dst_g}",
                source_id=src_g,
                target_id=dst_g,
                weight=len(bucket),
                dominant_type=dominant,
                type_breakdown=dict(breakdown),
                sample_edges=samples,
            )
        )

    return GraphUniverseOut(
        mode=cluster_mode,
        total_nodes=len(node_outs),
        total_edges=len(edge_outs),
        galaxies=galaxies,
        edges=agg_edges,
        node_dates=node_dates,
        timeline=timeline,
    )