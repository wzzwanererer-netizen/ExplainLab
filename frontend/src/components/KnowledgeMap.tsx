import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { api } from "../api/client";
import type {
  GalaxySubcluster,
  GalaxySupernode,
  GraphResponse,
  GraphUniverseResponse,
  KnowledgeItem,
  KnowledgeStatus,
  RelationType,
  Space,
  UniverseClusterMode,
} from "../api/types";
import {
  edgeVisual,
  layoutWithElk,
  NODE_HEIGHT,
  NODE_WIDTH,
  RELATION_LABEL,
  STATUS_LABEL,
  toMapElements,
  type MapElements,
} from "../lib/graphLayout";
import {
  DEFAULT_FORCE_CONFIG,
  getNeighborhood,
  type ForceConfig,
} from "../lib/obsidianForce";
import { KnowledgeDetail } from "./KnowledgeDetail";
import { ObsidianGraphCanvas } from "./ObsidianGraphCanvas";
import {
  COSMIC_PALETTES,
  UniverseOverviewCanvas,
  type CosmicPaletteId,
} from "./UniverseOverviewCanvas";

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

type KnowledgeNodeData = {
  title: string;
  status: KnowledgeStatus;
  archived: boolean;
};

type ViewMode = "universe" | "obsidian" | "layered";
type LocalScope = "global" | "hop1" | "hop2";

/** 层级视图自定义节点（保留 ELK 架构图模式作为可选视图）。 */
function KnowledgeNode({ data }: NodeProps<Node<KnowledgeNodeData>>) {
  return (
    <div
      style={{
        width: NODE_WIDTH,
        minHeight: NODE_HEIGHT,
        background: "var(--nesti-surface-1)",
        borderColor: "var(--nesti-border-strong)",
      }}
      className={`flex flex-col justify-center gap-1 rounded-lg border px-3 py-2 shadow-sm ${
        data.archived ? "border-dashed opacity-55" : ""
      }`}
    >
      <span
        className="truncate text-sm font-medium"
        style={{ color: "var(--nesti-text-primary)" }}
        title={data.title}
      >
        {data.title}
      </span>
      <span
        className="w-fit rounded-full px-2 py-0.5 text-xs"
        style={{
          background: "var(--nesti-surface-2)",
          color: "var(--nesti-text-secondary)",
        }}
      >
        {STATUS_LABEL[data.status]}
      </span>
      <Handle
        type="target"
        position={Position.Top}
        style={{ width: 6, height: 6, background: "var(--nesti-accent)", border: "none" }}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        style={{ width: 6, height: 6, background: "var(--nesti-accent)", border: "none" }}
      />
    </div>
  );
}

const nodeTypes = { knowledge: KnowledgeNode };

const ALL_RELATIONS = Object.keys(RELATION_LABEL) as RelationType[];

const FALLBACK_SPACE_COLORS = [
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#6366f1",
];

function spaceColorFor(space: Space | undefined): string {
  if (!space) return "#3b74e8";
  if (space.kind === "personal") return "#3b74e8";
  const name = space.name.toLowerCase();
  if (name.includes("antigravity")) return "#0ea5e9";
  if (name.includes("codex")) return "#10b981";
  if (name.includes("dsh")) return "#f59e0b";
  if (name.includes("qoder")) return "#8b5cf6";
  if (name.includes("claude")) return "#f97316";
  if (name.includes("cursor")) return "#06b6d4";
  if (name.includes("trae")) return "#14b8a6";
  if (name.includes("pet") || name.includes("nesti")) return "#ec4899";
  if (name.includes("文件夹")) return "#64748b";
  let h = 0;
  for (let i = 0; i < space.id.length; i += 1) {
    h = (h * 31 + space.id.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_SPACE_COLORS[h % FALLBACK_SPACE_COLORS.length];
}

interface KnowledgeMapProps {
  onLocateInKnowledge?: (spaceId: string | null | undefined, itemId: string) => void;
}

/**
 * 知识地图：默认 Obsidian 风格力导向星图（支持悬停聚光灯、物理拖拽、局部 1/2 跳图谱、
 * 关系筛选、物理参数调节），并保留 ELK 层级视图切换；点击节点打开右侧治理详情。
 */
export function KnowledgeMap({ onLocateInKnowledge }: KnowledgeMapProps = {}) {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [spaceId, setSpaceId] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [rawGraph, setRawGraph] = useState<GraphResponse | null>(null);
  const [layeredElements, setLayeredElements] = useState<MapElements | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<KnowledgeItem | null>(null);

  // 知识星图 V2：四级宇宙状态（L0 宇宙总览 → L1 星系子团 → L2 节点网络 → L3 详情）
  const [viewMode, setViewMode] = useState<ViewMode>("obsidian");
  const [userPickedMode, setUserPickedMode] = useState(false);
  const [clusterMode, setClusterMode] = useState<UniverseClusterMode>("space");
  const [universe, setUniverse] = useState<GraphUniverseResponse | null>(null);
  const [activeGalaxy, setActiveGalaxy] = useState<GalaxySupernode | null>(null);
  const [activeSubcluster, setActiveSubcluster] = useState<GalaxySubcluster | null>(null);
  const [focusedNodeIds, setFocusedNodeIds] = useState<Set<string> | null>(null);
  const [paletteId, setPaletteId] = useState<CosmicPaletteId>("theme");
  const [showUniverseLabels, setShowUniverseLabels] = useState(true);
  const [showUniverseCounts, setShowUniverseCounts] = useState(true);
  const [rightTab, setRightTab] = useState<"control" | "detail">("control");
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelinePlaying, setTimelinePlaying] = useState(false);
  const [timelineIndex, setTimelineIndex] = useState(0);

  const [searchQuery, setSearchQuery] = useState("");
  const [localScope, setLocalScope] = useState<LocalScope>("global");
  const [enabledRelations, setEnabledRelations] = useState<Record<RelationType, boolean>>({
    related: true,
    depends_on: true,
    refines: true,
    duplicate_of: true,
    contradicts: true,
  });
  const [forceConfig, setForceConfig] = useState<ForceConfig>(DEFAULT_FORCE_CONFIG);
  const [showArrows, setShowArrows] = useState(true);
  const [showEdgeLabels, setShowEdgeLabels] = useState(false);
  const [reheatToken, setReheatToken] = useState(0);

  const loadGraph = useCallback(
    async (targetSpace: string, archived: boolean, cMode: UniverseClusterMode = clusterMode) => {
      setLoading(true);
      setError(null);
      try {
        const [graphRes, univRes] = await Promise.allSettled([
          api.getGraph({
            spaceId: targetSpace || null,
            includeArchived: archived,
          }),
          !targetSpace
            ? api.getGraphUniverse({ mode: cMode, includeArchived: archived })
            : Promise.resolve(null),
        ]);
        if (graphRes.status === "rejected") {
          throw graphRes.reason;
        }
        setRawGraph(graphRes.value);
        if (
          univRes.status === "fulfilled" &&
          univRes.value &&
          Array.isArray(univRes.value.galaxies)
        ) {
          setUniverse(univRes.value);
          if (univRes.value.timeline && univRes.value.timeline.length > 0) {
            setTimelineIndex(univRes.value.timeline.length - 1);
          }
          // 节点超过 30 个且在全部空间下自动进入 L0 宇宙总览，彻底告别拥挤毛线团
          if (!userPickedMode && !targetSpace && graphRes.value.nodes.length > 30) {
            setViewMode("universe");
          }
        }
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [clusterMode, userPickedMode],
  );

  useEffect(() => {
    void (async () => {
      try {
        setSpaces(await api.listSpaces());
      } catch (err) {
        setError(errorMessage(err));
      }
    })();
  }, []);

  useEffect(() => {
    setSelectedId(null);
    setSelectedItem(null);
    setLocalScope("global");
    setActiveGalaxy(null);
    setActiveSubcluster(null);
    setFocusedNodeIds(null);
    if (spaceId) {
      setViewMode("obsidian");
    }
    void loadGraph(spaceId, includeArchived, clusterMode);
  }, [spaceId, includeArchived, clusterMode, loadGraph]);

  const timelineBuckets = universe?.timeline ?? [];
  const activeCutoffDate =
    timelineOpen && timelineBuckets.length > 0
      ? timelineBuckets[Math.min(timelineIndex, timelineBuckets.length - 1)]?.date ?? null
      : null;

  // 时间演化自动播放定时器
  useEffect(() => {
    if (!timelinePlaying || !timelineOpen || timelineBuckets.length <= 1) return;
    const timer = window.setInterval(() => {
      setTimelineIndex((prev) => {
        if (prev >= timelineBuckets.length - 1) {
          setTimelinePlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 450);
    return () => window.clearInterval(timer);
  }, [timelinePlaying, timelineOpen, timelineBuckets.length]);

  // 按时间轴截止日期动态过滤 L0 星系与跨星系边（观看星系从无到有生长！）
  const displayUniverse = useMemo<GraphUniverseResponse | null>(() => {
    if (!universe) return null;
    if (!activeCutoffDate || !universe.node_dates) return universe;
    const dates = universe.node_dates;
    const galaxies = universe.galaxies
      .map((g) => {
        const aliveIds = g.node_ids.filter((id) => (dates[id] ?? "0000-00-00") <= activeCutoffDate);
        return {
          ...g,
          node_ids: aliveIds,
          node_count: aliveIds.length,
        };
      })
      .filter((g) => g.node_count > 0);
    const aliveGalIds = new Set(galaxies.map((g) => g.id));
    const edges = universe.edges.filter(
      (e) => aliveGalIds.has(e.source_id) && aliveGalIds.has(e.target_id),
    );
    const totalAlive = galaxies.reduce((sum, g) => sum + g.node_count, 0);
    return {
      ...universe,
      total_nodes: totalAlive,
      galaxies,
      edges,
    };
  }, [universe, activeCutoffDate]);

  // 根据关系筛选 + 星系/子团下钻作用域 + 时间演化 + 局部 1/2 跳计算当前可见子图
  const { visibleGraph, elements, edgeTypes } = useMemo(() => {
    if (!rawGraph) {
      return {
        visibleGraph: null as GraphResponse | null,
        elements: { nodes: [], edges: [] } as MapElements,
        edgeTypes: new Map<string, RelationType>(),
      };
    }

    const filteredEdges = rawGraph.edges.filter(
      (e) => enabledRelations[e.relation_type],
    );

    let finalNodes = rawGraph.nodes;
    let finalEdges = filteredEdges;

    if (activeCutoffDate && universe?.node_dates) {
      const dates = universe.node_dates;
      const alive = new Set(
        finalNodes
          .filter((n) => (dates[n.id] ?? "0000-00-00") <= activeCutoffDate)
          .map((n) => n.id),
      );
      finalNodes = finalNodes.filter((n) => alive.has(n.id));
      finalEdges = finalEdges.filter((e) => alive.has(e.source_id) && alive.has(e.target_id));
    }

    if (focusedNodeIds && focusedNodeIds.size > 0) {
      finalNodes = finalNodes.filter((n) => focusedNodeIds.has(n.id));
      finalEdges = finalEdges.filter(
        (e) => focusedNodeIds.has(e.source_id) && focusedNodeIds.has(e.target_id),
      );
    }

    if (localScope !== "global" && selectedId) {
      const hops: 1 | 2 = localScope === "hop1" ? 1 : 2;
      const hood = getNeighborhood(
        finalEdges.map((e) => ({
          id: e.id,
          source: e.source_id,
          target: e.target_id,
        })),
        selectedId,
        hops,
      );
      finalNodes = finalNodes.filter((n) => hood.nodeIds.has(n.id));
      finalEdges = finalEdges.filter((e) => hood.edgeIds.has(e.id));
    }

    const subGraph: GraphResponse = { nodes: finalNodes, edges: finalEdges };
    const mapEls = toMapElements(subGraph);
    const typeMap = new Map<string, RelationType>(
      finalEdges.map((e) => [e.id, e.relation_type]),
    );
    return { visibleGraph: subGraph, elements: mapEls, edgeTypes: typeMap };
  }, [rawGraph, enabledRelations, localScope, selectedId, focusedNodeIds, activeCutoffDate, universe?.node_dates]);

  // 仅当切换到“层级视图”时计算 ELK 坐标
  useEffect(() => {
    if (viewMode !== "layered" || !visibleGraph) return;
    let cancelled = false;
    void layoutWithElk(visibleGraph).then((res) => {
      if (!cancelled) setLayeredElements(res);
    });
    return () => {
      cancelled = true;
    };
  }, [viewMode, visibleGraph]);

  async function openDetail(itemId: string) {
    setError(null);
    try {
      setSelectedItem(await api.getKnowledge(itemId));
      setSelectedId(itemId);
      setRightTab("detail");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const handleChanged = useCallback(async () => {
    await loadGraph(spaceId, includeArchived);
    if (selectedId) {
      try {
        setSelectedItem(await api.getKnowledge(selectedId));
      } catch {
        setSelectedId(null);
        setSelectedItem(null);
        setLocalScope("global");
      }
    }
  }, [loadGraph, spaceId, includeArchived, selectedId]);

  const flowNodes = useMemo<Node<KnowledgeNodeData>[]>(
    () =>
      (layeredElements?.nodes ?? []).map((n) => ({
        id: n.id,
        type: "knowledge",
        position: n.position,
        data: { title: n.title, status: n.status, archived: n.archived },
      })),
    [layeredElements],
  );

  const flowEdges = useMemo<Edge[]>(
    () =>
      (layeredElements?.edges ?? []).map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label,
        style: { stroke: e.color, strokeDasharray: e.dashed ? "6 3" : undefined },
        markerEnd: e.arrow ? { type: MarkerType.ArrowClosed, color: e.color } : undefined,
        labelStyle: { fill: "var(--nesti-text-secondary)", fontSize: 10 },
        labelBgStyle: { fill: "var(--nesti-surface-1)" },
      })),
    [layeredElements],
  );

  const relationCounts = useMemo(() => {
    const counts: Record<RelationType, number> = {
      related: 0,
      depends_on: 0,
      refines: 0,
      duplicate_of: 0,
      contradicts: 0,
    };
    for (const e of rawGraph?.edges ?? []) {
      counts[e.relation_type] = (counts[e.relation_type] ?? 0) + 1;
    }
    return counts;
  }, [rawGraph]);

  const currentLevel: "L0" | "L1" | "L2" | "L3" =
    selectedId && selectedItem && rightTab === "detail"
      ? "L3"
      : viewMode === "universe"
        ? activeGalaxy
          ? "L1"
          : "L0"
        : "L2";

  const toggleRelation = (type: RelationType) => {
    setEnabledRelations((prev) => ({ ...prev, [type]: !prev[type] }));
  };

  const spaceById = useMemo(
    () => new Map(spaces.map((s) => [s.id, s])),
    [spaces],
  );

  const nodeColors = useMemo(() => {
    const map = new Map<string, string>();
    if (!rawGraph) return map;
    for (const n of rawGraph.nodes) {
      const sp = n.space_id ? spaceById.get(n.space_id) : undefined;
      map.set(n.id, spaceColorFor(sp));
    }
    return map;
  }, [rawGraph, spaceById]);

  const totalNodes = elements.nodes.length;
  const totalEdges = elements.edges.length;

  return (
    <div className="flex h-full flex-col gap-3">
      {/* 顶部工具栏（Nesti Fluent 风格） */}
      <div
        className="flex flex-wrap items-center gap-2.5 rounded-xl border px-3.5 py-2.5 shadow-xs"
        style={{
          background: "var(--nesti-surface-1)",
          borderColor: "var(--nesti-border-subtle)",
        }}
      >
        <select
          value={spaceId}
          onChange={(e) => setSpaceId(e.target.value)}
          aria-label="地图空间"
          className="rounded-lg border px-2.5 py-1.5 text-sm outline-none"
          style={{
            background: "var(--nesti-surface-0)",
            borderColor: "var(--nesti-border-subtle)",
            color: "var(--nesti-text-primary)",
          }}
        >
          <option value="">全部空间</option>
          {spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.kind === "personal" ? "（个人）" : ""}
            </option>
          ))}
        </select>

        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="高亮搜索节点…"
          aria-label="搜索图谱节点"
          className="w-44 rounded-lg border px-2.5 py-1.5 text-sm outline-none sm:w-56"
          style={{
            background: "var(--nesti-surface-0)",
            borderColor: "var(--nesti-border-subtle)",
            color: "var(--nesti-text-primary)",
          }}
        />

        <label
          className="flex cursor-pointer items-center gap-1.5 text-sm"
          style={{ color: "var(--nesti-text-secondary)" }}
        >
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
            aria-label="显示归档"
            className="h-4 w-4 rounded accent-[var(--nesti-accent)]"
          />
          显示归档
        </label>

        {/* 宇宙总览 / 星图 / 层级 视图切换 */}
        <div
          className="inline-flex rounded-lg border p-0.5 text-xs"
          style={{
            background: "var(--nesti-surface-0)",
            borderColor: "var(--nesti-border-subtle)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              setUserPickedMode(true);
              setSpaceId("");
              setActiveGalaxy(null);
              setActiveSubcluster(null);
              setFocusedNodeIds(null);
              setViewMode("universe");
            }}
            className="rounded-md px-2.5 py-1 font-medium transition-colors"
            style={
              viewMode === "universe"
                ? { background: "var(--nesti-accent)", color: "#ffffff" }
                : { color: "var(--nesti-text-secondary)" }
            }
          >
            宇宙总览
          </button>
          <button
            type="button"
            onClick={() => {
              setUserPickedMode(true);
              setActiveGalaxy(null);
              setActiveSubcluster(null);
              setFocusedNodeIds(null);
              setViewMode("obsidian");
            }}
            className="rounded-md px-2.5 py-1 font-medium transition-colors"
            style={
              viewMode === "obsidian"
                ? { background: "var(--nesti-accent)", color: "#ffffff" }
                : { color: "var(--nesti-text-secondary)" }
            }
          >
            星图模式
          </button>
          <button
            type="button"
            onClick={() => {
              setUserPickedMode(true);
              setViewMode("layered");
            }}
            className="rounded-md px-2.5 py-1 font-medium transition-colors"
            style={
              viewMode === "layered"
                ? { background: "var(--nesti-accent)", color: "#ffffff" }
                : { color: "var(--nesti-text-secondary)" }
            }
          >
            层级视图
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !timelineOpen;
              setTimelineOpen(next);
              if (!next) {
                setTimelinePlaying(false);
              } else if (timelineBuckets.length > 0) {
                setTimelineIndex(timelineBuckets.length - 1);
              }
            }}
            className="rounded-md px-2.5 py-1 font-medium transition-colors"
            style={
              timelineOpen
                ? { background: "var(--nesti-accent)", color: "#ffffff" }
                : { color: "var(--nesti-text-secondary)" }
            }
            title="按时间轴回放知识宇宙的生长过程"
          >
            时间演化
          </button>
        </div>

        {/* 宇宙总览聚类视角切换（按空间 vs 零Token语义社区） */}
        {viewMode === "universe" && !activeGalaxy && (
          <div
            className="inline-flex rounded-lg border p-0.5 text-xs"
            style={{
              background: "var(--nesti-surface-0)",
              borderColor: "var(--nesti-border-subtle)",
            }}
          >
            <button
              type="button"
              onClick={() => setClusterMode("space")}
              className="rounded-md px-2 py-1 font-medium"
              style={
                clusterMode === "space"
                  ? { background: "var(--nesti-accent)", color: "#ffffff" }
                  : { color: "var(--nesti-text-secondary)" }
              }
            >
              按空间星系
            </button>
            <button
              type="button"
              onClick={() => setClusterMode("community")}
              className="rounded-md px-2 py-1 font-medium"
              style={
                clusterMode === "community"
                  ? { background: "var(--nesti-accent)", color: "#ffffff" }
                  : { color: "var(--nesti-text-secondary)" }
              }
            >
              零Token社区
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => void loadGraph(spaceId, includeArchived)}
          disabled={loading}
          className="rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--nesti-surface-hover)] disabled:opacity-40"
          style={{
            borderColor: "var(--nesti-border-subtle)",
            color: "var(--nesti-text-secondary)",
          }}
        >
          {loading ? "加载中…" : "刷新"}
        </button>

        <span
          className="ml-auto rounded-full px-2.5 py-0.5 text-xs tabular-nums"
          style={{
            background: "var(--nesti-surface-2)",
            color: "var(--nesti-text-secondary)",
          }}
        >
          节点 {totalNodes} · 边 {totalEdges}
        </span>
      </div>

      {/* 主库 + 动态 Agent 副库快捷切换条 */}
      {spaces.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-0.5 text-xs">
          <button
            type="button"
            onClick={() => setSpaceId("")}
            className="rounded-full border px-3 py-1 font-medium transition-colors"
            style={
              spaceId === ""
                ? {
                    background: "var(--nesti-accent)",
                    borderColor: "var(--nesti-accent)",
                    color: "#ffffff",
                  }
                : {
                    background: "var(--nesti-surface-1)",
                    borderColor: "var(--nesti-border-subtle)",
                    color: "var(--nesti-text-secondary)",
                  }
            }
          >
            全部星图（主库 + 副库）
          </button>
          {spaces.map((s) => {
            const active = spaceId === s.id;
            const isAgent = s.name.startsWith("Agent ·");
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSpaceId(s.id)}
                className="rounded-full border px-3 py-1 font-medium transition-colors"
                style={
                  active
                    ? {
                        background: "var(--nesti-accent)",
                        borderColor: "var(--nesti-accent)",
                        color: "#ffffff",
                      }
                    : {
                        background: "var(--nesti-surface-1)",
                        borderColor: "var(--nesti-border-subtle)",
                        color: "var(--nesti-text-secondary)",
                      }
                }
              >
                {s.kind === "personal"
                  ? `${s.name}（主库）`
                  : isAgent
                    ? `${s.name}（副库）`
                    : s.name}
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-500"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-600 dark:text-emerald-400"
        >
          {notice}
        </div>
      )}

      {/* L0/L1/L2 多级下钻面包屑导航 */}
      {(activeGalaxy || focusedNodeIds) && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5 text-xs"
          style={{
            background: "var(--nesti-surface-1)",
            borderColor: "var(--nesti-border-subtle)",
            color: "var(--nesti-text-secondary)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              setActiveGalaxy(null);
              setActiveSubcluster(null);
              setFocusedNodeIds(null);
              setSelectedId(null);
              setSelectedItem(null);
              setViewMode("universe");
            }}
            className="font-medium hover:underline"
            style={{ color: "var(--nesti-accent)" }}
          >
            🌌 宇宙总览 (L0)
          </button>
          {activeGalaxy && (
            <>
              <span>/</span>
              <button
                type="button"
                onClick={() => {
                  setActiveSubcluster(null);
                  setFocusedNodeIds(null);
                  setSelectedId(null);
                  setSelectedItem(null);
                  setViewMode("universe");
                }}
                className="font-medium hover:underline"
                style={{
                  color: activeSubcluster || focusedNodeIds ? "var(--nesti-accent)" : "var(--nesti-text-primary)",
                }}
              >
                {activeGalaxy.name} (L1)
              </button>
            </>
          )}
          {activeSubcluster && (
            <>
              <span>/</span>
              <span className="font-semibold" style={{ color: "var(--nesti-text-primary)" }}>
                {activeSubcluster.name} (L2 · {activeSubcluster.node_count} 节点)
              </span>
            </>
          )}
          {!activeSubcluster && focusedNodeIds && activeGalaxy && (
            <>
              <span>/</span>
              <span className="font-semibold" style={{ color: "var(--nesti-text-primary)" }}>
                全部节点 (L2 · {focusedNodeIds.size} 节点)
              </span>
            </>
          )}
        </div>
      )}

      {/* 主画布 + 右侧详情检查器 */}
      <div className="flex min-h-[560px] flex-1 flex-col gap-3 lg:flex-row">
        <div
          className="relative min-h-[560px] flex-1 overflow-hidden rounded-xl border shadow-xs"
          style={{
            background: "var(--nesti-surface-0)",
            borderColor: "var(--nesti-border-subtle)",
          }}
        >
          {loading ? (
            <p
              role="status"
              className="p-6 text-sm"
              style={{ color: "var(--nesti-text-secondary)" }}
            >
              正在加载知识地图…
            </p>
          ) : totalNodes === 0 ? (
            <p
              className="p-6 text-sm"
              style={{ color: "var(--nesti-text-secondary)" }}
            >
              当前空间暂无可展示的知识节点。可在「对话」提取或「知识库」新增知识，
              或开启「显示归档」查看已归档条目。
            </p>
          ) : viewMode === "universe" && displayUniverse ? (
            <UniverseOverviewCanvas
              universe={displayUniverse}
              activeGalaxy={activeGalaxy}
              paletteId={paletteId}
              showLabels={showUniverseLabels}
              showCounts={showUniverseCounts}
              onEnterGalaxy={(galaxy) => {
                setUserPickedMode(true);
                setActiveGalaxy(galaxy);
                setActiveSubcluster(null);
                if (galaxy.subclusters.length === 0) {
                  setFocusedNodeIds(new Set(galaxy.node_ids));
                  setViewMode("obsidian");
                }
              }}
              onEnterSubcluster={(galaxy, sub) => {
                setUserPickedMode(true);
                setActiveGalaxy(galaxy);
                setActiveSubcluster(sub);
                setFocusedNodeIds(new Set(sub.node_ids));
                setViewMode("obsidian");
              }}
              onExpandGalaxyAllNodes={(galaxy) => {
                setUserPickedMode(true);
                setActiveGalaxy(galaxy);
                setActiveSubcluster(null);
                setFocusedNodeIds(new Set(galaxy.node_ids));
                setViewMode("obsidian");
              }}
            />
          ) : viewMode === "obsidian" ? (
            <ObsidianGraphCanvas
              elements={elements}
              edgeTypes={edgeTypes}
              nodeColors={nodeColors}
              selectedId={selectedId}
              searchQuery={searchQuery}
              config={forceConfig}
              showArrows={showArrows}
              showEdgeLabels={showEdgeLabels}
              reheatToken={reheatToken}
              onSelectNode={(id) => void openDetail(id)}
              onDoubleClickNode={(id) => {
                void openDetail(id);
              }}
            />
          ) : (
            <ReactFlow
              nodes={flowNodes}
              edges={flowEdges}
              nodeTypes={nodeTypes}
              onNodeClick={(_evt, node) => void openDetail(node.id)}
              fitView
              minZoom={0.2}
              maxZoom={2}
            >
              <Background color="var(--nesti-border-subtle)" gap={18} />
              <Controls />
            </ReactFlow>
          )}

          {/* 底部居中四级宇宙切换胶囊（自动适配浅/深色主题） */}
          {!loading && totalNodes > 0 && (
            <div
              className="absolute bottom-3.5 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border px-1.5 py-1 text-[11px] shadow-lg backdrop-blur-md"
              style={{
                background: paletteId === "theme" ? "var(--nf-bg-glass)" : "rgba(6, 16, 20, 0.84)",
                borderColor:
                  paletteId === "theme" ? "var(--nf-border-default)" : "rgba(148, 163, 184, 0.25)",
                color: paletteId === "theme" ? "var(--nf-text-secondary)" : "#cbd5e1",
              }}
            >
              {(
                [
                  ["L0", "L0 宇宙总览"],
                  ["L1", "L1 知识星系"],
                  ["L2", "L2 关系网络"],
                  ["L3", "L3 记忆细节"],
                ] as const
              ).map(([lvl, label]) => {
                const active = currentLevel === lvl;
                const disabled =
                  lvl === "L1" && !activeGalaxy && !(universe?.galaxies?.length);
                return (
                  <button
                    key={lvl}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      if (lvl === "L0") {
                        setUserPickedMode(true);
                        setSpaceId("");
                        setActiveGalaxy(null);
                        setActiveSubcluster(null);
                        setFocusedNodeIds(null);
                        setViewMode("universe");
                      } else if (lvl === "L1") {
                        const target = activeGalaxy ?? universe?.galaxies[0] ?? null;
                        if (target) {
                          setUserPickedMode(true);
                          setActiveGalaxy(target);
                          setActiveSubcluster(null);
                          setFocusedNodeIds(null);
                          setViewMode("universe");
                        }
                      } else if (lvl === "L2") {
                        setUserPickedMode(true);
                        setViewMode("obsidian");
                        setRightTab("control");
                      } else if (lvl === "L3") {
                        if (selectedItem) {
                          setRightTab("detail");
                        } else {
                          // 尚未点选节点时，自动打开当前视图中第一条核心知识进入 L3 详情
                          const fallbackId =
                            activeGalaxy?.node_ids[0] ??
                            visibleGraph?.nodes[0]?.id ??
                            rawGraph?.nodes[0]?.id;
                          if (fallbackId) {
                            void openDetail(fallbackId);
                          } else {
                            setRightTab("detail");
                          }
                        }
                      }
                    }}
                    className="rounded-full px-3 py-1 font-medium transition-colors disabled:opacity-35"
                    style={
                      active
                        ? {
                            background: "var(--nesti-accent)",
                            color: "#ffffff",
                          }
                        : undefined
                    }
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 右侧停靠式专业控制栏（视图控制 | 节点信息，不遮挡星云画布） */}
        {!loading && totalNodes > 0 && (
          <aside
            className="flex w-full shrink-0 flex-col overflow-hidden rounded-xl border shadow-xs lg:w-76"
            style={{
              background: "var(--nesti-surface-1)",
              borderColor: "var(--nesti-border-subtle)",
              color: "var(--nesti-text-secondary)",
            }}
          >
            {/* 顶部双 Tab 栏 */}
            <div
              className="grid grid-cols-2 border-b p-1.5 text-xs"
              style={{ borderColor: "var(--nesti-border-subtle)" }}
            >
              <button
                type="button"
                onClick={() => setRightTab("control")}
                className="rounded-lg py-1.5 font-semibold transition-colors"
                style={
                  rightTab === "control"
                    ? { background: "var(--nesti-accent)", color: "#ffffff" }
                    : { color: "var(--nesti-text-secondary)" }
                }
              >
                视图控制
              </button>
              <button
                type="button"
                onClick={() => setRightTab("detail")}
                className="rounded-lg py-1.5 font-semibold transition-colors"
                style={
                  rightTab === "detail"
                    ? { background: "var(--nesti-accent)", color: "#ffffff" }
                    : { color: "var(--nesti-text-secondary)" }
                }
              >
                节点信息{selectedItem ? " ●" : ""}
              </button>
            </div>

            <div className="flex-1 space-y-3.5 overflow-y-auto p-3.5 text-xs">
              {rightTab === "detail" ? (
                selectedId && selectedItem ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3
                        className="text-sm font-semibold"
                        style={{ color: "var(--nesti-text-primary)" }}
                      >
                        知识详情
                      </h3>
                      <div className="flex items-center gap-1.5">
                        {onLocateInKnowledge && (
                          <button
                            type="button"
                            onClick={() =>
                              onLocateInKnowledge(selectedItem.space_id, selectedItem.id)
                            }
                            className="rounded-md px-2 py-1 text-[11px] font-medium text-white"
                            style={{ background: "var(--nesti-accent)" }}
                          >
                            定位知识库 →
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(null);
                            setSelectedItem(null);
                            setLocalScope("global");
                            setRightTab("control");
                          }}
                          className="rounded-md border px-2 py-1 text-[11px]"
                          style={{ borderColor: "var(--nesti-border-subtle)" }}
                        >
                          关闭
                        </button>
                      </div>
                    </div>
                    <KnowledgeDetail
                      item={selectedItem}
                      onNotice={setNotice}
                      onError={setError}
                      onChanged={() => void handleChanged()}
                      onNavigateItem={(targetId) => void openDetail(targetId)}
                    />
                  </div>
                ) : (
                  <div className="py-10 text-center text-xs opacity-70">
                    在 L2 星图中点击任意节点，即可在此查看完整记忆正文、来源与关联治理。
                  </div>
                )
              ) : (
                <>
                  {/* 1. 视野范围 */}
                  <div className="space-y-1.5">
                    <div
                      className="flex items-center justify-between font-semibold"
                      style={{ color: "var(--nesti-text-primary)" }}
                    >
                      <span>视野范围</span>
                      {!selectedId && (
                        <span className="text-[10px] font-normal opacity-70">选中节点解锁 1/2 跳</span>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          ["global", "全局"],
                          ["hop1", "一跳"],
                          ["hop2", "二跳"],
                        ] as const
                      ).map(([scope, label]) => {
                        const disabled = scope !== "global" && !selectedId;
                        const active = localScope === scope;
                        return (
                          <button
                            key={scope}
                            type="button"
                            disabled={disabled}
                            onClick={() => setLocalScope(scope)}
                            className="rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-40"
                            style={
                              active
                                ? {
                                    background: "var(--nesti-accent)",
                                    borderColor: "var(--nesti-accent)",
                                    color: "#ffffff",
                                  }
                                : {
                                    background: "var(--nesti-surface-0)",
                                    borderColor: "var(--nesti-border-subtle)",
                                    color: "var(--nesti-text-secondary)",
                                  }
                            }
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 2. 宇宙星云配色（4 宫格预览卡，复刻图 3 右侧） */}
                  <div
                    className="space-y-1.5 border-t pt-3"
                    style={{ borderColor: "var(--nesti-border-subtle)" }}
                  >
                    <div className="font-semibold" style={{ color: "var(--nesti-text-primary)" }}>
                      宇宙配色
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {COSMIC_PALETTES.map((pal) => {
                        const active = paletteId === pal.id;
                        const isThemeCard = pal.id === "theme";
                        return (
                          <button
                            key={pal.id}
                            type="button"
                            onClick={() => setPaletteId(pal.id)}
                            className="flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-all"
                            style={{
                              background: isThemeCard ? "var(--nf-bg-surface-subtle)" : pal.bgMid,
                              borderColor: active
                                ? isThemeCard
                                  ? "var(--nf-accent)"
                                  : pal.primary
                                : "var(--nf-border-default)",
                              boxShadow: active
                                ? `0 0 10px ${isThemeCard ? "var(--nf-accent-soft)" : `${pal.primary}55`}`
                                : undefined,
                            }}
                          >
                            <span
                              className="h-3.5 w-3.5 rounded-full"
                              style={{
                                background: isThemeCard
                                  ? "var(--nf-accent)"
                                  : `radial-gradient(circle, #fff 0%, ${pal.primary} 55%, transparent 100%)`,
                              }}
                            />
                            <span
                              className="text-[10px] font-semibold"
                              style={{
                                color: isThemeCard ? "var(--nf-text-primary)" : "#f1f5f9",
                              }}
                            >
                              {pal.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 3. 关系筛选（带实时条数统计） */}
                  <div
                    className="space-y-1.5 border-t pt-3"
                    style={{ borderColor: "var(--nesti-border-subtle)" }}
                  >
                    <div className="font-semibold" style={{ color: "var(--nesti-text-primary)" }}>
                      关系筛选
                    </div>
                    <div className="space-y-1.5">
                      {ALL_RELATIONS.map((type) => {
                        const visual = edgeVisual(type);
                        return (
                          <label
                            key={type}
                            className="flex cursor-pointer items-center gap-2 text-[11.5px]"
                          >
                            <input
                              type="checkbox"
                              checked={enabledRelations[type]}
                              onChange={() => toggleRelation(type)}
                              className="h-3.5 w-3.5 accent-[var(--nesti-accent)]"
                            />
                            <span
                              className="inline-block h-0.5 w-3.5 shrink-0"
                              style={{
                                backgroundColor: visual.color,
                                borderTop: visual.dashed
                                  ? `2px dashed ${visual.color}`
                                  : undefined,
                              }}
                            />
                            <span className="flex-1 truncate">{RELATION_LABEL[type]}关系</span>
                            <span className="font-mono text-[10.5px] opacity-70">
                              ({relationCounts[type] ?? 0})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* 4. 节点显示开关 */}
                  <div
                    className="space-y-1.5 border-t pt-3"
                    style={{ borderColor: "var(--nesti-border-subtle)" }}
                  >
                    <div className="font-semibold" style={{ color: "var(--nesti-text-primary)" }}>
                      节点显示
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={showUniverseLabels}
                          onChange={(e) => setShowUniverseLabels(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[var(--nesti-accent)]"
                        />
                        <span>星系铭牌</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={showUniverseCounts}
                          onChange={(e) => setShowUniverseCounts(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[var(--nesti-accent)]"
                        />
                        <span>显示数量</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={showArrows}
                          onChange={(e) => setShowArrows(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[var(--nesti-accent)]"
                        />
                        <span>方向箭头</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={showEdgeLabels}
                          onChange={(e) => setShowEdgeLabels(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[var(--nesti-accent)]"
                        />
                        <span>边标签</span>
                      </label>
                    </div>
                  </div>

                  {/* 5. 物理参数滑块 */}
                  <div
                    className="space-y-2 border-t pt-3"
                    style={{ borderColor: "var(--nesti-border-subtle)" }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold" style={{ color: "var(--nesti-text-primary)" }}>
                        物理参数
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setForceConfig(DEFAULT_FORCE_CONFIG);
                          setReheatToken((t) => t + 1);
                        }}
                        className="text-[11px] hover:underline"
                        style={{ color: "var(--nesti-accent)" }}
                      >
                        恢复默认
                      </button>
                    </div>

                    <label className="block space-y-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span>节点大小</span>
                        <span className="tabular-nums">{forceConfig.nodeScale.toFixed(1)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.6}
                        max={1.8}
                        step={0.1}
                        value={forceConfig.nodeScale}
                        onChange={(e) =>
                          setForceConfig((c) => ({ ...c, nodeScale: Number(e.target.value) }))
                        }
                        className="w-full accent-[var(--nesti-accent)]"
                      />
                    </label>

                    <label className="block space-y-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span>连线长度</span>
                        <span className="tabular-nums">{Math.round(forceConfig.linkDistance)}px</span>
                      </div>
                      <input
                        type="range"
                        min={90}
                        max={340}
                        step={10}
                        value={forceConfig.linkDistance}
                        onChange={(e) =>
                          setForceConfig((c) => ({ ...c, linkDistance: Number(e.target.value) }))
                        }
                        className="w-full accent-[var(--nesti-accent)]"
                      />
                    </label>

                    <label className="block space-y-0.5">
                      <div className="flex justify-between text-[11px]">
                        <span>斥力强度</span>
                        <span className="tabular-nums">{Math.round(forceConfig.repulsion)}</span>
                      </div>
                      <input
                        type="range"
                        min={2000}
                        max={15000}
                        step={400}
                        value={forceConfig.repulsion}
                        onChange={(e) =>
                          setForceConfig((c) => ({ ...c, repulsion: Number(e.target.value) }))
                        }
                        className="w-full accent-[var(--nesti-accent)]"
                      />
                    </label>

                    <div className="grid grid-cols-2 gap-2 pt-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveGalaxy(null);
                          setActiveSubcluster(null);
                          setFocusedNodeIds(null);
                          setLocalScope("global");
                          setReheatToken((t) => t + 1);
                        }}
                        className="rounded-lg border py-1.5 text-[11px] font-medium"
                        style={{
                          borderColor: "var(--nesti-border-subtle)",
                          color: "var(--nesti-text-primary)",
                        }}
                      >
                        重置视图
                      </button>
                      <button
                        type="button"
                        onClick={() => setReheatToken((t) => t + 1)}
                        className="rounded-lg py-1.5 text-[11px] font-semibold text-white"
                        style={{ background: "var(--nesti-accent)" }}
                      >
                        ✦ 自动布局
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* 时间演化底部播放条 + 知识增长面积曲线（复刻图 2 底部时间轴） */}
      {timelineOpen && timelineBuckets.length > 0 && (
        <div
          className="rounded-xl border px-4 py-3 shadow-xs"
          style={{
            background: "var(--nesti-surface-1)",
            borderColor: "var(--nesti-border-subtle)",
            color: "var(--nesti-text-primary)",
          }}
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  if (timelineIndex >= timelineBuckets.length - 1) {
                    setTimelineIndex(0);
                    setTimelinePlaying(true);
                  } else {
                    setTimelinePlaying((p) => !p);
                  }
                }}
                className="rounded-md px-3 py-1 font-semibold text-white"
                style={{ background: "var(--nesti-accent)" }}
              >
                {timelinePlaying ? "⏸ 暂停演化" : "▶ 播放演化"}
              </button>
              <span className="font-mono font-semibold">
                {activeCutoffDate ?? timelineBuckets[timelineBuckets.length - 1]?.date}
              </span>
              <span style={{ color: "var(--nesti-text-secondary)" }}>
                已点亮{" "}
                <strong style={{ color: "var(--nesti-accent)" }}>
                  {timelineBuckets[Math.min(timelineIndex, timelineBuckets.length - 1)]?.cumulative ?? 0}
                </strong>{" "}
                / {universe?.total_nodes ?? totalNodes} 颗知识星辰（当日新增 +
                {timelineBuckets[Math.min(timelineIndex, timelineBuckets.length - 1)]?.count ?? 0}）
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setTimelinePlaying(false);
                setTimelineIndex(timelineBuckets.length - 1);
              }}
              className="text-[11px] hover:underline"
              style={{ color: "var(--nesti-accent)" }}
            >
              跳至最新
            </button>
          </div>

          {/* 发光知识增长面积曲线 Sparkline */}
          <div className="relative h-12 w-full">
            <svg viewBox="0 0 1000 60" preserveAspectRatio="none" className="h-full w-full">
              <defs>
                <linearGradient id="ts-growth-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--nesti-accent)" stopOpacity="0.45" />
                  <stop offset="100%" stopColor="var(--nesti-accent)" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              {(() => {
                const maxCum = Math.max(1, timelineBuckets[timelineBuckets.length - 1]?.cumulative ?? 1);
                const pts = timelineBuckets.map((b, idx) => {
                  const x =
                    timelineBuckets.length === 1
                      ? 1000
                      : (idx / (timelineBuckets.length - 1)) * 1000;
                  const y = 56 - (b.cumulative / maxCum) * 48;
                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                });
                const linePath = `M ${pts.join(" L ")}`;
                const areaPath = `${linePath} L 1000,58 L 0,58 Z`;
                const curX =
                  timelineBuckets.length === 1
                    ? 1000
                    : (Math.min(timelineIndex, timelineBuckets.length - 1) /
                        (timelineBuckets.length - 1)) *
                      1000;
                return (
                  <>
                    <path d={areaPath} fill="url(#ts-growth-grad)" />
                    <path d={linePath} fill="none" stroke="var(--nesti-accent)" strokeWidth="2.2" />
                    <line
                      x1={curX}
                      y1={2}
                      x2={curX}
                      y2={58}
                      stroke="var(--nesti-accent)"
                      strokeWidth="2"
                      strokeDasharray="3 3"
                    />
                  </>
                );
              })()}
            </svg>
          </div>

          <input
            type="range"
            min={0}
            max={Math.max(0, timelineBuckets.length - 1)}
            step={1}
            value={Math.min(timelineIndex, Math.max(0, timelineBuckets.length - 1))}
            onChange={(e) => {
              setTimelinePlaying(false);
              setTimelineIndex(Number(e.target.value));
            }}
            aria-label="知识演化时间轴"
            className="mt-1 w-full accent-[var(--nesti-accent)]"
          />
          <div
            className="flex justify-between font-mono text-[10px]"
            style={{ color: "var(--nesti-text-secondary)" }}
          >
            <span>{timelineBuckets[0]?.date}</span>
            <span>知识增长曲线（共 {timelineBuckets.length} 个活跃日）</span>
            <span>{timelineBuckets[timelineBuckets.length - 1]?.date}</span>
          </div>
        </div>
      )}
    </div>
  );
}
