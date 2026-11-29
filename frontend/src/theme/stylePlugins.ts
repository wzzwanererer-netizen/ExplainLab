/**
 * Nesti UI Theme Engine V3 — Style Plugin Registry & Schema V3
 *
 * - 向后 100% 兼容 nesti.style.plugin/v1，全面升级至 nesti.style.plugin/v3
 * - 四大核心设计维度：
 *   1. Material Engine (8 种真实材质：flat / liquid-glass / frosted / brushed-metal / soft-clay / paper / crt / matte)
 *   2. Component Variant Engine (6 套组件几何形态：fluent / glass / industrial / terminal / clay / editorial)
 *   3. Layout Engine (4 种外壳布局：classic / topnav / floating / immersive)
 *   4. Motion Engine (4 档动效：crisp / spring / cinematic / none)
 * - 安全护栏：50 套软上限、CSS 注入白名单清洗、加载异常自动回滚默认主题。
 */

export type StyleFontMood = "sans" | "serif" | "mono";
export type StyleCanvasTexture = "none" | "grid" | "dots" | "aurora";
export type StyleCornerStyle = "sharp" | "balanced" | "soft";

export type MaterialKind =
  | "flat"
  | "liquid-glass"
  | "frosted"
  | "brushed-metal"
  | "soft-clay"
  | "paper"
  | "crt"
  | "matte";

export type ComponentVariant =
  | "fluent"
  | "glass"
  | "industrial"
  | "terminal"
  | "clay"
  | "editorial";

export type LayoutMode = "classic" | "topnav" | "floating" | "immersive";
export type MotionKind = "crisp" | "spring" | "cinematic" | "none";

export interface ComponentVariantMap {
  button: ComponentVariant;
  card: ComponentVariant;
  input: ComponentVariant;
  nav: ComponentVariant;
}

export interface ThemeV3EngineSpec {
  material: MaterialKind;
  layout: LayoutMode;
  motion: MotionKind;
  components: ComponentVariantMap;
  fontMood: StyleFontMood;
  texture: StyleCanvasTexture;
  cornerStyle: StyleCornerStyle;
}

export interface StylePluginPreview {
  windowBg: string;
  sidebarBg: string;
  canvasBg: string;
  cardBg: string;
  accent: string;
  secondary: string;
  text: string;
  border: string;
}

export interface UIStylePlugin {
  schema?: "nesti.style.plugin/v1" | "nesti.style.plugin/v3";
  id: string;
  name: string;
  englishName: string;
  description: string;
  author: string;
  version: string;
  builtin?: boolean;
  lockedMode: "light" | "dark" | null;
  tags: string[];
  preview: StylePluginPreview;
  /** Theme Studio 3.0 声明式引擎配置（材质 / 布局 / 组件变体 / 动效） */
  v3?: ThemeV3EngineSpec;
  /** 覆写的 CSS 变量表 */
  tokens?: Record<string, string>;
  /** 经过安全清洗的附加样式 */
  customCss?: string;
}

export interface StyleBuilderDraft {
  name: string;
  englishName?: string;
  description?: string;
  author?: string;
  mode: "light" | "dark";
  canvasBg: string;
  cardBg: string;
  accent: string;
  secondary: string;
  fontMood: StyleFontMood;
  texture: StyleCanvasTexture;
  cornerStyle: StyleCornerStyle;
  material?: MaterialKind;
  layout?: LayoutMode;
  motion?: MotionKind;
  components?: Partial<ComponentVariantMap>;
}

export const DEFAULT_SKIN_ID = "nesti-fluent";
export const MAX_CUSTOM_STYLE_PLUGINS = 50;

export const VALID_MATERIALS: MaterialKind[] = [
  "flat",
  "liquid-glass",
  "frosted",
  "brushed-metal",
  "soft-clay",
  "paper",
  "crt",
  "matte",
];

export const VALID_VARIANTS: ComponentVariant[] = [
  "fluent",
  "glass",
  "industrial",
  "terminal",
  "clay",
  "editorial",
];

export const VALID_LAYOUTS: LayoutMode[] = [
  "classic",
  "topnav",
  "floating",
  "immersive",
];

export const VALID_MOTIONS: MotionKind[] = ["crisp", "spring", "cinematic", "none"];

export const DEFAULT_V3_SPEC: ThemeV3EngineSpec = {
  material: "flat",
  layout: "classic",
  motion: "crisp",
  components: {
    button: "fluent",
    card: "fluent",
    input: "fluent",
    nav: "fluent",
  },
  fontMood: "sans",
  texture: "none",
  cornerStyle: "balanced",
};

export function resolvePluginV3(plugin: UIStylePlugin): ThemeV3EngineSpec {
  const base = plugin.v3;
  if (!base) return DEFAULT_V3_SPEC;
  return {
    material: VALID_MATERIALS.includes(base.material) ? base.material : "flat",
    layout: VALID_LAYOUTS.includes(base.layout) ? base.layout : "classic",
    motion: VALID_MOTIONS.includes(base.motion) ? base.motion : "crisp",
    components: {
      button: VALID_VARIANTS.includes(base.components?.button) ? base.components.button : "fluent",
      card: VALID_VARIANTS.includes(base.components?.card) ? base.components.card : "fluent",
      input: VALID_VARIANTS.includes(base.components?.input) ? base.components.input : "fluent",
      nav: VALID_VARIANTS.includes(base.components?.nav) ? base.components.nav : "fluent",
    },
    fontMood:
      base.fontMood === "serif" || base.fontMood === "mono" || base.fontMood === "sans"
        ? base.fontMood
        : "sans",
    texture:
      base.texture === "grid" ||
      base.texture === "dots" ||
      base.texture === "aurora" ||
      base.texture === "none"
        ? base.texture
        : "none",
    cornerStyle:
      base.cornerStyle === "sharp" ||
      base.cornerStyle === "soft" ||
      base.cornerStyle === "balanced"
        ? base.cornerStyle
        : "balanced",
  };
}

/** 安全清洗自定义 CSS：拦截 JS 注入、远程资源加载与恶意表达式 */
export function sanitizeCustomCss(raw?: string): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.slice(0, 12000);
  const blocked =
    /(<\s*script|javascript:|vbscript:|expression\s*\(|@import\b|behavior\s*:|-moz-binding|url\s*\(\s*["']?\s*(?:https?:|\/\/|ftp:))/i;
  if (blocked.test(trimmed)) {
    return "";
  }
  return trimmed;
}

export const BUILTIN_STYLE_PLUGINS: UIStylePlugin[] = [
  {
    schema: "nesti.style.plugin/v3",
    id: "nesti-fluent",
    name: "Nesti Fluent 官方默认",
    englishName: "Nesti Fluent 2.0",
    description:
      "冰雾瓷白与钴蓝呼吸感，支持自由切换浅/深色模式、六套官方配色与自定义强调色。",
    author: "Nesti Official",
    version: "3.0.0",
    builtin: true,
    lockedMode: null,
    tags: ["官方默认", "经典布局", "现代极简"],
    v3: {
      material: "flat",
      layout: "classic",
      motion: "crisp",
      components: { button: "fluent", card: "fluent", input: "fluent", nav: "fluent" },
      fontMood: "sans",
      texture: "none",
      cornerStyle: "balanced",
    },
    preview: {
      windowBg: "#edf3fc",
      sidebarBg: "#eef4fd",
      canvasBg: "#fafbfd",
      cardBg: "#ffffff",
      accent: "#3b74e8",
      secondary: "#7bb8ff",
      text: "#1e2433",
      border: "rgba(30,36,51,0.12)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "liquid-glass",
    name: "液态玻璃",
    englishName: "Liquid Glass OS",
    description:
      "悬浮玻璃岛布局叠加高折射液态玻璃材质、镜面高光描边与电影级缓入动效，苹果级通透质感。",
    author: "Nesti Studio 3.0",
    version: "3.0.0",
    builtin: true,
    lockedMode: "light",
    tags: ["悬浮岛布局", "液态玻璃", "V3 标杆"],
    v3: {
      material: "liquid-glass",
      layout: "floating",
      motion: "cinematic",
      components: { button: "glass", card: "glass", input: "glass", nav: "glass" },
      fontMood: "sans",
      texture: "aurora",
      cornerStyle: "soft",
    },
    preview: {
      windowBg: "#dce9fb",
      sidebarBg: "rgba(255,255,255,0.62)",
      canvasBg: "#eef5ff",
      cardBg: "rgba(255,255,255,0.74)",
      accent: "#0071e3",
      secondary: "#5ac8fa",
      text: "#111827",
      border: "rgba(255,255,255,0.68)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "crimson-protocol",
    name: "赤色协议",
    englishName: "Crimson Command",
    description:
      "顶部指挥栏全宽布局 + 拉丝暗钛金属材质 + 机械切角按钮，科幻战术指挥中心视觉语言。",
    author: "Nesti Studio 3.0",
    version: "3.0.0",
    builtin: true,
    lockedMode: "dark",
    tags: ["顶部导航", "工业切角", "V3 标杆"],
    v3: {
      material: "brushed-metal",
      layout: "topnav",
      motion: "crisp",
      components: { button: "industrial", card: "industrial", input: "terminal", nav: "industrial" },
      fontMood: "mono",
      texture: "grid",
      cornerStyle: "sharp",
    },
    preview: {
      windowBg: "#0b090b",
      sidebarBg: "#120d10",
      canvasBg: "#110c0e",
      cardBg: "#1b1216",
      accent: "#ef4444",
      secondary: "#f97316",
      text: "#f8eeee",
      border: "rgba(239,68,68,0.34)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "kyoto-paper",
    name: "京都物语",
    englishName: "Kyoto Washi",
    description:
      "沉浸窄栏阅读布局 + 宣纸纹理材质 + 古典双线装帧组件，原木与和纸的静谧东方书房。",
    author: "Nesti Studio 3.0",
    version: "3.0.0",
    builtin: true,
    lockedMode: "light",
    tags: ["沉浸阅读", "和纸装帧", "V3 标杆"],
    v3: {
      material: "paper",
      layout: "immersive",
      motion: "cinematic",
      components: { button: "editorial", card: "editorial", input: "editorial", nav: "editorial" },
      fontMood: "serif",
      texture: "dots",
      cornerStyle: "sharp",
    },
    preview: {
      windowBg: "#ebe4d6",
      sidebarBg: "#e6dece",
      canvasBg: "#f6f1e6",
      cardBg: "#fcf9f2",
      accent: "#9e3b2e",
      secondary: "#6b7b57",
      text: "#231f1a",
      border: "rgba(62,49,33,0.22)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "xiaoke-study",
    name: "小克的私人藏书馆",
    englishName: "Claude's Orange Atelier",
    description:
      "维多利亚暖橘金与墨黑缎带点缀，羊皮纸书页质感搭配古典衬线排版与装帧卡片。",
    author: "Nesti Studio 3.0",
    version: "3.0.0",
    builtin: true,
    lockedMode: "light",
    tags: ["小克专属", "羊皮装帧", "V3 标杆"],
    v3: {
      material: "paper",
      layout: "classic",
      motion: "cinematic",
      components: { button: "editorial", card: "editorial", input: "editorial", nav: "editorial" },
      fontMood: "serif",
      texture: "dots",
      cornerStyle: "balanced",
    },
    preview: {
      windowBg: "#efe4d4",
      sidebarBg: "#f3e9da",
      canvasBg: "#faf4ea",
      cardBg: "#fffdf8",
      accent: "#d9532f",
      secondary: "#c88a2b",
      text: "#241914",
      border: "rgba(180,98,42,0.24)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "feiyu-cafe",
    name: "大肥鱼的海底咖啡馆",
    englishName: "DeepSea Clay Café",
    description:
      "悬浮岛布局 + 软陶 Q 弹立体质感 + 海洋蓝白气泡配色，搭配弹簧回弹交互手感。",
    author: "Nesti Studio 3.0",
    version: "3.0.0",
    builtin: true,
    lockedMode: "light",
    tags: ["大肥鱼专属", "软陶 Q 弹", "V3 标杆"],
    v3: {
      material: "soft-clay",
      layout: "floating",
      motion: "spring",
      components: { button: "clay", card: "clay", input: "clay", nav: "clay" },
      fontMood: "sans",
      texture: "aurora",
      cornerStyle: "soft",
    },
    preview: {
      windowBg: "#d8ebff",
      sidebarBg: "#e6f3ff",
      canvasBg: "#edf6ff",
      cardBg: "#ffffff",
      accent: "#2563eb",
      secondary: "#38bdf8",
      text: "#15253d",
      border: "rgba(37,99,235,0.18)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "cyber-neon",
    name: "未来赛博",
    englishName: "Cybernetic Terminal",
    description:
      "深空黑曜底色叠加 CRT 荧光扫描线与坐标网格、霓虹青与品红双色辉光、锐利切角与终端等宽质感。",
    author: "Nesti Style Lab",
    version: "3.0.0",
    builtin: true,
    lockedMode: "dark",
    tags: ["赛博朋克", "CRT 终端", "深色专属"],
    v3: {
      material: "crt",
      layout: "classic",
      motion: "crisp",
      components: { button: "terminal", card: "industrial", input: "terminal", nav: "terminal" },
      fontMood: "mono",
      texture: "grid",
      cornerStyle: "sharp",
    },
    preview: {
      windowBg: "#050814",
      sidebarBg: "#080e20",
      canvasBg: "#070c1a",
      cardBg: "#0d162c",
      accent: "#00e5ff",
      secondary: "#ff2e93",
      text: "#e6f7ff",
      border: "rgba(0,229,255,0.28)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "vintage-library",
    name: "复古图书馆",
    englishName: "Classical Library",
    description:
      "温润羊皮书页底色、胡桃木侧栏、勃艮第酒红与烫金古铜点缀，搭配经典衬线书卷排版。",
    author: "Nesti Style Lab",
    version: "3.0.0",
    builtin: true,
    lockedMode: "light",
    tags: ["书卷典藏", "羊皮护眼", "复古衬线"],
    v3: {
      material: "paper",
      layout: "classic",
      motion: "cinematic",
      components: { button: "editorial", card: "editorial", input: "editorial", nav: "editorial" },
      fontMood: "serif",
      texture: "dots",
      cornerStyle: "balanced",
    },
    preview: {
      windowBg: "#e6dac4",
      sidebarBg: "#e9dec9",
      canvasBg: "#f5efe2",
      cardBg: "#fbf7ef",
      accent: "#8c3228",
      secondary: "#b38236",
      text: "#2b2118",
      border: "rgba(92,68,42,0.22)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "eink-zen",
    name: "极简墨水屏",
    englishName: "E-Ink Zen",
    description:
      "Kindle / reMarkable 电子纸质感，微暖宣纸白与纯炭黑高对比，零阴影零动效专注长文阅读。",
    author: "Nesti Style Lab",
    version: "3.0.0",
    builtin: true,
    lockedMode: "light",
    tags: ["电子纸", "零动效阅读", "极简黑白"],
    v3: {
      material: "paper",
      layout: "immersive",
      motion: "none",
      components: { button: "terminal", card: "editorial", input: "terminal", nav: "editorial" },
      fontMood: "serif",
      texture: "none",
      cornerStyle: "sharp",
    },
    preview: {
      windowBg: "#f2f1ec",
      sidebarBg: "#f4f3ee",
      canvasBg: "#faf9f5",
      cardBg: "#ffffff",
      accent: "#181817",
      secondary: "#6b6a65",
      text: "#141413",
      border: "rgba(20,20,19,0.24)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "nordic-matcha",
    name: "森系护眼",
    englishName: "Nordic Matcha",
    description:
      "低饱和鼠尾草绿与哑光松林色调，柔和圆角极低视觉疲劳，专为长时间深度工作与护眼打造。",
    author: "Nesti Style Lab",
    version: "3.0.0",
    builtin: true,
    lockedMode: "light",
    tags: ["护眼首选", "哑光森系", "低饱和"],
    v3: {
      material: "matte",
      layout: "classic",
      motion: "crisp",
      components: { button: "fluent", card: "fluent", input: "fluent", nav: "fluent" },
      fontMood: "sans",
      texture: "none",
      cornerStyle: "soft",
    },
    preview: {
      windowBg: "#e3ece4",
      sidebarBg: "#e7efe8",
      canvasBg: "#f2f6f2",
      cardBg: "#fafcfa",
      accent: "#2c6b54",
      secondary: "#6ea388",
      text: "#1c2b24",
      border: "rgba(44,107,84,0.18)",
    },
  },
  {
    schema: "nesti.style.plugin/v3",
    id: "noir-gold",
    name: "爵士黑金",
    englishName: "Noir Gold Atelier",
    description:
      "暖炭黑拉丝金属底搭配哑光香槟金与优雅衬线标题，克制沉稳、夜间不刺眼的高级工作室氛围。",
    author: "Nesti Style Lab",
    version: "3.0.0",
    builtin: true,
    lockedMode: "dark",
    tags: ["夜间创作", "拉丝黑金", "温暖深色"],
    v3: {
      material: "brushed-metal",
      layout: "classic",
      motion: "cinematic",
      components: { button: "editorial", card: "editorial", input: "editorial", nav: "editorial" },
      fontMood: "serif",
      texture: "aurora",
      cornerStyle: "balanced",
    },
    preview: {
      windowBg: "#0f0e0c",
      sidebarBg: "#141210",
      canvasBg: "#131210",
      cardBg: "#1c1a17",
      accent: "#d4a853",
      secondary: "#a47a32",
      text: "#f3ece0",
      border: "rgba(212,168,83,0.24)",
    },
  },
];

const CUSTOM_PLUGINS_STORAGE_KEY = "explainlab.nesti.stylePlugins.v1";

function normalizeHex(hex: string, fallback: string): string {
  const s = (hex || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = normalizeHex(hex, "#3b74e8").slice(1);
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function mixHex(a: string, b: string, weightB: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const w = Math.max(0, Math.min(1, weightB));
  const r = Math.round(r1 * (1 - w) + r2 * w);
  const g = Math.round(g1 * (1 - w) + g2 * w);
  const bl = Math.round(b1 * (1 - w) + b2 * w);
  return `#${[r, g, bl].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function colorLuma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function isColorLight(hex: string): boolean {
  return colorLuma(hex) > 150;
}

/** 保证强调色在卡片底色上有足够可读对比度（避免浅蓝字落在浅灰蓝底上糊成一片） */
function ensureAccentContrast(accent: string, cardBg: string): string {
  const aLuma = colorLuma(accent);
  const cLuma = colorLuma(cardBg);
  if (Math.abs(aLuma - cLuma) >= 58) return accent;
  return isColorLight(cardBg) ? mixHex(accent, "#0b1220", 0.38) : mixHex(accent, "#ffffff", 0.35);
}

function defaultVariantForMaterial(material: MaterialKind): ComponentVariant {
  switch (material) {
    case "liquid-glass":
    case "frosted":
      return "glass";
    case "brushed-metal":
      return "industrial";
    case "crt":
      return "terminal";
    case "soft-clay":
      return "clay";
    case "paper":
      return "editorial";
    default:
      return "fluent";
  }
}

/** 保证画布底色与卡片底色同极性（同深或同浅），彻底杜绝任意页面出现黑底黑字或白底白字 */
function harmonizeCardBg(canvasBg: string, cardBg: string, isDark: boolean): string {
  const cardLight = isColorLight(cardBg);
  if (isDark && cardLight) {
    return mixHex(canvasBg, "#ffffff", 0.08);
  }
  if (!isDark && !cardLight) {
    return mixHex(canvasBg, "#ffffff", 0.72);
  }
  return cardBg;
}

/** 将可视化风格制作器或 AI 生成的 V3 草稿，自动编译为完整的 UIStylePlugin 插件对象 */
export function buildStylePluginFromDraft(
  draft: StyleBuilderDraft,
  existingId?: string,
): UIStylePlugin {
  const isDark = draft.mode === "dark";
  const rawCanvasBg = normalizeHex(draft.canvasBg, isDark ? "#0d111a" : "#f7f8fb");
  const canvasBg =
    isDark && isColorLight(rawCanvasBg)
      ? "#111622"
      : !isDark && !isColorLight(rawCanvasBg)
        ? "#f6f7fa"
        : rawCanvasBg;
  const rawCardBg = normalizeHex(draft.cardBg, isDark ? "#151b29" : "#ffffff");
  const cardBg = harmonizeCardBg(canvasBg, rawCardBg, isDark);
  const rawAccent = normalizeHex(draft.accent, isDark ? "#5b91ff" : "#3b74e8");
  const accent = ensureAccentContrast(rawAccent, cardBg);
  const secondary = normalizeHex(
    draft.secondary,
    mixHex(accent, isDark ? "#ffffff" : "#94a3b8", 0.35),
  );

  const material: MaterialKind =
    draft.material && VALID_MATERIALS.includes(draft.material) ? draft.material : "flat";
  const layout: LayoutMode =
    draft.layout && VALID_LAYOUTS.includes(draft.layout) ? draft.layout : "classic";
  const motion: MotionKind =
    draft.motion && VALID_MOTIONS.includes(draft.motion) ? draft.motion : "crisp";
  const fallbackVar = defaultVariantForMaterial(material);
  const components: ComponentVariantMap = {
    button:
      draft.components?.button && VALID_VARIANTS.includes(draft.components.button)
        ? draft.components.button
        : fallbackVar,
    card:
      draft.components?.card && VALID_VARIANTS.includes(draft.components.card)
        ? draft.components.card
        : fallbackVar,
    input:
      draft.components?.input && VALID_VARIANTS.includes(draft.components.input)
        ? draft.components.input
        : fallbackVar,
    nav:
      draft.components?.nav && VALID_VARIANTS.includes(draft.components.nav)
        ? draft.components.nav
        : fallbackVar,
  };

  const windowBg = mixHex(canvasBg, isDark ? "#000000" : accent, isDark ? 0.24 : 0.08);
  const sidebarBg = mixHex(canvasBg, isDark ? "#000000" : accent, isDark ? 0.14 : 0.06);

  // 关键对比度保底：文字与次级表面色必须按卡片真实亮度(cardBg)计算，
  // 防止「深色画布 + 浅色卡片（如二西莫夫装甲白）」出现白底白字！
  const surfaceIsLight = isColorLight(cardBg);
  const subtleBg = surfaceIsLight
    ? mixHex(cardBg, "#000000", 0.06)
    : mixHex(cardBg, "#ffffff", 0.07);
  const hoverBg = mixHex(cardBg, accent, surfaceIsLight ? 0.11 : 0.16);
  const activeBg = mixHex(cardBg, accent, surfaceIsLight ? 0.18 : 0.24);

  const textPrimary = surfaceIsLight ? "#181d27" : "#eef3fb";
  const textSecondary = surfaceIsLight ? "#4a5568" : "#a5b4cb";
  const textMuted = surfaceIsLight ? "#6b778c" : "#8092ab";
  const textOnAccent = colorLuma(accent) > 142 ? "#111622" : "#ffffff";

  // 画布层（顶栏/侧栏/状态栏）文字色按 canvasBg 真实亮度独立计算，彻底杜绝深色顶栏黑字！
  const canvasIsLight = isColorLight(canvasBg);
  const canvasTextPrimary = canvasIsLight ? "#181d27" : "#eef3fb";
  const canvasTextSecondary = canvasIsLight ? "#4a5568" : "#a5b4cb";
  const canvasTextMuted = canvasIsLight ? "#6b778c" : "#8092ab";

  const [ar, ag, ab] = hexToRgb(accent);
  const [cr, cg, cb] = hexToRgb(cardBg);
  const borderSubtle = surfaceIsLight ? `rgba(24,29,39,0.12)` : `rgba(${ar},${ag},${ab},0.18)`;
  const borderDefault = surfaceIsLight ? `rgba(24,29,39,0.20)` : `rgba(${ar},${ag},${ab},0.30)`;
  const borderStrong = surfaceIsLight ? `rgba(${ar},${ag},${ab},0.48)` : `rgba(${ar},${ag},${ab},0.50)`;

  const fontStack =
    draft.fontMood === "serif"
      ? '"Georgia", "Songti SC", "STSong", "Noto Serif SC", "Microsoft YaHei UI", serif'
      : draft.fontMood === "mono"
        ? '"Cascadia Code", "JetBrains Mono", "Segoe UI", "Microsoft YaHei UI", monospace'
        : '"Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif';

  const radius =
    draft.cornerStyle === "sharp"
      ? { xs: "2px", sm: "3px", md: "5px", lg: "7px" }
      : draft.cornerStyle === "soft"
        ? { xs: "8px", sm: "12px", md: "16px", lg: "22px" }
        : { xs: "4px", sm: "7px", md: "10px", lg: "14px" };

  const slug = existingId || `custom-${Date.now().toString(36)}`;
  const [sr, sg, sb] = hexToRgb(secondary);

  let textureCss = "";
  if (draft.texture === "grid") {
    textureCss = `html[data-skin="${slug}"] .nf-workspace-pane { background-image: linear-gradient(rgba(${ar},${ag},${ab},0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(${ar},${ag},${ab},0.06) 1px, transparent 1px); background-size: 28px 28px; }`;
  } else if (draft.texture === "dots") {
    textureCss = `html[data-skin="${slug}"] .nf-workspace-pane { background-image: radial-gradient(rgba(${ar},${ag},${ab},0.12) 1px, transparent 0); background-size: 20px 20px; }`;
  } else if (draft.texture === "aurora") {
    textureCss = `html[data-skin="${slug}"] .nf-workspace-pane { background-image: radial-gradient(ellipse 65% 50% at 15% 0%, rgba(${ar},${ag},${ab},0.12) 0%, transparent 60%), radial-gradient(ellipse 55% 45% at 95% 100%, rgba(${sr},${sg},${sb},0.11) 0%, transparent 60%); }`;
  }

  const surfaceBgToken =
    material === "liquid-glass"
      ? `rgba(${cr},${cg},${cb},${isDark ? 0.58 : 0.68})`
      : material === "frosted"
        ? `rgba(${cr},${cg},${cb},${isDark ? 0.72 : 0.78})`
        : cardBg;

  const tokens: Record<string, string> = {
    "--nf-brand-primary": accent,
    "--nf-brand-glacier": secondary,
    "--nf-bg-window": windowBg,
    "--nf-mica-window": `linear-gradient(145deg, ${windowBg} 0%, ${sidebarBg} 55%, ${windowBg} 100%)`,
    "--nf-bg-canvas": canvasBg,
    "--nf-bg-surface": surfaceBgToken,
    "--nf-bg-surface-subtle": subtleBg,
    "--nf-bg-surface-hover": hoverBg,
    "--nf-bg-surface-active": activeBg,
    "--nf-bg-glass": surfaceIsLight ? `rgba(${cr},${cg},${cb},0.88)` : `rgba(${cr},${cg},${cb},0.82)`,
    "--nf-text-primary": textPrimary,
    "--nf-text-secondary": textSecondary,
    "--nf-text-muted": textMuted,
    "--nf-text-on-accent": textOnAccent,
    "--nf-canvas-text-primary": canvasTextPrimary,
    "--nf-canvas-text-secondary": canvasTextSecondary,
    "--nf-canvas-text-muted": canvasTextMuted,
    "--nf-border-subtle": borderSubtle,
    "--nf-border-default": borderDefault,
    "--nf-border-strong": borderStrong,
    "--nf-accent": `${accent} !important`,
    "--nf-accent-hover": `${mixHex(accent, isDark ? "#ffffff" : "#000000", 0.14)} !important`,
    "--nf-accent-secondary": secondary,
    "--nf-accent-soft": `rgba(${ar},${ag},${ab},${isDark ? 0.18 : 0.11}) !important`,
    "--nf-accent-subtle": `rgba(${ar},${ag},${ab},${isDark ? 0.10 : 0.06})`,
    "--nf-accent-border": `rgba(${ar},${ag},${ab},${isDark ? 0.42 : 0.30}) !important`,
    "--nf-module-icon": `${accent} !important`,
    "--nf-radius-xs": radius.xs,
    "--nf-radius-sm": radius.sm,
    "--nf-radius-md": radius.md,
    "--nf-radius-lg": radius.lg,
    "--nf-font-sans": fontStack,
    "--nf-font-display": fontStack,
    "--nf-graph-grid": isDark ? `rgba(${ar},${ag},${ab},0.16)` : `rgba(30,36,51,0.10)`,
    "--nf-graph-edge-depends": accent,
    "--nf-graph-edge-refines": secondary,
    "--nesti-accent": accent,
    "--nesti-surface-0": canvasBg,
    "--nesti-surface-1": surfaceBgToken,
    "--nesti-surface-2": subtleBg,
    "--nesti-surface-hover": hoverBg,
    "--nesti-border-subtle": borderSubtle,
    "--nesti-border-strong": borderDefault,
    "--nesti-text-primary": textPrimary,
    "--nesti-text-secondary": textSecondary,
    "--nesti-text-tertiary": textMuted,
  };

  return {
    schema: "nesti.style.plugin/v3",
    id: slug,
    name: (draft.name || "我的自定义风格").trim().slice(0, 36),
    englishName: (draft.englishName || "Custom Studio V3").trim().slice(0, 48),
    description:
      (draft.description || "通过 Theme Studio 3.0 定制生成的专属界面主题。").trim().slice(0, 140),
    author: (draft.author || "My Studio").trim().slice(0, 28),
    version: "3.0.0",
    builtin: false,
    lockedMode: draft.mode,
    tags: [
      draft.mode === "dark" ? "深色" : "浅色",
      material,
      layout,
    ],
    v3: {
      material,
      layout,
      motion,
      components,
      fontMood: draft.fontMood,
      texture: draft.texture,
      cornerStyle: draft.cornerStyle,
    },
    preview: {
      windowBg,
      sidebarBg,
      canvasBg,
      cardBg,
      accent,
      secondary,
      text: textPrimary,
      border: borderDefault,
    },
    tokens,
    customCss: sanitizeCustomCss(textureCss),
  };
}

/** 从任意已有插件提取可编辑草稿（用于局部修改或克隆微调） */
export function pluginToDraft(plugin: UIStylePlugin): StyleBuilderDraft {
  const v3 = resolvePluginV3(plugin);
  return {
    name: plugin.builtin ? `${plugin.name} · 改` : plugin.name,
    englishName: plugin.englishName,
    description: plugin.description,
    author: plugin.builtin ? "My Studio" : plugin.author,
    mode: plugin.lockedMode ?? "light",
    canvasBg: normalizeHex(plugin.preview.canvasBg, "#f7f8fb"),
    cardBg: normalizeHex(plugin.preview.cardBg, "#ffffff"),
    accent: normalizeHex(plugin.preview.accent, "#3b74e8"),
    secondary: normalizeHex(plugin.preview.secondary, "#7bb8ff"),
    fontMood: v3.fontMood,
    texture: v3.texture,
    cornerStyle: v3.cornerStyle,
    material: v3.material,
    layout: v3.layout,
    motion: v3.motion,
    components: { ...v3.components },
  };
}

/** 自动修复已有自定义插件的极性与文字对比度冲突（确保画布/卡片同深或同浅，全站零隐身字） */
export function ensureReadablePluginTokens(plugin: UIStylePlugin): UIStylePlugin {
  if (plugin.builtin || !plugin.tokens) return plugin;
  const rawCardHex = normalizeHex(plugin.preview?.cardBg || plugin.tokens["--nf-bg-surface"] || "", "");
  const rawCanvasHex = normalizeHex(plugin.preview?.canvasBg || plugin.tokens["--nf-bg-canvas"] || "", "");
  const accentHex = normalizeHex(plugin.preview?.accent || "", "");
  if (!rawCardHex || !rawCanvasHex) return plugin;

  const isDark = plugin.lockedMode === "dark" || !isColorLight(rawCanvasHex);
  const canvasHex = isDark && isColorLight(rawCanvasHex) ? "#111622" : !isDark && !isColorLight(rawCanvasHex) ? "#f6f7fa" : rawCanvasHex;
  const cardHex = harmonizeCardBg(canvasHex, rawCardHex, isDark);
  const polarityChanged = cardHex !== rawCardHex || canvasHex !== rawCanvasHex;

  const surfaceIsLight = !isDark;
  const fixedPrimary = surfaceIsLight ? "#181d27" : "#eef3fb";
  const fixedSecondary = surfaceIsLight ? "#4a5568" : "#a5b4cb";
  const fixedMuted = surfaceIsLight ? "#6b778c" : "#8092ab";
  const fixedSubtle = surfaceIsLight
    ? mixHex(cardHex, "#000000", 0.05)
    : mixHex(cardHex, "#ffffff", 0.06);
  const fixedHover = surfaceIsLight
    ? mixHex(cardHex, accentHex || "#3b74e8", 0.1)
    : mixHex(cardHex, accentHex || "#5b91ff", 0.16);
  const [cr, cg, cb] = hexToRgb(cardHex);

  const material = plugin.v3?.material;
  const surfaceBgToken =
    material === "liquid-glass"
      ? `rgba(${cr},${cg},${cb},${isDark ? 0.62 : 0.72})`
      : material === "frosted"
        ? `rgba(${cr},${cg},${cb},${isDark ? 0.76 : 0.82})`
        : cardHex;

  const nextTokens: Record<string, string> = {
    ...plugin.tokens,
    "--nf-canvas-text-primary": fixedPrimary,
    "--nf-canvas-text-secondary": fixedSecondary,
    "--nf-canvas-text-muted": fixedMuted,
  };

  const currentTextHex = normalizeHex(plugin.tokens["--nf-text-primary"] || plugin.preview?.text || "", "");
  if (polarityChanged || !currentTextHex || isColorLight(currentTextHex) === surfaceIsLight) {
    nextTokens["--nf-bg-canvas"] = canvasHex;
    nextTokens["--nf-bg-surface"] = surfaceBgToken;
    nextTokens["--nf-bg-surface-subtle"] = fixedSubtle;
    nextTokens["--nf-bg-surface-hover"] = fixedHover;
    nextTokens["--nf-bg-glass"] = `rgba(${cr},${cg},${cb},${surfaceIsLight ? 0.88 : 0.84})`;
    nextTokens["--nf-text-primary"] = fixedPrimary;
    nextTokens["--nf-text-secondary"] = fixedSecondary;
    nextTokens["--nf-text-muted"] = fixedMuted;
    nextTokens["--nesti-surface-0"] = canvasHex;
    nextTokens["--nesti-surface-1"] = surfaceBgToken;
    nextTokens["--nesti-surface-2"] = fixedSubtle;
    nextTokens["--nesti-surface-hover"] = fixedHover;
    nextTokens["--nesti-text-primary"] = fixedPrimary;
    nextTokens["--nesti-text-secondary"] = fixedSecondary;
    nextTokens["--nesti-text-tertiary"] = fixedMuted;
  }

  if (accentHex) {
    const safeAccent = ensureAccentContrast(accentHex, cardHex);
    nextTokens["--nf-accent"] = `${safeAccent} !important`;
    nextTokens["--nf-module-icon"] = `${safeAccent} !important`;
    nextTokens["--nf-text-on-accent"] = colorLuma(safeAccent) > 142 ? "#111622" : "#ffffff";
  }

  return {
    ...plugin,
    preview: {
      ...plugin.preview,
      canvasBg: canvasHex,
      cardBg: cardHex,
      text: nextTokens["--nf-text-primary"] || plugin.preview.text,
    },
    tokens: nextTokens,
  };
}

export function loadCustomStylePlugins(): UIStylePlugin[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_PLUGINS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (p): p is UIStylePlugin =>
          Boolean(p) &&
          typeof p.id === "string" &&
          typeof p.name === "string" &&
          Boolean(p.preview),
      )
      .slice(0, MAX_CUSTOM_STYLE_PLUGINS)
      .map((p) =>
        ensureReadablePluginTokens({
          ...p,
          customCss: sanitizeCustomCss(p.customCss),
          v3: resolvePluginV3(p),
        }),
      );
  } catch {
    return [];
  }
}

export function saveCustomStylePlugins(plugins: UIStylePlugin[]): void {
  try {
    const capped = plugins.slice(-MAX_CUSTOM_STYLE_PLUGINS);
    window.localStorage.setItem(CUSTOM_PLUGINS_STORAGE_KEY, JSON.stringify(capped));
  } catch {
    // ignore quota errors
  }
}

export function parseExternalStylePlugin(raw: string): UIStylePlugin | null {
  try {
    if (raw.length > 5 * 1024 * 1024) return null; // 5MB 安全上限
    const parsed = JSON.parse(raw) as Partial<UIStylePlugin>;
    if (
      parsed.schema &&
      parsed.schema !== "nesti.style.plugin/v1" &&
      parsed.schema !== "nesti.style.plugin/v3"
    ) {
      return null;
    }
    if (!parsed.id || !/^[a-z0-9][a-z0-9-_]{1,40}$/i.test(parsed.id)) return null;
    if (BUILTIN_STYLE_PLUGINS.some((b) => b.id === parsed.id)) return null;
    if (!parsed.name || typeof parsed.name !== "string") return null;

    const accent = parsed.preview?.accent || parsed.tokens?.["--nf-accent"] || "#3b74e8";
    const canvasBg = parsed.preview?.canvasBg || parsed.tokens?.["--nf-bg-canvas"] || "#111827";
    const cardBg = parsed.preview?.cardBg || parsed.tokens?.["--nf-bg-surface"] || "#1f2937";
    const text = parsed.preview?.text || parsed.tokens?.["--nf-text-primary"] || "#f8fafc";

    const safeTokens: Record<string, string> | undefined =
      parsed.tokens && typeof parsed.tokens === "object"
        ? Object.fromEntries(
            Object.entries(parsed.tokens).filter(
              ([k, v]) =>
                k.startsWith("--") &&
                typeof v === "string" &&
                !/javascript:|expression\(|url\s*\(\s*["']?\s*https?:/i.test(v),
            ),
          )
        : undefined;

    const base: UIStylePlugin = {
      schema: "nesti.style.plugin/v3",
      id: parsed.id,
      name: parsed.name.slice(0, 40),
      englishName: (parsed.englishName || parsed.id).slice(0, 48),
      description: (parsed.description || "外部导入的自定义 UI 风格插件").slice(0, 140),
      author: (parsed.author || "Community").slice(0, 32),
      version: (parsed.version || "3.0.0").slice(0, 16),
      builtin: false,
      lockedMode: parsed.lockedMode === "light" || parsed.lockedMode === "dark" ? parsed.lockedMode : "dark",
      tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 4).map(String) : ["自定义插件"],
      v3: parsed.v3,
      preview: {
        windowBg: parsed.preview?.windowBg || canvasBg,
        sidebarBg: parsed.preview?.sidebarBg || canvasBg,
        canvasBg,
        cardBg,
        accent,
        secondary: parsed.preview?.secondary || accent,
        text,
        border: parsed.preview?.border || "rgba(148,163,184,0.25)",
      },
      tokens: safeTokens,
      customCss: sanitizeCustomCss(parsed.customCss),
    };
    return ensureReadablePluginTokens({ ...base, v3: resolvePluginV3(base) });
  } catch {
    return null;
  }
}
