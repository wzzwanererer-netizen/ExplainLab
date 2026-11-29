import { useMemo, useState } from "react";
import { api } from "../api/client";
import {
  THEME_PRESETS,
  useNestiTheme,
  type ThemeDensity,
  type ThemeMode,
  type ThemeRadius,
  type ThemeShadow,
} from "../theme/ThemeProvider";
import {
  buildStylePluginFromDraft,
  MAX_CUSTOM_STYLE_PLUGINS,
  pluginToDraft,
  type ComponentVariant,
  type LayoutMode,
  type MaterialKind,
  type MotionKind,
  type StyleBuilderDraft,
  type StyleCanvasTexture,
  type StyleCornerStyle,
  type StyleFontMood,
  type UIStylePlugin,
} from "../theme/stylePlugins";
import { Icon } from "./Icons";

const AI_NEW_PRESETS = [
  "白色方舟科研空间站，磨砂玻璃与悬浮岛布局",
  "赛博黑金指挥中心，顶部导航与机械切角",
  "京都雨后抹茶书房，和纸材质沉浸阅读",
  "大肥鱼深海软陶咖啡馆，蓝白 Q 弹弹簧动效",
];

const AI_PATCH_PRESETS = [
  "保留当前配色，只把布局改成顶部导航",
  "只把按钮改成机械工业切角，其他不变",
  "把材质换成液态玻璃并改成悬浮岛布局",
  "把动效改成弹簧 Q 弹手感，卡片改成软陶",
];

const LAYOUT_OPTIONS: { id: LayoutMode; label: string; desc: string }[] = [
  { id: "classic", label: "经典侧栏", desc: "左侧 238px 完整导航" },
  { id: "topnav", label: "顶部导航", desc: "全宽画布 + 顶部指挥条" },
  { id: "floating", label: "悬浮玻璃岛", desc: "圆角浮岛 + 外围留白" },
  { id: "immersive", label: "沉浸阅读", desc: "66px 极简图标窄栏" },
];

const MATERIAL_OPTIONS: { id: MaterialKind; label: string }[] = [
  { id: "flat", label: "纯色极简" },
  { id: "liquid-glass", label: "液态玻璃" },
  { id: "frosted", label: "磨砂玻璃" },
  { id: "brushed-metal", label: "拉丝金属" },
  { id: "soft-clay", label: "日系软陶" },
  { id: "paper", label: "和纸羊皮" },
  { id: "crt", label: "CRT 荧光" },
  { id: "matte", label: "哑光表面" },
];

const VARIANT_OPTIONS: { id: ComponentVariant; label: string }[] = [
  { id: "fluent", label: "现代 Fluent" },
  { id: "glass", label: "液态玻璃" },
  { id: "industrial", label: "工业切角" },
  { id: "terminal", label: "终端硬影" },
  { id: "clay", label: "软陶立体" },
  { id: "editorial", label: "古典装帧" },
];

const MOTION_OPTIONS: { id: MotionKind; label: string }[] = [
  { id: "crisp", label: "利落干脆" },
  { id: "spring", label: "弹簧 Q 弹" },
  { id: "cinematic", label: "电影缓入" },
  { id: "none", label: "零动效" },
];

function downloadJsonFile(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ThemeStudioView() {
  const {
    config,
    resolvedTheme,
    resolvedV3,
    lowPerfMode,
    stylePlugins,
    activePlugin,
    isPluginLocked,
    canUndo,
    canRedo,
    undo,
    redo,
    setSkin,
    setV3Override,
    clearV3Overrides,
    addStylePlugin,
    installStylePlugin,
    removeStylePlugin,
    update,
    reset,
    importJson,
  } = useNestiTheme();

  const [inspectorTab, setInspectorTab] = useState<"engine" | "components" | "tokens">("engine");
  const [selectedPart, setSelectedPart] = useState<"button" | "card" | "input" | "nav">("button");
  const [skinQuery, setSkinQuery] = useState("");
  const [aiMode, setAiMode] = useState<"new" | "patch">("new");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiRationale, setAiRationale] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  const [draft, setDraft] = useState<StyleBuilderDraft>(() => pluginToDraft(activePlugin));

  const customCount = useMemo(
    () => stylePlugins.filter((p) => !p.builtin).length,
    [stylePlugins],
  );

  const filteredPlugins = useMemo(() => {
    const q = skinQuery.trim().toLowerCase();
    if (!q) return stylePlugins;
    return stylePlugins.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.englishName.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [stylePlugins, skinQuery]);

  const surfaceStyle = {
    background: "var(--nf-bg-surface)",
    border: "1px solid var(--nf-border-subtle)",
    borderRadius: "var(--nf-radius-md)",
    boxShadow: "var(--nf-shadow-sm)",
  };

  async function handleAiGenerate() {
    const prompt = aiPrompt.trim();
    if (!prompt) return;
    setError(null);
    setNotice(null);
    setAiRationale(null);
    setAiLoading(true);
    try {
      const currentDraft = pluginToDraft(activePlugin);
      const currentPayload = {
        ...currentDraft,
        material: resolvedV3.material,
        layout: resolvedV3.layout,
        motion: resolvedV3.motion,
        components: resolvedV3.components,
      };
      const res = await api.generateStylePlugin(prompt, {
        currentTheme: currentPayload,
        partial: aiMode === "patch",
      });
      const plugin = buildStylePluginFromDraft(
        {
          name: res.name,
          englishName: res.englishName,
          description: res.description,
          author: "Nesti AI Architect",
          mode: res.mode,
          canvasBg: res.canvasBg,
          cardBg: res.cardBg,
          accent: res.accent,
          secondary: res.secondary,
          fontMood: res.fontMood,
          texture: res.texture,
          cornerStyle: res.cornerStyle,
          material: res.material,
          layout: res.layout,
          motion: res.motion,
          components: res.components,
        },
        aiMode === "patch" && !activePlugin.builtin ? activePlugin.id : undefined,
      );
      addStylePlugin(plugin);
      setDraft(pluginToDraft(plugin));
      setAiPrompt("");
      if (res.rationale) setAiRationale(res.rationale);
      setNotice(
        aiMode === "patch"
          ? `已局部微调并应用「${plugin.name}」（${res.layout} · ${res.material}）`
          : `已生成并启用全新 V3 主题「${plugin.name}」（${res.layout} · ${res.material}）`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiLoading(false);
    }
  }

  function handleSaveCurrentAsCustom() {
    const merged: StyleBuilderDraft = {
      ...pluginToDraft(activePlugin),
      ...draft,
      material: resolvedV3.material,
      layout: resolvedV3.layout,
      motion: resolvedV3.motion,
      components: resolvedV3.components,
    };
    const plugin = buildStylePluginFromDraft(merged);
    addStylePlugin(plugin);
    setBuilderOpen(false);
    setNotice(`已保存为个人 V3 主题插件「${plugin.name}」。`);
  }

  function handleExportActive() {
    const exportObj: UIStylePlugin = {
      ...activePlugin,
      schema: "nesti.style.plugin/v3",
      v3: resolvedV3,
    };
    downloadJsonFile(`${activePlugin.id}.nesti-style.json`, exportObj);
    setNotice(`已导出 V3 主题插件：${activePlugin.id}.nesti-style.json`);
  }

  function handleImportRaw(rawInput: string) {
    const raw = rawInput.trim();
    if (!raw) return;
    setError(null);
    try {
      const parsed = JSON.parse(raw) as { schema?: string };
      if (
        parsed.schema === "nesti.style.plugin/v1" ||
        parsed.schema === "nesti.style.plugin/v3" ||
        !parsed.schema
      ) {
        const res = installStylePlugin(raw);
        if (res.ok && res.plugin) {
          setNotice(`已安装并启用主题插件「${res.plugin.name}」。`);
          setImportText("");
          setImportOpen(false);
          return;
        }
      }
    } catch {
      // fall through
    }
    if (importJson(raw)) {
      setNotice("已导入主题配置并生效。");
      setImportText("");
      setImportOpen(false);
    } else {
      setError("JSON 格式不合法或包含不安全样式内容，请检查后重试。");
    }
  }

  return (
    <div className="space-y-4">
      {/* 顶部专业设计台工具栏 */}
      <div
        className="ts3-surface flex flex-wrap items-center justify-between gap-3 px-4 py-3"
        style={surfaceStyle}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg"
            style={{ background: "var(--nf-accent-soft)", color: "var(--nf-accent)" }}
          >
            <Icon name="palette" size={16} />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold" style={{ color: "var(--nf-text-primary)" }}>
                Theme Studio 3.0
              </h2>
              <span
                className="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                style={{ background: "var(--nf-accent-soft)", color: "var(--nf-accent)" }}
              >
                {activePlugin.name} · {resolvedV3.layout} · {resolvedV3.material}
              </span>
            </div>
            <p className="text-[11.5px]" style={{ color: "var(--nf-text-muted)" }}>
              AI Design Engine：实时切换 4 种外壳布局、8 种物理材质、6 套组件形态与局部 AI 微调
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!canUndo}
            onClick={undo}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium disabled:opacity-40"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-subtle)",
              color: "var(--nf-text-primary)",
            }}
            title="撤销上一步修改"
          >
            ↶ 撤销
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={redo}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium disabled:opacity-40"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-subtle)",
              color: "var(--nf-text-primary)",
            }}
            title="重做"
          >
            ↷ 重做
          </button>
          <button
            type="button"
            onClick={() => setV3Override({ lowPerfMode: !lowPerfMode })}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium"
            style={{
              background: lowPerfMode ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
              color: lowPerfMode ? "var(--nf-text-on-accent)" : "var(--nf-text-primary)",
              border: "1px solid var(--nf-border-subtle)",
            }}
            title="低配设备自动关闭模糊与动画"
          >
            {lowPerfMode ? "⚡ 低配降级：开" : "⚡ 性能：自动"}
          </button>
          <button
            type="button"
            onClick={handleExportActive}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-subtle)",
              color: "var(--nf-text-primary)",
            }}
          >
            导出 JSON
          </button>
          <button
            type="button"
            onClick={() => setImportOpen((v) => !v)}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-subtle)",
              color: "var(--nf-text-primary)",
            }}
          >
            导入
          </button>
          <button
            type="button"
            onClick={() => {
              reset();
              setNotice("已安全恢复官方默认主题 Nesti Fluent。");
            }}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-subtle)",
              color: "var(--nf-text-secondary)",
            }}
          >
            恢复默认
          </button>
        </div>
      </div>

      {notice && (
        <div
          className="flex items-center justify-between rounded-lg px-3.5 py-2 text-xs"
          style={{
            background: "var(--nf-accent-soft)",
            border: "1px solid var(--nf-accent-border)",
            color: "var(--nf-text-primary)",
          }}
        >
          <span>✦ {notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}
      {error && (
        <div
          className="flex items-center justify-between rounded-lg px-3.5 py-2 text-xs"
          style={{
            background: "var(--nf-status-danger-bg)",
            color: "var(--nf-status-danger)",
          }}
        >
          <span>⚠ {error}</span>
          <button type="button" onClick={() => setError(null)} className="opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {importOpen && (
        <div className="ts3-surface space-y-2.5 p-4" style={surfaceStyle}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">导入 V1 / V3 主题插件 JSON（含自动安全清洗）</span>
            <label
              className="cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium"
              style={{ background: "var(--nf-accent)", color: "var(--nf-text-on-accent)" }}
            >
              选择 .json 文件
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  void f.text().then((txt) => handleImportRaw(txt));
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          <textarea
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            rows={3}
            placeholder="或直接粘贴 .nesti-style.json 内容…"
            className="w-full rounded-lg p-2.5 font-mono text-xs outline-none"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-default)",
              color: "var(--nf-text-primary)",
            }}
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="rounded-md px-3 py-1 text-xs"
              style={{ color: "var(--nf-text-secondary)" }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => handleImportRaw(importText)}
              className="rounded-md px-3 py-1 text-xs font-medium"
              style={{ background: "var(--nf-accent)", color: "var(--nf-text-on-accent)" }}
            >
              验证并安装
            </button>
          </div>
        </div>
      )}

      {/* 三栏专业设计台：左（主题库 + AI 设计师）｜中（实时交互画布）｜右（属性检查器） */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[280px_minmax(0,1fr)_310px]">
        {/* ================= 左栏：AI 设计师 + 主题列表 ================= */}
        <div className="space-y-4">
          {/* AI Theme Architect 对话卡 */}
          <div className="ts3-surface space-y-2.5 p-3.5" style={surfaceStyle}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold" style={{ color: "var(--nf-text-primary)" }}>
                ✦ AI Theme Architect
              </span>
              <div
                className="inline-flex rounded-md p-0.5 text-[11px]"
                style={{ background: "var(--nf-bg-surface-subtle)" }}
              >
                <button
                  type="button"
                  onClick={() => setAiMode("new")}
                  className="rounded px-2 py-0.5 font-medium"
                  style={{
                    background: aiMode === "new" ? "var(--nf-accent)" : "transparent",
                    color: aiMode === "new" ? "var(--nf-text-on-accent)" : "var(--nf-text-secondary)",
                  }}
                >
                  全新设计
                </button>
                <button
                  type="button"
                  onClick={() => setAiMode("patch")}
                  className="rounded px-2 py-0.5 font-medium"
                  style={{
                    background: aiMode === "patch" ? "var(--nf-accent)" : "transparent",
                    color: aiMode === "patch" ? "var(--nf-text-on-accent)" : "var(--nf-text-secondary)",
                  }}
                >
                  局部微调
                </button>
              </div>
            </div>

            <textarea
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              rows={2}
              placeholder={
                aiMode === "patch"
                  ? "例如：保留当前配色，只把按钮改成机械切角，布局改成顶部导航…"
                  : "例如：设计一个京都和纸书房或深海科研工作站主题…"
              }
              className="w-full rounded-lg p-2 text-xs outline-none"
              style={{
                background: "var(--nf-bg-surface-subtle)",
                border: "1px solid var(--nf-border-default)",
                color: "var(--nf-text-primary)",
              }}
            />

            <div className="flex flex-wrap gap-1">
              {(aiMode === "patch" ? AI_PATCH_PRESETS : AI_NEW_PRESETS).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setAiPrompt(preset)}
                  className="rounded-full px-2 py-0.5 text-[10.5px]"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    border: "1px solid var(--nf-border-subtle)",
                    color: "var(--nf-text-secondary)",
                  }}
                >
                  {preset.slice(0, 14)}…
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={aiLoading || !aiPrompt.trim()}
              onClick={() => void handleAiGenerate()}
              className="w-full rounded-lg py-2 text-xs font-semibold disabled:opacity-50"
              style={{ background: "var(--nf-accent)", color: "var(--nf-text-on-accent)" }}
            >
              {aiLoading
                ? "AI 正在编排材质与布局…"
                : aiMode === "patch"
                  ? "⚡ 执行局部精准微调"
                  : "✨ 一句话生成 V3 主题"}
            </button>

            {aiRationale && (
              <div
                className="rounded-md px-2.5 py-1.5 text-[11px]"
                style={{
                  background: "var(--nf-bg-surface-subtle)",
                  color: "var(--nf-text-secondary)",
                }}
              >
                AI 设计说明：{aiRationale}
              </div>
            )}
          </div>

          {/* 主题列表 */}
          <div className="ts3-surface space-y-2.5 p-3.5" style={surfaceStyle}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">主题库（{stylePlugins.length}）</span>
              <span className="font-mono text-[10.5px]" style={{ color: "var(--nf-text-muted)" }}>
                自定义 {customCount}/{MAX_CUSTOM_STYLE_PLUGINS}
              </span>
            </div>

            <input
              type="text"
              value={skinQuery}
              onChange={(e) => setSkinQuery(e.target.value)}
              placeholder="搜索主题名或标签…"
              className="w-full rounded-lg px-2.5 py-1.5 text-xs outline-none"
              style={{
                background: "var(--nf-bg-surface-subtle)",
                border: "1px solid var(--nf-border-subtle)",
                color: "var(--nf-text-primary)",
              }}
            />

            <div className="max-h-[420px] space-y-1.5 overflow-y-auto pr-0.5">
              {filteredPlugins.map((plugin) => {
                const isActive = activePlugin.id === plugin.id;
                const p = plugin.preview;
                return (
                  <div
                    key={plugin.id}
                    onClick={() => {
                      setSkin(plugin.id);
                      setDraft(pluginToDraft(plugin));
                    }}
                    className="group flex cursor-pointer items-center gap-2.5 rounded-lg p-2 transition-colors"
                    style={{
                      background: isActive ? "var(--nf-accent-soft)" : "var(--nf-bg-surface-subtle)",
                      border: `1px solid ${isActive ? "var(--nf-accent)" : "var(--nf-border-subtle)"}`,
                    }}
                  >
                    <div
                      className="flex h-9 w-11 shrink-0 overflow-hidden rounded-md border"
                      style={{ background: p.canvasBg, borderColor: p.border }}
                    >
                      <div className="w-3" style={{ background: p.sidebarBg }} />
                      <div className="flex flex-1 flex-col justify-center gap-1 p-1">
                        <div className="h-1.5 w-full rounded-full" style={{ background: p.accent }} />
                        <div className="h-1 w-2/3 rounded-full" style={{ background: p.secondary }} />
                      </div>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-semibold" style={{ color: "var(--nf-text-primary)" }}>
                        {plugin.name}
                      </div>
                      <div className="truncate text-[10.5px]" style={{ color: "var(--nf-text-muted)" }}>
                        {plugin.tags.slice(0, 2).join(" · ")}
                      </div>
                    </div>
                    {!plugin.builtin && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeStylePlugin(plugin.id);
                        }}
                        className="rounded px-1.5 py-0.5 text-[10.5px] opacity-60 hover:opacity-100"
                        style={{ color: "var(--nf-status-danger)" }}
                        title="删除自定义主题"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* ================= 中栏：实时交互预览画布 ================= */}
        <div className="space-y-4">
          <div className="ts3-surface space-y-3 p-4" style={surfaceStyle}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold" style={{ color: "var(--nf-text-primary)" }}>
                  实时设计画布（点选下方任意组件直接调整形态）
                </div>
                <div className="text-[11px]" style={{ color: "var(--nf-text-muted)" }}>
                  当前：{resolvedV3.layout} 布局 · {resolvedV3.material} 材质 · {resolvedV3.motion} 动效
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setBuilderOpen((v) => !v)}
                  className="rounded-md px-2.5 py-1 text-xs font-medium"
                  style={{
                    background: builderOpen ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
                    color: builderOpen ? "var(--nf-text-on-accent)" : "var(--nf-text-primary)",
                    border: "1px solid var(--nf-border-subtle)",
                  }}
                >
                  {builderOpen ? "收起调色器" : "自定义配色保存"}
                </button>
                <button
                  type="button"
                  onClick={clearV3Overrides}
                  className="rounded-md px-2.5 py-1 text-xs"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    border: "1px solid var(--nf-border-subtle)",
                    color: "var(--nf-text-secondary)",
                  }}
                >
                  重置微调
                </button>
              </div>
            </div>

            {/* 迷你真实工作台实时渲染预览 */}
            <div
              className="overflow-hidden rounded-xl border p-3.5"
              style={{
                background: "var(--nf-mica-window)",
                borderColor: "var(--nf-border-default)",
              }}
            >
              {/* 导航区域预览 */}
              <div
                onClick={() => {
                  setSelectedPart("nav");
                  setInspectorTab("components");
                }}
                className="mb-3 flex cursor-pointer items-center justify-between rounded-lg px-3 py-2"
                style={{
                  background: "var(--nf-bg-glass)",
                  border:
                    selectedPart === "nav"
                      ? "1.5px solid var(--nf-accent)"
                      : "1px solid var(--nf-border-subtle)",
                }}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="nf-nav-item !w-auto !px-2.5 !py-1 text-xs"
                    data-active="true"
                  >
                    工作台
                  </span>
                  <span className="nf-nav-item !w-auto !px-2.5 !py-1 text-xs" data-active="false">
                    知识星图
                  </span>
                  <span className="nf-nav-item !w-auto !px-2.5 !py-1 text-xs" data-active="false">
                    文件库
                  </span>
                </div>
                <span className="font-mono text-[10px]" style={{ color: "var(--nf-text-muted)" }}>
                  NAV · {resolvedV3.components.nav}
                </span>
              </div>

              {/* 搜索输入预览 */}
              <div
                onClick={() => {
                  setSelectedPart("input");
                  setInspectorTab("components");
                }}
                className="mb-3 cursor-pointer"
              >
                <input
                  type="text"
                  readOnly
                  value={`搜索框预览 · INPUT (${resolvedV3.components.input})`}
                  className="w-full px-3 py-2 text-xs outline-none"
                  style={{
                    background: "var(--nf-bg-surface)",
                    border:
                      selectedPart === "input"
                        ? "1.5px solid var(--nf-accent)"
                        : "1px solid var(--nf-border-default)",
                    color: "var(--nf-text-primary)",
                  }}
                />
              </div>

              {/* 双卡片 + 按钮组预览 */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <article
                  onClick={() => {
                    setSelectedPart("card");
                    setInspectorTab("components");
                  }}
                  className="cursor-pointer space-y-2 p-3.5"
                  style={{
                    background: "var(--nf-bg-surface)",
                    border:
                      selectedPart === "card"
                        ? "1.5px solid var(--nf-accent)"
                        : "1px solid var(--nf-border-subtle)",
                    borderRadius: "var(--nf-radius-md)",
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">卡片形态 · {resolvedV3.components.card}</span>
                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                      style={{ background: "var(--nf-accent-soft)", color: "var(--nf-accent)" }}
                    >
                      {resolvedV3.material}
                    </span>
                  </div>
                  <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--nf-text-secondary)" }}>
                    {activePlugin.description}
                  </p>
                </article>

                <article
                  onClick={() => {
                    setSelectedPart("button");
                    setInspectorTab("components");
                  }}
                  className="flex cursor-pointer flex-col justify-between space-y-3 p-3.5"
                  style={{
                    background: "var(--nf-bg-surface)",
                    border:
                      selectedPart === "button"
                        ? "1.5px solid var(--nf-accent)"
                        : "1px solid var(--nf-border-subtle)",
                    borderRadius: "var(--nf-radius-md)",
                  }}
                >
                  <div className="text-xs font-semibold">
                    按钮交互 · {resolvedV3.components.button}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="px-3.5 py-1.5 text-xs font-semibold"
                      style={{
                        background: "var(--nf-accent)",
                        color: "var(--nf-text-on-accent)",
                      }}
                    >
                      主操作按钮
                    </button>
                    <button
                      type="button"
                      className="px-3 py-1.5 text-xs font-medium"
                      style={{
                        background: "var(--nf-bg-surface-subtle)",
                        border: "1px solid var(--nf-border-default)",
                        color: "var(--nf-text-primary)",
                      }}
                    >
                      次级按钮
                    </button>
                  </div>
                </article>
              </div>
            </div>
          </div>

          {/* 可展开：可视化调色与保存为独立插件 */}
          {builderOpen && (
            <div className="ts3-surface space-y-3 p-4" style={surfaceStyle}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">另存为自定义 V3 主题插件</span>
                <button
                  type="button"
                  onClick={handleSaveCurrentAsCustom}
                  className="rounded-md px-3 py-1.5 text-xs font-semibold"
                  style={{ background: "var(--nf-accent)", color: "var(--nf-text-on-accent)" }}
                >
                  保存并应用
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                  placeholder="主题中文名"
                  className="col-span-2 rounded-lg px-2.5 py-1.5 text-xs outline-none"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    border: "1px solid var(--nf-border-default)",
                  }}
                />
                <select
                  value={draft.mode}
                  onChange={(e) => setDraft((d) => ({ ...d, mode: e.target.value as "light" | "dark" }))}
                  className="rounded-lg px-2 py-1.5 text-xs"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    border: "1px solid var(--nf-border-default)",
                  }}
                >
                  <option value="light">浅色模式</option>
                  <option value="dark">深色模式</option>
                </select>
                <select
                  value={draft.fontMood}
                  onChange={(e) => setDraft((d) => ({ ...d, fontMood: e.target.value as StyleFontMood }))}
                  className="rounded-lg px-2 py-1.5 text-xs"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    border: "1px solid var(--nf-border-default)",
                  }}
                >
                  <option value="sans">无衬线字体</option>
                  <option value="serif">古典衬线体</option>
                  <option value="mono">极客等宽体</option>
                </select>
                {(
                  [
                    ["canvasBg", "画布底色"],
                    ["cardBg", "卡片底色"],
                    ["accent", "主强调色"],
                    ["secondary", "辅助点缀"],
                  ] as const
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs"
                    style={{
                      background: "var(--nf-bg-surface-subtle)",
                      border: "1px solid var(--nf-border-subtle)",
                    }}
                  >
                    <span>{label}</span>
                    <input
                      type="color"
                      value={draft[key]}
                      onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                      className="h-5 w-7 cursor-pointer border-0 bg-transparent"
                    />
                  </label>
                ))}
                <select
                  value={draft.texture}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, texture: e.target.value as StyleCanvasTexture }))
                  }
                  className="col-span-2 rounded-lg px-2 py-1.5 text-xs"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    border: "1px solid var(--nf-border-default)",
                  }}
                >
                  <option value="none">底纹：无</option>
                  <option value="grid">底纹：坐标网格</option>
                  <option value="dots">底纹：点阵纸感</option>
                  <option value="aurora">底纹：柔光极光</option>
                </select>
                <select
                  value={draft.cornerStyle}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, cornerStyle: e.target.value as StyleCornerStyle }))
                  }
                  className="col-span-2 rounded-lg px-2 py-1.5 text-xs"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    border: "1px solid var(--nf-border-default)",
                  }}
                >
                  <option value="sharp">圆角：锐利</option>
                  <option value="balanced">圆角：均衡</option>
                  <option value="soft">圆角：柔和</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {/* ================= 右栏：属性检查器（布局 / 材质 / 组件 / 配色） ================= */}
        <div className="ts3-surface space-y-3.5 p-3.5" style={surfaceStyle}>
          <div
            className="grid grid-cols-3 gap-1 rounded-lg p-1 text-xs"
            style={{ background: "var(--nf-bg-surface-subtle)" }}
          >
            {(
              [
                ["engine", "布局与材质"],
                ["components", "组件形态"],
                ["tokens", "配色参数"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setInspectorTab(id)}
                className="rounded-md py-1.5 font-medium"
                style={{
                  background: inspectorTab === id ? "var(--nf-accent)" : "transparent",
                  color:
                    inspectorTab === id ? "var(--nf-text-on-accent)" : "var(--nf-text-secondary)",
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {inspectorTab === "engine" && (
            <div className="space-y-4">
              {/* 布局引擎 */}
              <div className="space-y-2">
                <div className="text-xs font-semibold">页面布局模式（4 种）</div>
                <div className="grid grid-cols-2 gap-2">
                  {LAYOUT_OPTIONS.map((opt) => {
                    const active = resolvedV3.layout === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setV3Override({ layout: opt.id })}
                        className="rounded-lg p-2 text-left"
                        style={{
                          background: active ? "var(--nf-accent-soft)" : "var(--nf-bg-surface-subtle)",
                          border: `1px solid ${active ? "var(--nf-accent)" : "var(--nf-border-subtle)"}`,
                        }}
                      >
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <div className="text-[10.5px]" style={{ color: "var(--nf-text-muted)" }}>
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 材质引擎 */}
              <div className="space-y-2">
                <div className="text-xs font-semibold">表面材质引擎（8 种）</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {MATERIAL_OPTIONS.map((opt) => {
                    const active = resolvedV3.material === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setV3Override({ material: opt.id })}
                        className="rounded-lg px-2.5 py-1.5 text-xs font-medium"
                        style={{
                          background: active ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
                          color: active ? "var(--nf-text-on-accent)" : "var(--nf-text-primary)",
                          border: "1px solid var(--nf-border-subtle)",
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 动效引擎 */}
              <div className="space-y-2">
                <div className="text-xs font-semibold">交互动效手感（4 档）</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {MOTION_OPTIONS.map((opt) => {
                    const active = resolvedV3.motion === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setV3Override({ motion: opt.id })}
                        className="rounded-lg px-2.5 py-1.5 text-xs font-medium"
                        style={{
                          background: active ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
                          color: active ? "var(--nf-text-on-accent)" : "var(--nf-text-primary)",
                          border: "1px solid var(--nf-border-subtle)",
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {inspectorTab === "components" && (
            <div className="space-y-3.5">
              {(
                [
                  ["button", "按钮形态 (Button)"],
                  ["card", "卡片形态 (Card)"],
                  ["input", "输入框形态 (Input)"],
                  ["nav", "导航项形态 (NavItem)"],
                ] as const
              ).map(([partKey, label]) => (
                <div
                  key={partKey}
                  className="space-y-1.5 rounded-lg p-2"
                  style={{
                    background:
                      selectedPart === partKey ? "var(--nf-accent-soft)" : "transparent",
                  }}
                >
                  <div className="text-xs font-semibold">{label}</div>
                  <div className="grid grid-cols-3 gap-1">
                    {VARIANT_OPTIONS.map((v) => {
                      const active = resolvedV3.components[partKey] === v.id;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => {
                            setSelectedPart(partKey);
                            setV3Override({ components: { [partKey]: v.id } });
                          }}
                          className="rounded-md px-1.5 py-1 text-[11px] font-medium"
                          style={{
                            background: active ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
                            color: active ? "var(--nf-text-on-accent)" : "var(--nf-text-primary)",
                            border: "1px solid var(--nf-border-subtle)",
                          }}
                        >
                          {v.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {inspectorTab === "tokens" && (
            <div className="space-y-3.5">
              {isPluginLocked ? (
                <div
                  className="rounded-lg p-3 text-xs leading-relaxed"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    color: "var(--nf-text-secondary)",
                  }}
                >
                  当前主题「{activePlugin.name}」已锁定专属配色与深浅模式（{resolvedTheme}）。如需自定义配色，可点击中间的「自定义配色保存」克隆一份，或在左栏使用 AI 局部微调。
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold">深浅色模式</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(["light", "dark", "system"] as ThemeMode[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => update({ mode: m })}
                          className="rounded-md py-1.5 text-xs font-medium"
                          style={{
                            background:
                              config.mode === m ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
                            color:
                              config.mode === m ? "var(--nf-text-on-accent)" : "var(--nf-text-primary)",
                          }}
                        >
                          {m === "light" ? "浅色" : m === "dark" ? "深色" : "跟随系统"}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold">官方强调色</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {THEME_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => update({ preset: p.id })}
                          className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11px]"
                          style={{
                            background:
                              config.preset === p.id
                                ? "var(--nf-accent-soft)"
                                : "var(--nf-bg-surface-subtle)",
                            border: `1px solid ${config.preset === p.id ? p.primary : "var(--nf-border-subtle)"}`,
                          }}
                        >
                          <span
                            className="h-3 w-3 shrink-0 rounded-full"
                            style={{ background: p.primary }}
                          />
                          <span className="truncate">{p.name.split(" ")[0]}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              <div className="space-y-1.5">
                <div className="text-xs font-semibold">界面密度 / 圆角 / 阴影</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(["compact", "comfortable", "spacious"] as ThemeDensity[]).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => update({ density: d })}
                      className="rounded-md py-1 text-[11px]"
                      style={{
                        background:
                          config.density === d ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
                        color:
                          config.density === d
                            ? "var(--nf-text-on-accent)"
                            : "var(--nf-text-primary)",
                      }}
                    >
                      {d === "compact" ? "紧凑" : d === "comfortable" ? "标准" : "宽松"}
                    </button>
                  ))}
                  {(["sharp", "balanced", "soft"] as ThemeRadius[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => update({ radius: r })}
                      className="rounded-md py-1 text-[11px]"
                      style={{
                        background:
                          config.radius === r ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
                        color:
                          config.radius === r ? "var(--nf-text-on-accent)" : "var(--nf-text-primary)",
                      }}
                    >
                      {r === "sharp" ? "锐利" : r === "balanced" ? "均衡" : "圆润"}
                    </button>
                  ))}
                  {(["none", "subtle", "elevated"] as ThemeShadow[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => update({ shadow: s })}
                      className="rounded-md py-1 text-[11px]"
                      style={{
                        background:
                          config.shadow === s ? "var(--nf-accent)" : "var(--nf-bg-surface-subtle)",
                        color:
                          config.shadow === s ? "var(--nf-text-on-accent)" : "var(--nf-text-primary)",
                      }}
                    >
                      {s === "none" ? "无阴影" : s === "subtle" ? "微阴影" : "立体"}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
