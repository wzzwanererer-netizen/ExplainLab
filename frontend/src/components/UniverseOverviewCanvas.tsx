import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AggregatedUniverseEdge,
  GalaxySubcluster,
  GalaxySupernode,
  GraphUniverseResponse,
} from "../api/types";
import { edgeVisual, RELATION_LABEL } from "../lib/graphLayout";

export type CosmicPaletteId = "theme" | "emerald" | "deepblue" | "nebula";

export interface CosmicPalette {
  id: CosmicPaletteId;
  label: string;
  isLight: boolean;
  bgTop: string;
  bgMid: string;
  bgBottom: string;
  primary: string;
  secondary: string;
  accentList: string[];
}

export const COSMIC_PALETTES: CosmicPalette[] = [
  {
    id: "theme",
    label: "跟随主题",
    isLight: false,
    bgTop: "#f2f6f2",
    bgMid: "#e7efe8",
    bgBottom: "#edf3ee",
    primary: "#3b74e8",
    secondary: "#0ea5e9",
    accentList: ["#2c6b54", "#3b74e8", "#8b5cf6", "#d97706", "#db4b7d", "#0284c7", "#059669", "#6366f1"],
  },
  {
    id: "emerald",
    label: "宇宙绿",
    isLight: false,
    bgTop: "#040d0c",
    bgMid: "#061614",
    bgBottom: "#03090a",
    primary: "#22d3a6",
    secondary: "#38bdf8",
    accentList: ["#22d3a6", "#38bdf8", "#a855f7", "#f59e0b", "#ec4899", "#06b6d4", "#84cc16", "#6366f1"],
  },
  {
    id: "deepblue",
    label: "深空蓝",
    isLight: false,
    bgTop: "#040814",
    bgMid: "#071126",
    bgBottom: "#030610",
    primary: "#38bdf8",
    secondary: "#6366f1",
    accentList: ["#38bdf8", "#6366f1", "#22d3ee", "#a78bfa", "#34d399", "#f472b6", "#fbbf24", "#60a5fa"],
  },
  {
    id: "nebula",
    label: "星云紫",
    isLight: false,
    bgTop: "#090514",
    bgMid: "#130926",
    bgBottom: "#06030d",
    primary: "#c084fc",
    secondary: "#f472b6",
    accentList: ["#c084fc", "#f472b6", "#38bdf8", "#818cf8", "#2dd4bf", "#fb923c", "#a3e635", "#e879f9"],
  },
];

function readDynamicThemePalette(): CosmicPalette {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return COSMIC_PALETTES[0];
  }
  const root = document.documentElement;
  const isDark = root.getAttribute("data-theme") === "dark";
  const cs = getComputedStyle(root);
  const rawCanvas = cs.getPropertyValue("--nf-bg-canvas").trim();
  const rawWindow = cs.getPropertyValue("--nf-bg-window").trim();
  const rawAccent = cs.getPropertyValue("--nf-accent").replace("!important", "").trim();
  const rawSecondary = cs.getPropertyValue("--nf-brand-glacier").trim();

  const primary = /^#[0-9a-fA-F]{6}$/.test(rawAccent)
    ? rawAccent
    : isDark
      ? "#38bdf8"
      : "#2c6b54";
  const secondary = /^#[0-9a-fA-F]{6}$/.test(rawSecondary)
    ? rawSecondary
    : isDark
      ? "#a855f7"
      : "#3b74e8";

  if (isDark) {
    const base = rawCanvas || rawWindow || "#080e1a";
    return {
      id: "theme",
      label: "跟随主题",
      isLight: false,
      bgTop: base,
      bgMid: base,
      bgBottom: rawWindow || base,
      primary,
      secondary,
      accentList: [primary, secondary, "#38bdf8", "#f59e0b", "#a855f7", "#ec4899", "#10b981", "#6366f1"],
    };
  }

  const lightCanvas = rawCanvas || "#f5f7f6";
  const lightWindow = rawWindow || "#ebf0ee";
  return {
    id: "theme",
    label: "跟随主题",
    isLight: true,
    bgTop: lightCanvas,
    bgMid: lightCanvas,
    bgBottom: lightWindow,
    primary,
    secondary,
    accentList: [primary, "#2563eb", "#7c3aed", "#c2410c", "#0f766e", "#be185d", "#b45309", "#4f46e5"],
  };
}

interface UniverseOverviewCanvasProps {
  universe: GraphUniverseResponse;
  activeGalaxy: GalaxySupernode | null;
  paletteId: CosmicPaletteId;
  showLabels: boolean;
  showCounts: boolean;
  onEnterGalaxy: (galaxy: GalaxySupernode) => void;
  onEnterSubcluster: (galaxy: GalaxySupernode, sub: GalaxySubcluster) => void;
  onExpandGalaxyAllNodes: (galaxy: GalaxySupernode) => void;
}

interface PlacedGalaxy {
  galaxy: GalaxySupernode;
  x: number;
  y: number;
  r: number;
  color: string;
  stars: { dx: number; dy: number; size: number; alpha: number }[];
}

interface PlacedSubcluster {
  sub: GalaxySubcluster;
  x: number;
  y: number;
  r: number;
  color: string;
  dots: { dx: number; dy: number; size: number }[];
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  if (h.length !== 6) return `rgba(56, 189, 248, ${alpha})`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.closePath();
}

/**
 * 知识星图 V2.5 · 深空旋臂星云（L0）& 发光气泡星座（L1）HiDPI Canvas 渲染引擎
 * - L0：旋臂星云粒子群 + 多层径向辉光 + 贝塞尔发光星轨弧线 + 实时雷达缩略图
 * - L1：半透明玻璃光晕星团气泡 + 气泡内微缩发光星座 + 远景柔焦背景星系
 * - 支持自由平移、定点缩放、滚轮语义下钻与选中星系磨砂浮卡
 */
export function UniverseOverviewCanvas({
  universe,
  activeGalaxy,
  paletteId,
  showLabels,
  showCounts,
  onEnterGalaxy,
  onEnterSubcluster,
  onExpandGalaxyAllNodes,
}: UniverseOverviewCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);

  const [hoveredGalaxyId, setHoveredGalaxyId] = useState<string | null>(null);
  const [selectedGalaxy, setSelectedGalaxy] = useState<GalaxySupernode | null>(null);
  const [hoveredSubId, setHoveredSubId] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<AggregatedUniverseEdge | null>(null);
  const [zoomPct, setZoomPct] = useState(100);

  const camRef = useRef({ x: 0, y: 0, scale: 1 });
  const panRef = useRef<{ sx: number; sy: number; cx: number; cy: number } | null>(null);
  const downPosRef = useRef<{ x: number; y: number } | null>(null);
  const hoveredGalaxyRef = useRef<string | null>(null);
  const hoveredSubRef = useRef<string | null>(null);
  const selectedGalaxyIdRef = useRef<string | null>(null);

  hoveredGalaxyRef.current = hoveredGalaxyId;
  hoveredSubRef.current = hoveredSubId;
  selectedGalaxyIdRef.current = selectedGalaxy?.id ?? null;

  const [themeRev, setThemeRev] = useState(0);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const obs = new MutationObserver(() => setThemeRev((r) => r + 1));
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-skin", "data-theme", "data-preset", "style"],
    });
    return () => obs.disconnect();
  }, []);

  const palette = useMemo(() => {
    void themeRev;
    if (paletteId === "theme") return readDynamicThemePalette();
    return COSMIC_PALETTES.find((p) => p.id === paletteId) ?? COSMIC_PALETTES[1];
  }, [paletteId, themeRev]);

  const isLightAtlas = palette.isLight;

  // 背景深空微尘（确定性生成）
  const bgStars = useMemo(() => {
    const rnd = seededRand(20261129);
    return Array.from({ length: 210 }, () => ({
      x: (rnd() - 0.5) * 1800,
      y: (rnd() - 0.5) * 1100,
      r: 0.6 + rnd() * 1.4,
      a: 0.16 + rnd() * 0.52,
      phase: rnd() * Math.PI * 2,
    }));
  }, []);

  // L0 星系旋臂粒子群排布
  const galaxies = useMemo<PlacedGalaxy[]>(() => {
    const list = universe.galaxies;
    if (list.length === 0) return [];
    const maxNodes = Math.max(1, ...list.map((g) => g.node_count));

    return list.map((g, idx) => {
      const color = palette.accentList[idx % palette.accentList.length];
      const r = 46 + Math.sqrt(g.node_count / maxNodes) * 62;
      let x = 0;
      let y = 0;
      if (idx > 0) {
        const ringIdx = idx - 1;
        const innerCap = Math.min(6, list.length - 1);
        const isOuter = ringIdx >= innerCap;
        const pos = isOuter ? ringIdx - innerCap : ringIdx;
        const total = isOuter ? Math.max(1, list.length - 1 - innerCap) : innerCap;
        const angle = (pos / total) * Math.PI * 2 - Math.PI / 2 + (isOuter ? 0.42 : 0.12);
        const rx = isOuter ? 430 : 285;
        const ry = isOuter ? 245 : 175;
        x = Math.cos(angle) * rx;
        y = Math.sin(angle) * ry;
      }

      // 为每个星系生成 2–3 条对数旋臂发光星点
      const rnd = seededRand(idx * 9973 + g.node_count * 31 + 7);
      const starCount = Math.min(160, Math.max(18, Math.round(g.node_count * 0.42 + 16)));
      const arms = g.node_count > 40 ? 3 : 2;
      const stars = Array.from({ length: starCount }, (_, si) => {
        const arm = si % arms;
        const t = Math.pow(rnd(), 0.72);
        const dist = t * r * 1.38;
        const baseAngle = (arm / arms) * Math.PI * 2 + t * 2.55;
        const scatter = (rnd() - 0.5) * (0.65 + t * 0.6);
        return {
          dx: Math.cos(baseAngle + scatter) * dist,
          dy: Math.sin(baseAngle + scatter) * dist * 0.86,
          size: 0.9 + (1 - t) * 2.1 + rnd() * 0.8,
          alpha: 0.28 + (1 - t) * 0.65,
        };
      });

      return { galaxy: g, x, y, r, color, stars };
    });
  }, [universe.galaxies, palette]);

  const galaxyMap = useMemo(
    () => new Map(galaxies.map((g) => [g.galaxy.id, g])),
    [galaxies],
  );

  // L1 气泡子星团排布（含内部微缩发光星座节点）
  const subclusters = useMemo<PlacedSubcluster[]>(() => {
    if (!activeGalaxy) return [];
    const subs = activeGalaxy.subclusters;
    const maxN = Math.max(1, ...subs.map((s) => s.node_count));
    return subs.map((s, idx) => {
      const angle = (idx / Math.max(1, subs.length)) * Math.PI * 2 - Math.PI / 2;
      const rx = subs.length <= 4 ? 235 : 285;
      const ry = subs.length <= 4 ? 155 : 182;
      const r = 54 + Math.sqrt(s.node_count / maxN) * 30;
      const color = palette.accentList[(idx + 1) % palette.accentList.length];
      const rnd = seededRand(idx * 4999 + s.node_count * 17 + 13);
      const dotCount = Math.min(22, Math.max(6, Math.round(s.node_count * 0.55)));
      const dots = Array.from({ length: dotCount }, (_, di) => {
        const a = (di / dotCount) * Math.PI * 2 + rnd() * 0.4;
        const d = (0.36 + rnd() * 0.48) * r;
        return {
          dx: Math.cos(a) * d,
          dy: Math.sin(a) * d,
          size: 1.8 + rnd() * 2.2,
        };
      });
      return {
        sub: s,
        x: Math.cos(angle) * rx,
        y: Math.sin(angle) * ry,
        r,
        color,
        dots,
      };
    });
  }, [activeGalaxy, palette]);

  // 切换 L0/L1 时重置镜头
  useEffect(() => {
    camRef.current = { x: 0, y: 0, scale: 1 };
    setZoomPct(100);
    setSelectedGalaxy(null);
    setHoveredGalaxyId(null);
    setHoveredSubId(null);
  }, [activeGalaxy, universe.mode]);

  // 主 Canvas 60fps 深空宇宙渲染循环
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let width = container.clientWidth || 900;
    let height = container.clientHeight || 560;

    const resize = () => {
      width = container.clientWidth || 900;
      height = container.clientHeight || 560;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const draw = (now: number) => {
      const t = now * 0.001;
      const cam = camRef.current;

      // 1. 画布背景（浅色主题为柔和天文星图，深色/深空模式为深空渐变）
      const bgGrad = ctx.createRadialGradient(
        width * 0.48,
        height * 0.46,
        30,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.78,
      );
      if (isLightAtlas) {
        bgGrad.addColorStop(0, palette.bgMid);
        bgGrad.addColorStop(0.7, palette.bgTop);
        bgGrad.addColorStop(1, palette.bgBottom);
      } else {
        bgGrad.addColorStop(0, palette.bgMid);
        bgGrad.addColorStop(0.65, palette.bgTop);
        bgGrad.addColorStop(1, palette.bgBottom);
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      ctx.save();
      ctx.translate(width / 2 + cam.x, height / 2 + cam.y);
      ctx.scale(cam.scale, cam.scale);

      // 浅色天文星图：绘制极淡的同心天文轨道经纬环，高级克制！
      if (isLightAtlas) {
        ctx.save();
        ctx.strokeStyle = hexToRgba(palette.primary, 0.09);
        ctx.lineWidth = 1;
        for (const ringR of [150, 290, 440]) {
          ctx.beginPath();
          ctx.arc(0, 0, ringR, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2. 背景星尘粒子（浅色用柔和主题微尘，深色用亮星尘）
      for (const s of bgStars) {
        const twinkle = 0.65 + 0.35 * Math.sin(t * 1.4 + s.phase);
        ctx.fillStyle = isLightAtlas
          ? hexToRgba(palette.primary, s.a * twinkle * 0.28)
          : `rgba(226, 240, 255, ${(s.a * twinkle).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (activeGalaxy) {
        // ==================== L1 知识星系：远景虚化星系 + 发光中心枢纽 + 气泡星座 ====================
        // 远景柔焦背景星系（营造纵深）
        ctx.save();
        ctx.globalAlpha = 0.22;
        for (const g of galaxies) {
          if (g.galaxy.id === activeGalaxy.id) continue;
          const bx = g.x * 1.38;
          const by = g.y * 1.35;
          const neb = ctx.createRadialGradient(bx, by, 4, bx, by, 68);
          neb.addColorStop(0, hexToRgba(g.color, 0.45));
          neb.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = neb;
          ctx.beginPath();
          ctx.arc(bx, by, 68, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "rgba(210, 228, 245, 0.65)";
          ctx.font = "600 11px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(g.galaxy.name.slice(0, 10), bx, by + 4);
        }
        ctx.restore();

        // 从中心枢纽到每个 L1 气泡子团的发光连线
        for (const item of subclusters) {
          const grad = ctx.createLinearGradient(0, 0, item.x, item.y);
          grad.addColorStop(0, hexToRgba(palette.primary, 0.85));
          grad.addColorStop(1, hexToRgba(item.color, 0.72));
          ctx.strokeStyle = grad;
          ctx.lineWidth = hoveredSubRef.current === item.sub.id ? 2.6 : 1.6;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(item.x, item.y);
          ctx.stroke();

          // 沿连线流动的微弱光点
          const p = (t * 0.35 + item.x * 0.001) % 1;
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(item.x * p, item.y * p, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }

        // L1 气泡子星团（半透明光晕大圆 + 内部微缩发光星座！）
        for (const item of subclusters) {
          const isHov = hoveredSubRef.current === item.sub.id;
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          const halo = ctx.createRadialGradient(item.x, item.y, item.r * 0.2, item.x, item.y, item.r * 1.45);
          halo.addColorStop(0, hexToRgba(item.color, isHov ? 0.34 : 0.2));
          halo.addColorStop(0.65, hexToRgba(item.color, 0.08));
          halo.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(item.x, item.y, item.r * 1.45, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          // 玻璃气泡主体
          ctx.fillStyle = hexToRgba(item.color, isHov ? 0.16 : 0.09);
          ctx.strokeStyle = hexToRgba(item.color, isHov ? 0.9 : 0.52);
          ctx.lineWidth = isHov ? 2.2 : 1.3;
          ctx.beginPath();
          ctx.arc(item.x, item.y, item.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          // 气泡内部的微缩星座连线与发光节点
          ctx.strokeStyle = hexToRgba(item.color, 0.28);
          ctx.lineWidth = 0.85;
          for (let i = 0; i < item.dots.length; i += 1) {
            const a = item.dots[i];
            const b = item.dots[(i + 1) % item.dots.length];
            ctx.beginPath();
            ctx.moveTo(item.x + a.dx, item.y + a.dy);
            ctx.lineTo(item.x + b.dx, item.y + b.dy);
            ctx.stroke();
          }
          for (const d of item.dots) {
            ctx.fillStyle = hexToRgba(item.color, 0.9);
            ctx.beginPath();
            ctx.arc(item.x + d.dx, item.y + d.dy, d.size, 0, Math.PI * 2);
            ctx.fill();
          }

          // 气泡中心铭牌
          ctx.fillStyle = isLightAtlas ? "rgba(255, 255, 255, 0.9)" : "rgba(7, 14, 22, 0.72)";
          drawPill(ctx, item.x - 54, item.y - 20, 108, 40, 10);
          ctx.fill();
          ctx.fillStyle = isLightAtlas ? "#181d27" : "#f1f8ff";
          ctx.font = "700 12.5px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(item.sub.name.slice(0, 8), item.x, item.y - 2);
          if (showCounts) {
            ctx.fillStyle = isLightAtlas ? "#4a5568" : "rgba(186, 214, 236, 0.88)";
            ctx.font = "500 10.5px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
            ctx.fillText(`${item.sub.node_count} 节点`, item.x, item.y + 14);
          }
        }

        // L1 中心主枢纽球
        ctx.save();
        if (!isLightAtlas) ctx.globalCompositeOperation = "lighter";
        const coreGlow = ctx.createRadialGradient(0, 0, 12, 0, 0, 118);
        coreGlow.addColorStop(0, hexToRgba(palette.primary, isLightAtlas ? 0.25 : 0.55));
        coreGlow.addColorStop(0.55, hexToRgba(palette.primary, isLightAtlas ? 0.08 : 0.16));
        coreGlow.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = coreGlow;
        ctx.beginPath();
        ctx.arc(0, 0, 118, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = isLightAtlas ? "rgba(255, 255, 255, 0.94)" : "rgba(8, 28, 26, 0.88)";
        ctx.strokeStyle = palette.primary;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(0, 0, 62, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isLightAtlas ? "#181d27" : "#ffffff";
        ctx.font = "700 14px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(activeGalaxy.name.slice(0, 10), 0, -2);
        ctx.fillStyle = isLightAtlas ? "#4a5568" : "rgba(210, 245, 236, 0.9)";
        ctx.font = "500 11px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
        ctx.fillText(`${activeGalaxy.node_count} 节点 · ${activeGalaxy.subclusters.length} 主题`, 0, 17);
      } else {
        // ==================== L0 宇宙总览：贝塞尔星轨弧线 + 旋臂发光星云 ====================
        const focusId = hoveredGalaxyRef.current || selectedGalaxyIdRef.current;

        // 1. 跨星系弯曲贝塞尔星轨弧线
        for (const edge of universe.edges) {
          const src = galaxyMap.get(edge.source_id);
          const dst = galaxyMap.get(edge.target_id);
          if (!src || !dst) continue;
          const active = !focusId || focusId === edge.source_id || focusId === edge.target_id;
          const mx = (src.x + dst.x) / 2;
          const my = (src.y + dst.y) / 2;
          const dx = dst.x - src.x;
          const dy = dst.y - src.y;
          const cxCtrl = mx - dy * 0.16;
          const cyCtrl = my + dx * 0.16;
          const visual = edgeVisual(edge.dominant_type);

          ctx.save();
          ctx.strokeStyle = hexToRgba(visual.color, active ? 0.52 : 0.08);
          ctx.lineWidth = Math.min(3.6, 1 + Math.log2(edge.weight + 1) * 0.75);
          if (visual.dashed) ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(src.x, src.y);
          ctx.quadraticCurveTo(cxCtrl, cyCtrl, dst.x, dst.y);
          ctx.stroke();

          // 沿贝塞尔弧线流动的星光粒子
          if (active && edge.weight >= 1) {
            const u = (t * 0.22 + edge.weight * 0.17) % 1;
            const inv = 1 - u;
            const px = inv * inv * src.x + 2 * inv * u * cxCtrl + u * u * dst.x;
            const py = inv * inv * src.y + 2 * inv * u * cyCtrl + u * u * dst.y;
            ctx.fillStyle = hexToRgba(visual.color, 0.95);
            ctx.beginPath();
            ctx.arc(px, py, 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        // 2. 每个星系的旋臂发光星云 + 磨砂铭牌
        for (const item of galaxies) {
          const isFocus = focusId === item.galaxy.id;
          const connected =
            !focusId ||
            isFocus ||
            universe.edges.some(
              (e) =>
                (e.source_id === focusId && e.target_id === item.galaxy.id) ||
                (e.target_id === focusId && e.source_id === item.galaxy.id),
            );
          const dimAlpha = connected ? 1 : 0.22;

          // 多层星云辉光（深色用 lighter 发光叠加，浅色用柔和水彩晕染）
          ctx.save();
          ctx.globalAlpha = dimAlpha;
          if (!isLightAtlas) ctx.globalCompositeOperation = "lighter";
          const neb = ctx.createRadialGradient(
            item.x,
            item.y,
            item.r * 0.08,
            item.x,
            item.y,
            item.r * (isFocus ? 1.75 : 1.55),
          );
          neb.addColorStop(
            0,
            hexToRgba(item.color, isLightAtlas ? (isFocus ? 0.24 : 0.16) : isFocus ? 0.58 : 0.42),
          );
          neb.addColorStop(
            0.45,
            hexToRgba(item.color, isLightAtlas ? (isFocus ? 0.1 : 0.06) : isFocus ? 0.22 : 0.14),
          );
          neb.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = neb;
          ctx.beginPath();
          ctx.arc(item.x, item.y, item.r * 1.75, 0, Math.PI * 2);
          ctx.fill();

          // 旋臂粒子群（缓慢呼吸微旋）
          const spin = t * 0.045;
          const cosS = Math.cos(spin);
          const sinS = Math.sin(spin);
          for (const st of item.stars) {
            const rx = st.dx * cosS - st.dy * sinS;
            const ry = st.dx * sinS + st.dy * cosS;
            ctx.fillStyle = hexToRgba(item.color, isLightAtlas ? st.alpha * 0.72 : st.alpha);
            ctx.beginPath();
            ctx.arc(item.x + rx, item.y + ry, st.size, 0, Math.PI * 2);
            ctx.fill();
          }

          // 星系核心亮核
          ctx.fillStyle = isLightAtlas ? item.color : "#ffffff";
          ctx.beginPath();
          ctx.arc(item.x, item.y, 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          // 磨砂玻璃星系铭牌（浅色主题自动切为通透白玻璃 + 深炭字）
          if (showLabels) {
            ctx.save();
            ctx.globalAlpha = dimAlpha;
            const label =
              item.galaxy.name.length > 11
                ? `${item.galaxy.name.slice(0, 10)}…`
                : item.galaxy.name;
            const subText = showCounts
              ? `${item.galaxy.node_count} 节点${item.galaxy.subcluster_count > 0 ? ` · ${item.galaxy.subcluster_count} 子团` : ""}`
              : "";
            ctx.font = "700 12.5px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
            const tw = Math.max(ctx.measureText(label).width, subText ? 92 : 60);
            const pw = tw + 28;
            const ph = subText ? 42 : 28;
            const px = item.x - pw / 2;
            const py = item.y - ph / 2;

            ctx.fillStyle = isLightAtlas
              ? isFocus
                ? "rgba(255, 255, 255, 0.96)"
                : "rgba(255, 255, 255, 0.86)"
              : isFocus
                ? "rgba(8, 22, 26, 0.86)"
                : "rgba(7, 15, 22, 0.72)";
            ctx.strokeStyle = hexToRgba(item.color, isFocus ? 0.92 : isLightAtlas ? 0.42 : 0.45);
            ctx.lineWidth = isFocus ? 1.8 : 1.1;
            drawPill(ctx, px, py, pw, ph, 10);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = isLightAtlas ? "#181d27" : "#f4fbff";
            ctx.textAlign = "center";
            ctx.fillText(label, item.x, subText ? item.y - 3 : item.y + 4);
            if (subText) {
              ctx.fillStyle = isLightAtlas ? "#4a5568" : "rgba(186, 214, 232, 0.86)";
              ctx.font = "500 10.5px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
              ctx.fillText(subText, item.x, item.y + 13);
            }
            ctx.restore();
          }
        }
      }

      ctx.restore();

      // 3. 同步绘制左下角迷你星图雷达（Minimap）
      const mm = minimapRef.current;
      if (mm && !activeGalaxy) {
        const mctx = mm.getContext("2d");
        if (mctx) {
          mctx.clearRect(0, 0, mm.width, mm.height);
          mctx.fillStyle = isLightAtlas ? "rgba(255, 255, 255, 0.88)" : "rgba(4, 12, 16, 0.82)";
          mctx.fillRect(0, 0, mm.width, mm.height);
          const scaleM = 0.11;
          for (const g of galaxies) {
            const mx = mm.width / 2 + g.x * scaleM;
            const my = mm.height / 2 + g.y * scaleM;
            mctx.fillStyle = g.color;
            mctx.beginPath();
            mctx.arc(mx, my, Math.max(2.2, g.r * scaleM * 0.5), 0, Math.PI * 2);
            mctx.fill();
          }
          // 当前视口绿框
          const vw = (width / cam.scale) * scaleM;
          const vh = (height / cam.scale) * scaleM;
          const vx = mm.width / 2 - (cam.x / cam.scale) * scaleM - vw / 2;
          const vy = mm.height / 2 - (cam.y / cam.scale) * scaleM - vh / 2;
          mctx.strokeStyle = palette.primary;
          mctx.lineWidth = 1.2;
          mctx.strokeRect(vx, vy, vw, vh);
        }
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [activeGalaxy, bgStars, galaxies, galaxyMap, palette, showCounts, showLabels, subclusters, universe.edges]);

  // 屏幕坐标转世界坐标
  function toWorld(clientX: number, clientY: number) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { wx: 0, wy: 0 };
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const cam = camRef.current;
    return {
      wx: (sx - rect.width / 2 - cam.x) / cam.scale,
      wy: (sy - rect.height / 2 - cam.y) / cam.scale,
    };
  }

  function hitTestGalaxy(wx: number, wy: number): PlacedGalaxy | null {
    for (let i = galaxies.length - 1; i >= 0; i -= 1) {
      const g = galaxies[i];
      const dist = Math.hypot(wx - g.x, wy - g.y);
      if (dist <= Math.max(54, g.r * 0.92)) return g;
    }
    return null;
  }

  function hitTestSubcluster(wx: number, wy: number): PlacedSubcluster | null {
    for (const s of subclusters) {
      if (Math.hypot(wx - s.x, wy - s.y) <= s.r + 8) return s;
    }
    return null;
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (panRef.current) {
      camRef.current = {
        ...camRef.current,
        x: panRef.current.cx + (e.clientX - panRef.current.sx),
        y: panRef.current.cy + (e.clientY - panRef.current.sy),
      };
      return;
    }
    const { wx, wy } = toWorld(e.clientX, e.clientY);
    if (activeGalaxy) {
      const sub = hitTestSubcluster(wx, wy);
      setHoveredSubId(sub?.sub.id ?? null);
      setHoveredGalaxyId(null);
      return;
    }
    const g = hitTestGalaxy(wx, wy);
    setHoveredGalaxyId(g?.galaxy.id ?? null);
    if (!g) {
      // 检测是否悬停在某条聚合边附近
      let found: AggregatedUniverseEdge | null = null;
      for (const edge of universe.edges) {
        const s = galaxyMap.get(edge.source_id);
        const d = galaxyMap.get(edge.target_id);
        if (!s || !d) continue;
        const mx = (s.x + d.x) / 2 - (d.y - s.y) * 0.08;
        const my = (s.y + d.y) / 2 + (d.x - s.x) * 0.08;
        if (Math.hypot(wx - mx, wy - my) < 26) {
          found = edge;
          break;
        }
      }
      setHoveredEdge(found);
    } else {
      setHoveredEdge(null);
    }
  }

  function handlePointerDown(e: React.PointerEvent) {
    downPosRef.current = { x: e.clientX, y: e.clientY };
    panRef.current = {
      sx: e.clientX,
      sy: e.clientY,
      cx: camRef.current.x,
      cy: camRef.current.y,
    };
  }

  function handlePointerUp(e: React.PointerEvent) {
    const down = downPosRef.current;
    panRef.current = null;
    downPosRef.current = null;
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;

    const { wx, wy } = toWorld(e.clientX, e.clientY);
    if (activeGalaxy) {
      if (Math.hypot(wx, wy) <= 64) {
        onExpandGalaxyAllNodes(activeGalaxy);
        return;
      }
      const sub = hitTestSubcluster(wx, wy);
      if (sub) {
        onEnterSubcluster(activeGalaxy, sub.sub);
      }
      return;
    }

    const g = hitTestGalaxy(wx, wy);
    if (g) {
      // 单击弹出磨砂星系卡片；再次点击同一个星系直接下钻进入！
      if (selectedGalaxy?.id === g.galaxy.id) {
        onEnterGalaxy(g.galaxy);
      } else {
        setSelectedGalaxy(g.galaxy);
      }
    } else {
      setSelectedGalaxy(null);
    }
  }

  function handleDoubleClick(e: React.MouseEvent) {
    const { wx, wy } = toWorld(e.clientX, e.clientY);
    if (activeGalaxy) {
      const sub = hitTestSubcluster(wx, wy);
      if (sub) onEnterSubcluster(activeGalaxy, sub.sub);
      return;
    }
    const g = hitTestGalaxy(wx, wy);
    if (g) onEnterGalaxy(g.galaxy);
  }

  function handleWheel(e: React.WheelEvent) {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextScale = Math.max(0.45, Math.min(2.4, camRef.current.scale * factor));
    camRef.current = { ...camRef.current, scale: nextScale };
    setZoomPct(Math.round(nextScale * 100));

    // 滚轮语义缩放：悬停星系并放大超过 165% 时自动下钻进入 L1/L2
    if (!activeGalaxy && nextScale >= 1.65 && hoveredGalaxyId) {
      const target = galaxyMap.get(hoveredGalaxyId);
      if (target) {
        camRef.current = { x: 0, y: 0, scale: 1 };
        setZoomPct(100);
        onEnterGalaxy(target.galaxy);
      }
    }
  }

  const cardGalaxy =
    selectedGalaxy ?? (hoveredGalaxyId ? galaxyMap.get(hoveredGalaxyId)?.galaxy ?? null : null);

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-hidden select-none"
      style={{ background: palette.bgTop }}
    >
      <canvas
        ref={canvasRef}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          panRef.current = null;
          setHoveredGalaxyId(null);
          setHoveredSubId(null);
        }}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        className="block h-full w-full cursor-grab active:cursor-grabbing"
      />

      {/* 左上角 L0/L1 宇宙状态胶囊（自动适配浅色/深色主题） */}
      <div
        className="pointer-events-none absolute top-3.5 left-4 flex items-center gap-2.5 rounded-xl border px-3.5 py-2 backdrop-blur-md"
        style={{
          background: isLightAtlas ? "rgba(255, 255, 255, 0.88)" : "rgba(7, 18, 22, 0.78)",
          borderColor: hexToRgba(palette.primary, 0.36),
          color: isLightAtlas ? "#181d27" : "#eef8ff",
        }}
      >
        <span
          className="inline-block h-2.5 w-2.5 rounded-full"
          style={{ background: palette.primary, boxShadow: `0 0 10px ${palette.primary}` }}
        />
        <div className="leading-tight">
          <div className="text-xs font-semibold">
            {activeGalaxy ? `L1 知识星系 · ${activeGalaxy.name}` : "L0 宇宙总览"}
          </div>
          <div className="text-[10.5px]" style={{ color: isLightAtlas ? "#4a5568" : "#cbd5e1" }}>
            {activeGalaxy
              ? `${activeGalaxy.node_count} 条知识记忆 · ${activeGalaxy.subclusters.length} 个主题子团`
              : `${universe.galaxies.length} 个星系聚合了 ${universe.total_nodes} 个节点`}
          </div>
        </div>
      </div>

      {/* 选中 / 悬停星系磨砂浮卡 */}
      {!activeGalaxy && cardGalaxy && (
        <div
          className="absolute right-4 bottom-16 w-72 rounded-xl border p-3.5 text-xs shadow-2xl backdrop-blur-md"
          style={{
            background: isLightAtlas ? "rgba(255, 255, 255, 0.94)" : "rgba(6, 17, 22, 0.88)",
            borderColor: hexToRgba(palette.primary, 0.5),
            color: isLightAtlas ? "#181d27" : "#eef8ff",
          }}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-[13px]">{cardGalaxy.name}</span>
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-medium"
              style={{
                background: hexToRgba(palette.primary, 0.16),
                color: palette.primary,
              }}
            >
              {selectedGalaxy?.id === cardGalaxy.id ? "当前选中" : "悬停预览"}
            </span>
          </div>
          <div
            className="mb-2 grid grid-cols-2 gap-1.5 text-[11px]"
            style={{ color: isLightAtlas ? "#4a5568" : "#cbd5e1" }}
          >
            <div>节点数：<strong style={{ color: isLightAtlas ? "#181d27" : "#ffffff" }}>{cardGalaxy.node_count}</strong></div>
            <div>子团数：<strong style={{ color: isLightAtlas ? "#181d27" : "#ffffff" }}>{cardGalaxy.subcluster_count}</strong></div>
            <div>内部关联：<strong style={{ color: isLightAtlas ? "#181d27" : "#ffffff" }}>{cardGalaxy.internal_edge_count}</strong></div>
            <div>跨星系：<strong style={{ color: isLightAtlas ? "#181d27" : "#ffffff" }}>{cardGalaxy.cross_edge_count}</strong></div>
          </div>
          {cardGalaxy.top_titles.length > 0 && (
            <div
              className="mb-2.5 space-y-1 border-t pt-2 text-[11px]"
              style={{
                borderColor: isLightAtlas ? "rgba(24,29,39,0.1)" : "rgba(255,255,255,0.1)",
                color: isLightAtlas ? "#4a5568" : "#cbd5e1",
              }}
            >
              {cardGalaxy.top_titles.slice(0, 3).map((t) => (
                <div key={t} className="truncate">· {t}</div>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => onEnterGalaxy(cardGalaxy)}
            className="w-full rounded-lg py-1.5 text-xs font-semibold transition-opacity hover:opacity-90"
            style={{
              background: palette.primary,
              color: "#ffffff",
            }}
          >
            进入星系 →
          </button>
        </div>
      )}

      {/* 悬停聚合边追溯明细 */}
      {!activeGalaxy && hoveredEdge && !cardGalaxy && (
        <div
          className="pointer-events-none absolute right-4 bottom-16 w-76 rounded-xl border p-3 text-xs shadow-2xl backdrop-blur-md"
          style={{
            background: isLightAtlas ? "rgba(255, 255, 255, 0.94)" : "rgba(6, 17, 22, 0.88)",
            borderColor: isLightAtlas ? "rgba(24,29,39,0.18)" : "rgba(148, 163, 184, 0.35)",
            color: isLightAtlas ? "#181d27" : "#eef8ff",
          }}
        >
          <div className="mb-1.5 font-semibold">跨星系聚合关联 · {hoveredEdge.weight} 条</div>
          <div className="mb-2 flex flex-wrap gap-1 text-[10.5px]">
            {Object.entries(hoveredEdge.type_breakdown).map(([k, v]) => (
              <span
                key={k}
                className="rounded px-1.5 py-0.5"
                style={{
                  background: isLightAtlas ? "rgba(24,29,39,0.07)" : "rgba(255,255,255,0.1)",
                }}
              >
                {RELATION_LABEL[k as keyof typeof RELATION_LABEL] ?? k}: {v}
              </span>
            ))}
          </div>
          {hoveredEdge.sample_edges.slice(0, 3).map((s, i) => (
            <div
              key={i}
              className="truncate text-[11px]"
              style={{ color: isLightAtlas ? "#4a5568" : "#cbd5e1" }}
            >
              • {s.source_title} ↔ {s.target_title}
            </div>
          ))}
        </div>
      )}

      {/* 左下角迷你星图雷达 + 缩放控制条（自动适配浅/深色清晰对比度） */}
      <div className="absolute bottom-4 left-4 flex flex-col gap-2">
        {!activeGalaxy && (
          <canvas
            ref={minimapRef}
            width={156}
            height={92}
            className="rounded-lg border shadow-md"
            style={{ borderColor: hexToRgba(palette.primary, 0.32) }}
          />
        )}
        <div
          className="flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] backdrop-blur-md"
          style={{
            background: isLightAtlas ? "rgba(255, 255, 255, 0.9)" : "rgba(6, 16, 20, 0.84)",
            borderColor: isLightAtlas ? "rgba(24,29,39,0.15)" : "rgba(148, 163, 184, 0.28)",
            color: isLightAtlas ? "#181d27" : "#e2e8f0",
          }}
        >
          <button
            type="button"
            onClick={() => {
              const s = Math.max(0.45, camRef.current.scale * 0.85);
              camRef.current = { ...camRef.current, scale: s };
              setZoomPct(Math.round(s * 100));
            }}
            className="px-1.5 font-bold"
            style={{ color: isLightAtlas ? "#181d27" : "#f1f5f9" }}
            title="缩小"
          >
            −
          </button>
          <span className="w-10 text-center font-mono text-[10.5px] font-semibold">{zoomPct}%</span>
          <button
            type="button"
            onClick={() => {
              const s = Math.min(2.4, camRef.current.scale * 1.18);
              camRef.current = { ...camRef.current, scale: s };
              setZoomPct(Math.round(s * 100));
            }}
            className="px-1.5 font-bold"
            style={{ color: isLightAtlas ? "#181d27" : "#f1f5f9" }}
            title="放大"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => {
              camRef.current = { x: 0, y: 0, scale: 1 };
              setZoomPct(100);
            }}
            className="ml-1 border-l pl-2 text-[10.5px] font-medium"
            style={{
              borderColor: isLightAtlas ? "rgba(24,29,39,0.15)" : "rgba(255,255,255,0.15)",
              color: isLightAtlas ? "#181d27" : "#f1f5f9",
            }}
            title="居中重置"
          >
            ◎ 居中
          </button>
        </div>
      </div>
    </div>
  );
}
