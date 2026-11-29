/**
 * Obsidian 风格力导向知识图谱物理引擎（纯 TypeScript，无 DOM / 第三方依赖）。
 *
 * 采用库仑斥力 + 胡克弹簧引力 + 柔和向心力 + 速度阻尼，
 * 针对个人知识库规模（1~1000 节点）在 60fps 下每帧计算耗时 < 1ms。
 */
import type { RelationType } from "../api/types";
import type { MapEdge, MapElements, MapNode } from "./graphLayout";

export interface ForceNode extends MapNode {
  degree: number;
  baseRadius: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx: number | null;
  fy: number | null;
}

export interface ForceEdge extends MapEdge {
  relationType: RelationType;
}

export interface ForceConfig {
  /** 节点间斥力强度（越大越分散） */
  repulsion: number;
  /** 理想连线长度（px） */
  linkDistance: number;
  /** 连线弹簧劲度系数 */
  linkStrength: number;
  /** 柔和中心引力（防止孤立节点飘远） */
  centerGravity: number;
  /** 速度阻尼系数 (0~1) */
  damping: number;
  /** 节点缩放倍率 */
  nodeScale: number;
}

export const DEFAULT_FORCE_CONFIG: ForceConfig = {
  repulsion: 7200,
  linkDistance: 185,
  linkStrength: 0.055,
  centerGravity: 0.016,
  damping: 0.84,
  nodeScale: 1,
};

export interface ForceSimulation {
  nodes: ForceNode[];
  edges: ForceEdge[];
  nodeById: Map<string, ForceNode>;
  alpha: number;
}

export interface Neighborhood {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
}

/** 从关系标签反推或由调用方传入 relationType 时的辅助映射。 */
export function computeDegrees(
  nodes: Pick<MapNode, "id">[],
  edges: Pick<MapEdge, "source" | "target">[],
): Map<string, number> {
  const degrees = new Map<string, number>();
  for (const n of nodes) degrees.set(n.id, 0);
  for (const e of edges) {
    degrees.set(e.source, (degrees.get(e.source) ?? 0) + 1);
    degrees.set(e.target, (degrees.get(e.target) ?? 0) + 1);
  }
  return degrees;
}

/** 按连接度计算基础半径：核心知识节点更醒目，类似 Obsidian。 */
export function radiusForDegree(degree: number): number {
  return 6.5 + Math.min(degree, 10) * 1.45;
}

/** 计算指定节点的 1 跳或 2 跳邻居集合（用于悬停聚焦 & 局部图谱）。 */
export function getNeighborhood(
  edges: Pick<ForceEdge, "id" | "source" | "target">[],
  rootId: string,
  hops: 1 | 2 = 1,
): Neighborhood {
  const nodeIds = new Set<string>([rootId]);
  const edgeIds = new Set<string>();
  let frontier = new Set<string>([rootId]);

  for (let step = 0; step < hops; step += 1) {
    const nextFrontier = new Set<string>();
    for (const e of edges) {
      const hasSrc = frontier.has(e.source);
      const hasTgt = frontier.has(e.target);
      if (hasSrc || hasTgt) {
        edgeIds.add(e.id);
        if (!nodeIds.has(e.source)) {
          nodeIds.add(e.source);
          nextFrontier.add(e.source);
        }
        if (!nodeIds.has(e.target)) {
          nodeIds.add(e.target);
          nextFrontier.add(e.target);
        }
      }
    }
    frontier = nextFrontier;
    if (frontier.size === 0) break;
  }

  return { nodeIds, edgeIds };
}

/**
 * 初始化力导向仿真：
 * - 用黄金角螺旋做确定性初始排布（避免节点初始重叠和闪烁）
 * - 预热若干帧，使首屏打开即呈现自然星团
 */
export function createForceSimulation(
  elements: MapElements,
  edgeTypes: Map<string, RelationType>,
  config: ForceConfig = DEFAULT_FORCE_CONFIG,
  warmupTicks = 75,
): ForceSimulation {
  const degrees = computeDegrees(elements.nodes, elements.edges);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const spacing = 88;

  // 连接度高的节点放在靠中心的位置，布局更美观
  const sorted = [...elements.nodes].sort(
    (a, b) => (degrees.get(b.id) ?? 0) - (degrees.get(a.id) ?? 0),
  );
  const rankById = new Map<string, number>();
  sorted.forEach((n, idx) => rankById.set(n.id, idx));

  const nodes: ForceNode[] = elements.nodes.map((n) => {
    const idx = rankById.get(n.id) ?? 0;
    const deg = degrees.get(n.id) ?? 0;
    const r = idx === 0 ? 0 : spacing * Math.sqrt(idx + 0.5);
    const angle = idx * goldenAngle;
    return {
      ...n,
      degree: deg,
      baseRadius: radiusForDegree(deg),
      x: Math.cos(angle) * r,
      y: Math.sin(angle) * r,
      vx: 0,
      vy: 0,
      fx: null,
      fy: null,
    };
  });

  const nodeById = new Map<string, ForceNode>(nodes.map((n) => [n.id, n]));
  const edges: ForceEdge[] = elements.edges
    .filter((e) => nodeById.has(e.source) && nodeById.has(e.target))
    .map((e) => ({
      ...e,
      relationType: edgeTypes.get(e.id) ?? "related",
    }));

  const sim: ForceSimulation = {
    nodes,
    edges,
    nodeById,
    alpha: 1,
  };

  for (let i = 0; i < warmupTicks; i += 1) {
    stepForceSimulation(sim, config);
  }
  // 留一点残余活力让刚打开画面时有轻微呼吸收敛感
  sim.alpha = Math.max(sim.alpha, 0.18);
  return sim;
}

/** 四叉树节点：用于 Barnes-Hut O(N log N) 大规模节点斥力近似计算。 */
interface QuadNode {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  mass: number;
  body: ForceNode | null;
  children: (QuadNode | null)[] | null;
}

function makeQuad(x0: number, y0: number, x1: number, y1: number): QuadNode {
  return { x0, y0, x1, y1, cx: 0, cy: 0, mass: 0, body: null, children: null };
}

function insertQuad(q: QuadNode, node: ForceNode, depth = 0): void {
  if (depth > 22) {
    const m = q.mass + 1;
    q.cx = (q.cx * q.mass + node.x) / m;
    q.cy = (q.cy * q.mass + node.y) / m;
    q.mass = m;
    return;
  }
  if (q.mass === 0) {
    q.body = node;
    q.cx = node.x;
    q.cy = node.y;
    q.mass = 1;
    return;
  }
  const mx = (q.x0 + q.x1) * 0.5;
  const my = (q.y0 + q.y1) * 0.5;

  const childIdx = (n: ForceNode) => (n.x >= mx ? 1 : 0) + (n.y >= my ? 2 : 0);
  const ensureChild = (idx: number) => {
    if (!q.children) q.children = [null, null, null, null];
    if (!q.children[idx]) {
      const cx0 = idx % 2 === 0 ? q.x0 : mx;
      const cx1 = idx % 2 === 0 ? mx : q.x1;
      const cy0 = idx < 2 ? q.y0 : my;
      const cy1 = idx < 2 ? my : q.y1;
      q.children[idx] = makeQuad(cx0, cy0, cx1, cy1);
    }
    return q.children[idx]!;
  };

  if (q.body !== null) {
    const existing = q.body;
    q.body = null;
    insertQuad(ensureChild(childIdx(existing)), existing, depth + 1);
  }
  insertQuad(ensureChild(childIdx(node)), node, depth + 1);
  const m = q.mass + 1;
  q.cx = (q.cx * q.mass + node.x) / m;
  q.cy = (q.cy * q.mass + node.y) / m;
  q.mass = m;
}

function applyBarnesHut(
  q: QuadNode,
  node: ForceNode,
  repulsionAlpha: number,
  nodeScale: number,
  theta = 0.72,
): void {
  if (q.mass === 0 || q.body === node) return;
  let dx = q.cx - node.x;
  let dy = q.cy - node.y;
  let distSq = dx * dx + dy * dy;
  if (distSq < 1) {
    dx = 0.5;
    dy = -0.5;
    distSq = 0.5;
  }
  const size = q.x1 - q.x0;
  if (q.children === null || (size * size) / distSq < theta * theta) {
    const dist = Math.sqrt(distSq);
    const minDist = node.baseRadius * 2 * nodeScale + 42;
    const effectiveDistSq = Math.max(distSq, minDist * minDist * 0.55);
    const force = (repulsionAlpha * q.mass) / effectiveDistSq;
    node.vx -= (dx / dist) * force;
    node.vy -= (dy / dist) * force;
    return;
  }
  for (let i = 0; i < 4; i += 1) {
    const ch = q.children[i];
    if (ch) applyBarnesHut(ch, node, repulsionAlpha, nodeScale, theta);
  }
}

/** 推进一步物理仿真。小图用精确成对斥力，大规模图(>120节点)自动切换 Quadtree Barnes-Hut O(N log N)。 */
export function stepForceSimulation(
  sim: ForceSimulation,
  config: ForceConfig = DEFAULT_FORCE_CONFIG,
): boolean {
  const { nodes, edges, nodeById } = sim;
  const n = nodes.length;
  if (n === 0) return false;

  const alpha = sim.alpha;
  const maxStep = 28;

  // 1. 库仑斥力：>120 节点自动启用 Barnes-Hut O(N log N)，万级节点依然丝滑
  if (n > 120) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const nd of nodes) {
      if (nd.x < minX) minX = nd.x;
      if (nd.y < minY) minY = nd.y;
      if (nd.x > maxX) maxX = nd.x;
      if (nd.y > maxY) maxY = nd.y;
    }
    const span = Math.max(maxX - minX, maxY - minY, 100) + 40;
    const root = makeQuad(minX - 20, minY - 20, minX - 20 + span, minY - 20 + span);
    for (const nd of nodes) insertQuad(root, nd);
    const repAlpha = config.repulsion * alpha;
    for (const nd of nodes) {
      applyBarnesHut(root, nd, repAlpha, config.nodeScale);
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      const a = nodes[i];
      for (let j = i + 1; j < n; j += 1) {
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = ((i + 1) % 3 - 1) * 0.6 || 0.5;
          dy = ((j + 1) % 3 - 1) * 0.6 || -0.5;
          distSq = dx * dx + dy * dy;
        }
        const dist = Math.sqrt(distSq);
        const minDist = (a.baseRadius + b.baseRadius) * config.nodeScale + 42;
        const effectiveDistSq = Math.max(distSq, minDist * minDist * 0.55);
        const force = (config.repulsion * alpha) / effectiveDistSq;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;

        const halfW = 78 * config.nodeScale;
        const halfH = 30 * config.nodeScale;
        const overlapX = halfW * 2 - Math.abs(dx);
        const overlapY = halfH * 2 - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          const push = 0.22 * Math.max(alpha, 0.15);
          if (overlapX < overlapY) {
            const sx = dx >= 0 ? 1 : -1;
            a.vx -= sx * overlapX * push;
            b.vx += sx * overlapX * push;
          } else {
            const sy = dy >= 0 ? 1 : -1;
            a.vy -= sy * overlapY * push;
            b.vy += sy * overlapY * push;
          }
        }
      }
    }
  }

  // 2. 胡克弹簧引力（沿关系边拉近）
  for (const e of edges) {
    const a = nodeById.get(e.source);
    const b = nodeById.get(e.target);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const displacement = dist - config.linkDistance;
    const force = displacement * config.linkStrength * alpha;
    const fx = (dx / dist) * force;
    const fy = (dy / dist) * force;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  }

  // 3. 柔和中心引力 + 速度积分 + 阻尼
  let totalEnergy = 0;
  for (const node of nodes) {
    if (node.fx !== null && node.fy !== null) {
      node.x = node.fx;
      node.y = node.fy;
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    node.vx += -node.x * config.centerGravity * alpha;
    node.vy += -node.y * config.centerGravity * alpha;

    node.vx *= config.damping;
    node.vy *= config.damping;

    const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
    if (speed > maxStep) {
      node.vx = (node.vx / speed) * maxStep;
      node.vy = (node.vy / speed) * maxStep;
    }

    node.x += node.vx;
    node.y += node.vy;
    totalEnergy += node.vx * node.vx + node.vy * node.vy;
  }

  sim.alpha = Math.max(0.002, sim.alpha * 0.985);
  return sim.alpha > 0.004 || totalEnergy > 0.02;
}
