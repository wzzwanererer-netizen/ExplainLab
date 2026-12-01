import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { MemoryHubView } from "./MemoryHubView";

describe("MemoryHubView", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders three-layer memory summary, presets, 24h demote list, and handles actions", async () => {
    vi.spyOn(api, "getGovernanceTrust").mockResolvedValue({
      trusted_agents: ["Antigravity", "Codex"],
      demote_window_hours: 24,
      dedup_threshold: 0.92,
    });
    vi.spyOn(api, "getGovernanceHealth").mockResolvedValue({
      summary: {
        total_items: 12,
        active_items: 10,
        draft_items: 2,
        never_hit_items: 3,
        stale_items: 1,
        duplicate_pairs: 1,
        demotable_recent_items: 1,
      },
      stale_days: 30,
      dedup_threshold: 0.92,
      duplicate_pairs: [
        {
          space_id: null,
          similarity: 0.95,
          item_a: { id: "a1", title: "部署规范A", status: "active" },
          item_b: { id: "b1", title: "部署规范B", status: "active" },
        },
      ],
      stale_candidates: [
        {
          item_id: "s1",
          title: "历史旧文档",
          space_id: null,
          hit_count: 0,
          last_activity_at: "2026-10-01T00:00:00Z",
        },
      ],
      recent_auto_activated: [
        {
          item_id: "r1",
          title: "受信任自动生效架构结论",
          space_id: null,
          source_agent: "Antigravity",
          auto_activated_at: "2026-12-01T10:00:00Z",
          demotable_until: "2026-12-02T10:00:00Z",
        },
      ],
    });
    vi.spyOn(api, "getCollaborationState").mockResolvedValue({
      layers: {
        l1_personal: { spaces: 1, items: 5 },
        l2_project: { spaces: 2, items: 6 },
        l3_session: { spaces: 1, items: 1 },
      },
      presets: [
        {
          id: "dev-pair",
          name: "双核开发协作",
          description: "Antigravity + Codex 共享 L3 房间",
          participants: ["Antigravity", "Codex"],
          layer_policy: "L1 + L2 + L3",
        },
        {
          id: "solo-focus",
          name: "单人隔离模式",
          description: "解除全部 L3 绑定",
          participants: [],
          layer_policy: "L1 + L2",
        },
      ],
      sessions: [
        {
          session_id: "sess-1",
          space_id: "sess-1",
          title: "阶段4联调",
          space_name: "协作 · 阶段4联调",
          preset_id: "dev-pair",
          project_space_id: null,
          participants: ["Antigravity", "Codex"],
          bound_agents: ["Antigravity", "Codex"],
          status: "active",
          item_count: 1,
          summary_item_id: null,
          created_at: "2026-12-01T09:00:00Z",
          closed_at: null,
        },
      ],
      bindings: [
        {
          agent_name: "Antigravity",
          session_id: "sess-1",
          session_title: "阶段4联调",
          updated_at: "2026-12-01T09:00:00Z",
        },
      ],
    });
    const demoteSpy = vi.spyOn(api, "demoteMemoryItem").mockResolvedValue({
      item_id: "r1",
      title: "受信任自动生效架构结论",
      status: "draft",
      demoted_at: "2026-12-01T10:30:00Z",
      source_agent: "Antigravity",
    });

    render(<MemoryHubView spaces={[]} />);

    expect(await screen.findByText("记忆中枢与免重启协作控制台")).toBeInTheDocument();
    expect(screen.getByText("受信任自动生效架构结论")).toBeInTheDocument();
    expect(screen.getByText("部署规范A")).toBeInTheDocument();
    expect(screen.getByText("历史旧文档")).toBeInTheDocument();
    expect(screen.getByText("阶段4联调")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "退回草稿" }));
    await waitFor(() => {
      expect(demoteSpy).toHaveBeenCalledWith("r1", "前端 24h 快速降级退回草稿");
    });
  });
});
