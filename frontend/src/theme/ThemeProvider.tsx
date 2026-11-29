import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import {
  BUILTIN_STYLE_PLUGINS,
  DEFAULT_SKIN_ID,
  loadCustomStylePlugins,
  MAX_CUSTOM_STYLE_PLUGINS,
  parseExternalStylePlugin,
  resolvePluginV3,
  sanitizeCustomCss,
  saveCustomStylePlugins,
  type ComponentVariantMap,
  type LayoutMode,
  type MaterialKind,
  type MotionKind,
  type ThemeV3EngineSpec,
  type UIStylePlugin,
} from "./stylePlugins";

export type ThemeMode = "light" | "dark" | "system";
export type ThemePreset = "glacier" | "iris" | "emerald" | "amber" | "graphite" | "sakura" | "custom";
export type ThemeDensity = "compact" | "comfortable" | "spacious";
export type ThemeRadius = "sharp" | "balanced" | "soft";
export type ThemeShadow = "none" | "subtle" | "elevated";

export interface ThemeV3Overrides {
  material?: MaterialKind;
  layout?: LayoutMode;
  motion?: MotionKind;
  components?: Partial<ComponentVariantMap>;
  lowPerfMode?: boolean;
}

export interface NestiThemeConfig {
  schema: "nesti.fluent.theme/v1" | "nesti.fluent.theme/v3";
  skinId: string;
  mode: ThemeMode;
  preset: ThemePreset;
  customAccent: string;
  density: ThemeDensity;
  radius: ThemeRadius;
  shadow: ThemeShadow;
  /** Theme Studio 3.0 实时覆写层（用户可在任何主题上微调布局/材质/组件形态/动效） */
  overrides?: ThemeV3Overrides;
}

export const DEFAULT_THEME: NestiThemeConfig = {
  schema: "nesti.fluent.theme/v3",
  skinId: DEFAULT_SKIN_ID,
  mode: "light",
  preset: "glacier",
  customAccent: "#3b74e8",
  density: "comfortable",
  radius: "balanced",
  shadow: "subtle",
  overrides: {},
};

export const THEME_PRESETS: {
  id: Exclude<ThemePreset, "custom">;
  name: string;
  desc: string;
  primary: string;
  secondary: string;
}[] = [
  { id: "glacier", name: "Nesti Cobalt", desc: "Nesti 官方钴蓝（默认）", primary: "#3B74E8", secondary: "#7BB8FF" },
  { id: "iris", name: "Iris Purple", desc: "鸢尾蓝紫", primary: "#6D5CE7", secondary: "#A79BFF" },
  { id: "emerald", name: "Emerald Green", desc: "翡翠青绿", primary: "#0F9D75", secondary: "#6EE7B7" },
  { id: "amber", name: "Amber Orange", desc: "琥珀暖橙", primary: "#D97706", secondary: "#FCD34D" },
  { id: "graphite", name: "Graphite", desc: "石墨中性", primary: "#475569", secondary: "#94A3B8" },
  { id: "sakura", name: "Sakura Pink", desc: "樱粉柔调", primary: "#DB4B7D", secondary: "#F9A8D4" },
];

const STORAGE_KEY = "explainlab.nesti.theme.v1";
const CUSTOM_SKIN_STYLE_ID = "nesti-custom-skin-style";
const MAX_HISTORY = 25;

function loadStoredTheme(): NestiThemeConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_THEME;
    const parsed = JSON.parse(raw) as Partial<NestiThemeConfig>;
    return {
      ...DEFAULT_THEME,
      ...parsed,
      skinId: typeof parsed.skinId === "string" && parsed.skinId ? parsed.skinId : DEFAULT_SKIN_ID,
      overrides: parsed.overrides && typeof parsed.overrides === "object" ? parsed.overrides : {},
      schema: "nesti.fluent.theme/v3",
    };
  } catch {
    return DEFAULT_THEME;
  }
}

interface ThemeContextValue {
  config: NestiThemeConfig;
  resolvedTheme: "light" | "dark";
  resolvedV3: ThemeV3EngineSpec;
  lowPerfMode: boolean;
  stylePlugins: UIStylePlugin[];
  activePlugin: UIStylePlugin;
  isPluginLocked: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  setSkin: (skinId: string) => void;
  setV3Override: (patch: ThemeV3Overrides) => void;
  clearV3Overrides: () => void;
  addStylePlugin: (plugin: UIStylePlugin) => void;
  installStylePlugin: (rawJson: string) => { ok: boolean; plugin?: UIStylePlugin };
  removeStylePlugin: (pluginId: string) => void;
  update: (patch: Partial<NestiThemeConfig>) => void;
  reset: () => void;
  importJson: (raw: string) => boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [config, setConfigRaw] = useState<NestiThemeConfig>(() => loadStoredTheme());
  const [history, setHistory] = useState<NestiThemeConfig[]>([]);
  const [future, setFuture] = useState<NestiThemeConfig[]>([]);
  const [customPlugins, setCustomPlugins] = useState<UIStylePlugin[]>(() =>
    loadCustomStylePlugins(),
  );
  const hydratedFromDiskRef = useRef(false);

  // 从后端磁盘 theme_store.json 恢复永久保存的主题与自定义插件（彻底解决端口变化或重启丢失）
  useEffect(() => {
    let cancelled = false;
    void api
      .getThemeStore()
      .then((store) => {
        if (cancelled) return;
        if (Array.isArray(store.customPlugins) && store.customPlugins.length > 0) {
          setCustomPlugins((localPrev) => {
            const mergedMap = new Map<string, UIStylePlugin>();
            for (const p of store.customPlugins) {
              const parsed = parseExternalStylePlugin(JSON.stringify(p));
              if (parsed) mergedMap.set(parsed.id, parsed);
            }
            for (const p of localPrev) {
              mergedMap.set(p.id, p);
            }
            const merged = Array.from(mergedMap.values()).slice(-MAX_CUSTOM_STYLE_PLUGINS);
            saveCustomStylePlugins(merged);
            return merged;
          });
        }
        if (store.config && typeof store.config.skinId === "string" && store.config.skinId) {
          setConfigRaw((prev) => ({
            ...DEFAULT_THEME,
            ...prev,
            ...(store.config as Partial<NestiThemeConfig>),
            schema: "nesti.fluent.theme/v3",
          }));
        }
      })
      .catch(() => {
        // 离线或测试环境无后端时静默回退 localStorage
      })
      .finally(() => {
        hydratedFromDiskRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 每次主题配置或自定义插件变更后，自动同步写入本地磁盘 theme_store.json
  useEffect(() => {
    if (!hydratedFromDiskRef.current) return;
    const timer = window.setTimeout(() => {
      void api
        .saveThemeStore({
          config: config as unknown as Record<string, unknown>,
          customPlugins: customPlugins as unknown as Record<string, unknown>[],
        })
        .catch(() => {
          // ignore network errors
        });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [config, customPlugins]);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );

  const commitConfig = (updater: (prev: NestiThemeConfig) => NestiThemeConfig) => {
    setConfigRaw((prev) => {
      const next = updater(prev);
      setHistory((h) => [...h.slice(-(MAX_HISTORY - 1)), prev]);
      setFuture([]);
      return next;
    });
  };

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);

  const stylePlugins = useMemo(
    () => [...BUILTIN_STYLE_PLUGINS, ...customPlugins],
    [customPlugins],
  );

  const activePlugin = useMemo(
    () => stylePlugins.find((p) => p.id === config.skinId) ?? BUILTIN_STYLE_PLUGINS[0],
    [stylePlugins, config.skinId],
  );

  const isPluginLocked = activePlugin.id !== DEFAULT_SKIN_ID;

  const resolvedTheme: "light" | "dark" = activePlugin.lockedMode
    ? activePlugin.lockedMode
    : config.mode === "system"
      ? systemDark
        ? "dark"
        : "light"
      : config.mode;

  const resolvedV3 = useMemo<ThemeV3EngineSpec>(() => {
    const base = resolvePluginV3(activePlugin);
    const ov = config.overrides ?? {};
    return {
      ...base,
      material: ov.material ?? base.material,
      layout: ov.layout ?? base.layout,
      motion: ov.motion ?? base.motion,
      components: {
        button: ov.components?.button ?? base.components.button,
        card: ov.components?.card ?? base.components.card,
        input: ov.components?.input ?? base.components.input,
        nav: ov.components?.nav ?? base.components.nav,
      },
    };
  }, [activePlugin, config.overrides]);

  const lowPerfMode = Boolean(config.overrides?.lowPerfMode);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-skin", activePlugin.id);
    root.setAttribute("data-theme", resolvedTheme);
    root.setAttribute("data-preset", config.preset);
    root.setAttribute("data-density", config.density);
    root.setAttribute("data-radius", config.radius);
    root.setAttribute("data-shadow", config.shadow);

    // Theme Studio 3.0 引擎属性
    root.setAttribute("data-material", lowPerfMode ? "flat" : resolvedV3.material);
    root.setAttribute("data-layout", resolvedV3.layout);
    root.setAttribute("data-motion", lowPerfMode ? "none" : resolvedV3.motion);
    root.setAttribute("data-btn-variant", resolvedV3.components.button);
    root.setAttribute("data-card-variant", resolvedV3.components.card);
    root.setAttribute("data-input-variant", resolvedV3.components.input);
    root.setAttribute("data-nav-variant", resolvedV3.components.nav);
    root.setAttribute("data-perf-mode", lowPerfMode ? "low" : "auto");

    if (!isPluginLocked && config.preset === "custom" && /^#[0-9a-fA-F]{6}$/.test(config.customAccent)) {
      root.style.setProperty("--nf-accent", config.customAccent);
      root.style.setProperty("--nf-accent-hover", config.customAccent);
      root.style.setProperty("--nf-module-icon", config.customAccent);
      root.style.setProperty("--nf-accent-soft", `${config.customAccent}1f`);
      root.style.setProperty("--nf-accent-border", `${config.customAccent}55`);
    } else {
      ["--nf-accent", "--nf-accent-hover", "--nf-module-icon", "--nf-accent-soft", "--nf-accent-border"].forEach((k) =>
        root.style.removeProperty(k),
      );
    }

    // 动态挂载外部/自定义插件 Token 与清洗后的 CSS（异常安全回退）
    let styleEl = document.getElementById(CUSTOM_SKIN_STYLE_ID) as HTMLStyleElement | null;
    if (!activePlugin.builtin && (activePlugin.tokens || activePlugin.customCss)) {
      try {
        if (!styleEl) {
          styleEl = document.createElement("style");
          styleEl.id = CUSTOM_SKIN_STYLE_ID;
          document.head.appendChild(styleEl);
        }
        const tokenLines = activePlugin.tokens
          ? Object.entries(activePlugin.tokens)
              .filter(([k]) => k.startsWith("--"))
              .map(([k, v]) => `  ${k}: ${v};`)
              .join("\n")
          : "";
        const safeCss = sanitizeCustomCss(activePlugin.customCss);
        styleEl.textContent = `html[data-skin="${activePlugin.id}"] {\n${tokenLines}\n}\n${safeCss}`;
      } catch {
        // 加载异常时自动回退默认主题
        setConfigRaw(DEFAULT_THEME);
      }
    } else if (styleEl) {
      styleEl.remove();
    }

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
      // ignore storage quota errors
    }
  }, [config, resolvedTheme, resolvedV3, lowPerfMode, activePlugin, isPluginLocked]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      config,
      resolvedTheme,
      resolvedV3,
      lowPerfMode,
      stylePlugins,
      activePlugin,
      isPluginLocked,
      canUndo: history.length > 0,
      canRedo: future.length > 0,
      undo: () => {
        if (history.length === 0) return;
        const previous = history[history.length - 1];
        setHistory((h) => h.slice(0, -1));
        setFuture((f) => [config, ...f.slice(0, MAX_HISTORY - 1)]);
        setConfigRaw(previous);
      },
      redo: () => {
        if (future.length === 0) return;
        const next = future[0];
        setFuture((f) => f.slice(1));
        setHistory((h) => [...h.slice(-(MAX_HISTORY - 1)), config]);
        setConfigRaw(next);
      },
      setSkin: (skinId) =>
        commitConfig((prev) => ({
          ...prev,
          skinId,
          // 切换新主题时清空上次手动覆写，保留 lowPerfMode
          overrides: prev.overrides?.lowPerfMode ? { lowPerfMode: true } : {},
        })),
      setV3Override: (patch) =>
        commitConfig((prev) => ({
          ...prev,
          overrides: {
            ...(prev.overrides ?? {}),
            ...patch,
            components: {
              ...(prev.overrides?.components ?? {}),
              ...(patch.components ?? {}),
            },
          },
        })),
      clearV3Overrides: () =>
        commitConfig((prev) => ({
          ...prev,
          overrides: prev.overrides?.lowPerfMode ? { lowPerfMode: true } : {},
        })),
      addStylePlugin: (plugin) => {
        setCustomPlugins((prev) => {
          const next = [...prev.filter((p) => p.id !== plugin.id), plugin].slice(
            -MAX_CUSTOM_STYLE_PLUGINS,
          );
          saveCustomStylePlugins(next);
          return next;
        });
        commitConfig((prev) => ({
          ...prev,
          skinId: plugin.id,
          overrides: prev.overrides?.lowPerfMode ? { lowPerfMode: true } : {},
        }));
      },
      installStylePlugin: (rawJson) => {
        const plugin = parseExternalStylePlugin(rawJson);
        if (!plugin) return { ok: false };
        setCustomPlugins((prev) => {
          const next = [...prev.filter((p) => p.id !== plugin.id), plugin].slice(
            -MAX_CUSTOM_STYLE_PLUGINS,
          );
          saveCustomStylePlugins(next);
          return next;
        });
        commitConfig((prev) => ({
          ...prev,
          skinId: plugin.id,
          overrides: prev.overrides?.lowPerfMode ? { lowPerfMode: true } : {},
        }));
        return { ok: true, plugin };
      },
      removeStylePlugin: (pluginId) => {
        setCustomPlugins((prev) => {
          const next = prev.filter((p) => p.id !== pluginId);
          saveCustomStylePlugins(next);
          return next;
        });
        commitConfig((prev) =>
          prev.skinId === pluginId ? { ...prev, skinId: DEFAULT_SKIN_ID, overrides: {} } : prev,
        );
      },
      update: (patch) => commitConfig((prev) => ({ ...prev, ...patch })),
      reset: () => commitConfig(() => DEFAULT_THEME),
      importJson: (raw) => {
        try {
          const parsed = JSON.parse(raw) as Partial<NestiThemeConfig>;
          if (
            parsed.schema &&
            parsed.schema !== "nesti.fluent.theme/v1" &&
            parsed.schema !== "nesti.fluent.theme/v3"
          ) {
            return false;
          }
          commitConfig(() => ({
            ...DEFAULT_THEME,
            ...parsed,
            schema: "nesti.fluent.theme/v3",
          }));
          return true;
        } catch {
          return false;
        }
      },
    }),
    [config, resolvedTheme, resolvedV3, lowPerfMode, stylePlugins, activePlugin, isPluginLocked, history, future],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useNestiTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      config: DEFAULT_THEME,
      resolvedTheme: "light",
      resolvedV3: resolvePluginV3(BUILTIN_STYLE_PLUGINS[0]),
      lowPerfMode: false,
      stylePlugins: BUILTIN_STYLE_PLUGINS,
      activePlugin: BUILTIN_STYLE_PLUGINS[0],
      isPluginLocked: false,
      canUndo: false,
      canRedo: false,
      undo: () => {},
      redo: () => {},
      setSkin: () => {},
      setV3Override: () => {},
      clearV3Overrides: () => {},
      addStylePlugin: () => {},
      installStylePlugin: () => ({ ok: false }),
      removeStylePlugin: () => {},
      update: () => {},
      reset: () => {},
      importJson: () => false,
    };
  }
  return ctx;
}
