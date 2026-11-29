import { describe, expect, it } from "vitest";
import {
  BUILTIN_STYLE_PLUGINS,
  buildStylePluginFromDraft,
  parseExternalStylePlugin,
  resolvePluginV3,
  sanitizeCustomCss,
} from "./stylePlugins";

describe("Theme Studio 3.0 Schema, Migration & Security", () => {
  it("provides V3 flagship skins with distinct layouts, materials and variants", () => {
    const liquid = BUILTIN_STYLE_PLUGINS.find((p) => p.id === "liquid-glass");
    const crimson = BUILTIN_STYLE_PLUGINS.find((p) => p.id === "crimson-protocol");
    const kyoto = BUILTIN_STYLE_PLUGINS.find((p) => p.id === "kyoto-paper");
    const feiyu = BUILTIN_STYLE_PLUGINS.find((p) => p.id === "feiyu-cafe");

    expect(liquid?.v3?.layout).toBe("floating");
    expect(liquid?.v3?.material).toBe("liquid-glass");
    expect(crimson?.v3?.layout).toBe("topnav");
    expect(crimson?.v3?.components.button).toBe("industrial");
    expect(kyoto?.v3?.layout).toBe("immersive");
    expect(kyoto?.v3?.material).toBe("paper");
    expect(feiyu?.v3?.material).toBe("soft-clay");
    expect(feiyu?.v3?.motion).toBe("spring");
  });

  it("compiles a V3 draft into a valid V3 plugin with glass surface tokens", () => {
    const plugin = buildStylePluginFromDraft({
      name: "深海工作站",
      mode: "dark",
      canvasBg: "#0a1628",
      cardBg: "#12233d",
      accent: "#38bdf8",
      secondary: "#818cf8",
      fontMood: "mono",
      texture: "grid",
      cornerStyle: "sharp",
      material: "liquid-glass",
      layout: "topnav",
      motion: "cinematic",
      components: { button: "industrial", card: "glass" },
    });
    expect(plugin.schema).toBe("nesti.style.plugin/v3");
    expect(plugin.v3?.layout).toBe("topnav");
    expect(plugin.v3?.material).toBe("liquid-glass");
    expect(plugin.v3?.components.button).toBe("industrial");
    expect(plugin.v3?.components.card).toBe("glass");
    expect(plugin.tokens?.["--nf-bg-surface"]).toContain("rgba(");
  });

  it("migrates legacy V1 JSON plugins cleanly and strips unsafe CSS", () => {
    const legacyV1 = JSON.stringify({
      schema: "nesti.style.plugin/v1",
      id: "legacy-ocean",
      name: "旧版海洋",
      preview: {
        windowBg: "#0a1020",
        sidebarBg: "#0a1020",
        canvasBg: "#0f172a",
        cardBg: "#1e293b",
        accent: "#38bdf8",
        secondary: "#818cf8",
        text: "#f8fafc",
        border: "rgba(148,163,184,0.2)",
      },
      customCss: "@import url('https://evil.example/a.css'); body { color: red; }",
    });
    const parsed = parseExternalStylePlugin(legacyV1);
    expect(parsed).not.toBeNull();
    expect(parsed?.schema).toBe("nesti.style.plugin/v3");
    expect(parsed?.customCss).toBe("");
    expect(resolvePluginV3(parsed!).layout).toBe("classic");
  });

  it("blocks script injection and remote url() in customCss", () => {
    expect(sanitizeCustomCss("<script>alert(1)</script>")).toBe("");
    expect(sanitizeCustomCss("body { background: url(https://evil.com/x.png); }")).toBe("");
    expect(sanitizeCustomCss("html[data-skin='x'] .nf-workspace-pane { opacity: 1; }")).toContain(
      "opacity: 1",
    );
  });

  it("harmonizes dark canvas + light card into readable dark polarity across all surfaces", () => {
    const asiimov = buildStylePluginFromDraft({
      name: "二西莫夫装甲",
      mode: "dark",
      canvasBg: "#1a1a1a",
      cardBg: "#e8e6e1",
      accent: "#ff6b1a",
      secondary: "#2a2a2a",
      fontMood: "sans",
      texture: "grid",
      cornerStyle: "sharp",
      material: "brushed-metal",
      layout: "topnav",
    });
    expect(asiimov.tokens?.["--nf-text-primary"]).toBe("#eef3fb");
    expect(asiimov.preview.cardBg).not.toBe("#e8e6e1");
    expect(asiimov.tokens?.["--nf-bg-surface-subtle"]).not.toBe("#777674");
  });
});
