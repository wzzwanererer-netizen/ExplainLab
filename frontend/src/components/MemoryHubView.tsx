import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type {
  CollaborationPreset,
  CollaborationStateResponse,
  GovernanceHealthReport,
  GovernanceTrustInfo,
  Space,
} from "../api/types";
import { Icon } from "./Icons";

interface MemoryHubViewProps {
  spaces: Space[];
  onJumpToItem?: (spaceId: string | null, itemId: string) => void;
  onJumpToSpace?: (spaceId: string) => void;
  onSpacesChanged?: () => void;
}

const KNOWN_AGENTS = ["Antigravity", "Codex", "Claude", "Cursor", "DeepSeek", "Hermes"];

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function MemoryHubView({
  spaces,
  onJumpToItem,
  onJumpToSpace,
  onSpacesChanged,
}: MemoryHubViewProps) {
  const [trust, setTrust] = useState<GovernanceTrustInfo | null>(null);
  const [health, setHealth] = useState<GovernanceHealthReport | null>(null);
  const [collab, setCollab] = useState<CollaborationStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 新建协作房间表单
  const [selectedPreset, setSelectedPreset] = useState<string>("dev-pair");
  const [sessionTitle, setSessionTitle] = useState("");
  const [projectSpaceId, setProjectSpaceId] = useState<string>("");
  const [participantsText, setParticipantsText] = useState("Antigravity, Codex");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // 结束协作沉淀对话框（行内展开）
  const [closingSessionId, setClosingSessionId] = useState<string | null>(null);
  const [closeSummary, setCloseSummary] = useState("");
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const projectSpaces = useMemo(
    () => spaces.filter((s) => s.kind === "project"),
    [spaces],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [trustRes, healthRes, collabRes] = await Promise.all([
        api.getGovernanceTrust(),
        api.getGovernanceHealth({ stale_days: 30, max_items: 25 }),
        api.getCollaborationState(),
      ]);
      setTrust(trustRes);
      setHealth(healthRes);
      setCollab(collabRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载记忆中枢状态失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSelectPreset = async (preset: CollaborationPreset) => {
    setSelectedPreset(preset.id);
    if (preset.id === "solo-focus") {
      setBusyAction("solo-focus");
      setNotice(null);
      try {
        const res = await api.clearCollaborationBindings();
        setNotice(`已切换至单人隔离模式，解除 ${res.cleared} 个 Agent 的 L3 协作绑定（免重启即时生效）。`);
        await loadAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : "解除绑定失败");
      } finally {
        setBusyAction(null);
      }
      return;
    }
    setParticipantsText(preset.participants.join(", "));
    if (!sessionTitle.trim()) {
      setSessionTitle(`${preset.name} · ${new Date().toLocaleDateString("zh-CN")}`);
    }
  };

  const handleStartCollaboration = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = sessionTitle.trim();
    if (!title) return;
    setBusyAction("start");
    setError(null);
    setNotice(null);
    try {
      const participants = participantsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.startCollaborationSession({
        title,
        preset_id: selectedPreset || null,
        participants,
        project_space_id: projectSpaceId || null,
        auto_bind: true,
      });
      setSessionTitle("");
      setNotice(
        `协作房间「${res.title}」已启动，已免重启绑定 ${res.bound_agents.join(" / ") || "0 个 Agent"}。`,
      );
      onSpacesChanged?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "启动协作房间失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleBindAgent = async (agentName: string, sessionId: string | null) => {
    setBusyAction(`bind:${agentName}`);
    setError(null);
    setNotice(null);
    try {
      await api.bindCollaborationAgent(agentName, sessionId);
      setNotice(
        sessionId
          ? `已免重启将 ${agentName} 切换至选定协作房间。`
          : `已解除 ${agentName} 的协作绑定，回归独立空间。`,
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "切换绑定失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCloseSession = async (sessionId: string) => {
    setBusyAction(`close:${sessionId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await api.closeCollaborationSession(sessionId, {
        summary_content: closeSummary.trim() || undefined,
      });
      setClosingSessionId(null);
      setCloseSummary("");
      setNotice(
        `协作房间已结束并自动解绑 ${res.unbound_agents.length} 个 Agent` +
          (res.promoted_item_id ? "，纪要已沉淀至项目/主库。" : "。"),
      );
      onSpacesChanged?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "结束协作房间失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDemote = async (itemId: string, title: string) => {
    setBusyAction(`demote:${itemId}`);
    setError(null);
    setNotice(null);
    try {
      await api.demoteMemoryItem(itemId, "前端 24h 快速降级退回草稿");
      setNotice(`已将「${title}」快速降级为草稿（draft），立即退出默认检索。`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "快速降级失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusyAction("import");
    setError(null);
    setNotice(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const res = await api.importMemoryArchive(btoa(binary));
      const restored = res.collaboration_restored;
      const collabTip =
        restored && (restored.sessions_restored > 0 || restored.bindings_restored > 0)
          ? `，恢复 ${restored.sessions_restored} 个协作房间与 ${restored.bindings_restored} 条 Agent 绑定`
          : "";
      setNotice(
        `导入完成：新增 ${res.created} 条、更新 ${res.updated} 条、去重 ${res.deduplicated} 条${collabTip}。`,
      );
      onSpacesChanged?.();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "导入记忆备份包失败");
    } finally {
      setBusyAction(null);
    }
  };

  const activeSessions = useMemo(
    () => (collab?.sessions ?? []).filter((s) => s.status === "active"),
    [collab],
  );

  const bindingMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of collab?.bindings ?? []) {
      if (b.session_id) {
        map.set(b.agent_name.toLowerCase(), b.session_id);
      }
    }
    return map;
  }, [collab]);

  const allDisplayAgents = useMemo(() => {
    const set = new Set<string>(KNOWN_AGENTS);
    for (const a of trust?.trusted_agents ?? []) set.add(a);
    for (const b of collab?.bindings ?? []) set.add(b.agent_name);
    return Array.from(set);
  }, [trust, collab]);

  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-8">
      {/* 顶部工程标尺标题栏 */}
      <div
        className="flex flex-wrap items-end justify-between gap-4 pb-4"
        style={{ borderBottom: "1px solid var(--nf-border-subtle)" }}
      >
        <div>
          <div
            className="font-mono text-[10.5px] tracking-[0.16em] uppercase"
            style={{ color: "var(--nf-text-muted)" }}
          >
            MEMORY HUB · V3.2 GOVERNANCE &amp; THREE-LAYER COLLABORATION
          </div>
          <h1
            className="mt-1 text-xl font-semibold tracking-tight"
            style={{ color: "var(--nf-text-primary)" }}
          >
            记忆中枢与免重启协作控制台
          </h1>
          <p className="mt-1 text-xs" style={{ color: "var(--nf-text-secondary)" }}>
            三层记忆隔离（L1 个人 / L2 项目 / L3 协作会话）· 预设协作免重启路由 · 24h 快速降级与 0.92 去重护栏
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={importInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => void handleImportZip(e)}
          />
          <button
            type="button"
            disabled={busyAction === "import"}
            onClick={() => importInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
            style={{
              background: "var(--nf-bg-surface)",
              border: "1px solid var(--nf-border-default)",
              color: "var(--nf-text-primary)",
            }}
          >
            {busyAction === "import" ? "导入中…" : "导入备份 ZIP"}
          </button>
          <a
            href="/api/memory/archive"
            download="explainlab-memory.zip"
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
            style={{
              background: "var(--nf-bg-surface)",
              border: "1px solid var(--nf-border-default)",
              color: "var(--nf-text-primary)",
            }}
          >
            <Icon name="knowledge" size={13} />
            导出脱敏备份包
          </a>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white transition-opacity disabled:opacity-60"
            style={{ background: "var(--nf-accent)" }}
          >
            刷新状态
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg px-3.5 py-2.5 text-xs"
          style={{
            background: "rgba(220, 38, 38, 0.08)",
            border: "1px solid rgba(220, 38, 38, 0.25)",
            color: "var(--nf-status-danger, #dc2626)",
          }}
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded-lg px-3.5 py-2.5 text-xs"
          style={{
            background: "rgba(59, 116, 232, 0.08)",
            border: "1px solid rgba(59, 116, 232, 0.25)",
            color: "var(--nf-accent)",
          }}
        >
          {notice}
        </div>
      )}

      {/* 一、三层记忆与信任白名单指标栏 */}
      <section className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <div
          className="rounded-xl p-4"
          style={{
            background: "var(--nf-bg-surface)",
            border: "1px solid var(--nf-border-subtle)",
          }}
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] tracking-wider uppercase" style={{ color: "var(--nf-text-muted)" }}>
              L1 · PERSONAL
            </span>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--nf-accent)" }} />
          </div>
          <div
            className="mt-2 text-2xl font-semibold tabular-nums"
            style={{ color: "var(--nf-text-primary)" }}
          >
            {collab?.layers.l1_personal.items ?? 0}
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--nf-text-secondary)" }}>
            个人总库长期记忆（全端共享）
          </div>
        </div>

        <div
          className="rounded-xl p-4"
          style={{
            background: "var(--nf-bg-surface)",
            border: "1px solid var(--nf-border-subtle)",
          }}
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] tracking-wider uppercase" style={{ color: "var(--nf-text-muted)" }}>
              L2 · PROJECT
            </span>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#0ea5e9" }} />
          </div>
          <div
            className="mt-2 text-2xl font-semibold tabular-nums"
            style={{ color: "var(--nf-text-primary)" }}
          >
            {collab?.layers.l2_project.items ?? 0}
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--nf-text-secondary)" }}>
            {collab?.layers.l2_project.spaces ?? 0} 个项目 / Agent 副库
          </div>
        </div>

        <div
          className="rounded-xl p-4"
          style={{
            background: "var(--nf-bg-surface)",
            border: "1px solid var(--nf-border-subtle)",
          }}
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] tracking-wider uppercase" style={{ color: "var(--nf-text-muted)" }}>
              L3 · SESSION
            </span>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#10b981" }} />
          </div>
          <div
            className="mt-2 text-2xl font-semibold tabular-nums"
            style={{ color: "var(--nf-text-primary)" }}
          >
            {activeSessions.length}
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--nf-text-secondary)" }}>
            活跃协作房间 · {collab?.layers.l3_session.items ?? 0} 条协作记录
          </div>
        </div>

        <div
          className="rounded-xl p-4"
          style={{
            background: "var(--nf-bg-surface)",
            border: "1px solid var(--nf-border-subtle)",
          }}
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] tracking-wider uppercase" style={{ color: "var(--nf-text-muted)" }}>
              TRUSTED AGENTS
            </span>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: "#64748b" }} />
          </div>
          <div
            className="mt-2 text-2xl font-semibold tabular-nums"
            style={{ color: "var(--nf-text-primary)" }}
          >
            {trust?.trusted_agents.length ?? 0}
          </div>
          <div className="mt-1 truncate text-[11px]" style={{ color: "var(--nf-text-secondary)" }}>
            {trust?.trusted_agents.length
              ? trust.trusted_agents.join(", ")
              : "未配置白名单（默认进草稿）"}
          </div>
        </div>
      </section>

      {/* 二、免重启预设协作控制台 */}
      <section
        className="rounded-xl p-5"
        style={{
          background: "var(--nf-bg-surface)",
          border: "1px solid var(--nf-border-subtle)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3" style={{ borderBottom: "1px solid var(--nf-border-subtle)" }}>
          <div>
            <div className="font-mono text-[10px] tracking-wider uppercase" style={{ color: "var(--nf-text-muted)" }}>
              RESTART-FREE COLLABORATION PRESETS
            </div>
            <h2 className="mt-0.5 text-sm font-semibold" style={{ color: "var(--nf-text-primary)" }}>
              预设协作模式与实时 Agent 路由
            </h2>
          </div>
          <span className="font-mono text-[11px]" style={{ color: "var(--nf-text-muted)" }}>
            实时路由 · 无需重启任何 Agent 客户端
          </span>
        </div>

        {/* 预设模板选择条 */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-4">
          {(collab?.presets ?? []).map((preset) => {
            const isSelected = selectedPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={busyAction === "solo-focus"}
                onClick={() => void handleSelectPreset(preset)}
                className="rounded-lg p-3 text-left transition-colors"
                style={{
                  background: isSelected
                    ? "rgba(59, 116, 232, 0.06)"
                    : "var(--nf-bg-surface-subtle)",
                  border: isSelected
                    ? "1px solid var(--nf-accent)"
                    : "1px solid var(--nf-border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold" style={{ color: "var(--nf-text-primary)" }}>
                    {preset.name}
                  </span>
                  <span className="font-mono text-[10px]" style={{ color: "var(--nf-text-muted)" }}>
                    {preset.id}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: "var(--nf-text-secondary)" }}>
                  {preset.description}
                </p>
              </button>
            );
          })}
        </div>

        {/* 创建协作房间表单 */}
        <form onSubmit={(e) => void handleStartCollaboration(e)} className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-12">
          <input
            type="text"
            value={sessionTitle}
            onChange={(e) => setSessionTitle(e.target.value)}
            placeholder="协作房间标题（如：V3.2 前后端联调）"
            className="rounded-lg px-3 py-2 text-xs outline-none md:col-span-4"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-subtle)",
              color: "var(--nf-text-primary)",
            }}
          />
          <input
            type="text"
            value={participantsText}
            onChange={(e) => setParticipantsText(e.target.value)}
            placeholder="参与 Agent（逗号分隔，如 Antigravity, Codex）"
            className="rounded-lg px-3 py-2 text-xs outline-none md:col-span-4"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-subtle)",
              color: "var(--nf-text-primary)",
            }}
          />
          <select
            aria-label="关联项目空间"
            value={projectSpaceId}
            onChange={(e) => setProjectSpaceId(e.target.value)}
            className="rounded-lg px-2.5 py-2 text-xs outline-none md:col-span-2"
            style={{
              background: "var(--nf-bg-surface-subtle)",
              border: "1px solid var(--nf-border-subtle)",
              color: "var(--nf-text-primary)",
            }}
          >
            <option value="">关联 L2 项目（可选）</option>
            {projectSpaces.map((sp) => (
              <option key={sp.id} value={sp.id}>
                {sp.name}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={busyAction === "start" || !sessionTitle.trim()}
            className="rounded-lg px-3 py-2 text-xs font-medium text-white transition-opacity disabled:opacity-50 md:col-span-2"
            style={{ background: "var(--nf-accent)" }}
          >
            {busyAction === "start" ? "启动中…" : "启动并绑定"}
          </button>
        </form>

        {/* Agent 实时绑定矩阵 */}
        <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <div className="mb-2 text-xs font-medium" style={{ color: "var(--nf-text-primary)" }}>
              Agent 实时路由表（切换即生效）
            </div>
            <div className="divide-y rounded-lg" style={{ border: "1px solid var(--nf-border-subtle)" }}>
              {allDisplayAgents.map((agent) => {
                const currentSid = bindingMap.get(agent.toLowerCase()) ?? "";
                return (
                  <div
                    key={agent}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    style={{ borderColor: "var(--nf-border-subtle)" }}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          background: currentSid ? "#10b981" : "var(--nf-text-muted)",
                        }}
                      />
                      <span className="font-medium" style={{ color: "var(--nf-text-primary)" }}>
                        {agent}
                      </span>
                    </div>
                    <select
                      aria-label={`${agent} 绑定房间`}
                      value={currentSid}
                      disabled={busyAction === `bind:${agent}`}
                      onChange={(e) =>
                        void handleBindAgent(agent, e.target.value ? e.target.value : null)
                      }
                      className="max-w-[220px] rounded-md px-2 py-1 text-[11px] outline-none"
                      style={{
                        background: "var(--nf-bg-surface-subtle)",
                        border: "1px solid var(--nf-border-subtle)",
                        color: "var(--nf-text-primary)",
                      }}
                    >
                      <option value="">独立隔离（未绑定 L3）</option>
                      {activeSessions.map((s) => (
                        <option key={s.session_id} value={s.session_id}>
                          L3 · {s.title}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-2 text-xs font-medium" style={{ color: "var(--nf-text-primary)" }}>
              L3 协作房间列表（{collab?.sessions.length ?? 0}）
            </div>
            {(collab?.sessions.length ?? 0) === 0 ? (
              <div
                className="rounded-lg px-4 py-6 text-center text-xs"
                style={{
                  background: "var(--nf-bg-surface-subtle)",
                  border: "1px solid var(--nf-border-subtle)",
                  color: "var(--nf-text-muted)",
                }}
              >
                暂无协作房间。选择上方预设并输入标题即可秒开免重启协作。
              </div>
            ) : (
              <div className="space-y-2">
                {(collab?.sessions ?? []).slice(0, 6).map((s) => (
                  <div
                    key={s.session_id}
                    className="rounded-lg p-3 text-xs"
                    style={{
                      background: "var(--nf-bg-surface-subtle)",
                      border: "1px solid var(--nf-border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{
                            background: s.status === "active" ? "#10b981" : "var(--nf-text-muted)",
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => onJumpToSpace?.(s.space_id)}
                          className="font-semibold hover:underline"
                          style={{ color: "var(--nf-text-primary)" }}
                        >
                          {s.title}
                        </button>
                      </div>
                      <span className="font-mono text-[10.5px] tabular-nums" style={{ color: "var(--nf-text-muted)" }}>
                        {s.item_count} 条 · {s.status === "active" ? "进行中" : "已归档"}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: "var(--nf-text-secondary)" }}>
                      <span>
                        已绑定：{s.bound_agents.length ? s.bound_agents.join(" / ") : "无"}
                      </span>
                      {s.status === "active" && (
                        <button
                          type="button"
                          onClick={() =>
                            setClosingSessionId(
                              closingSessionId === s.session_id ? null : s.session_id,
                            )
                          }
                          className="text-[11px] font-medium hover:underline"
                          style={{ color: "var(--nf-accent)" }}
                        >
                          结束并沉淀
                        </button>
                      )}
                    </div>
                    {closingSessionId === s.session_id && (
                      <div className="mt-2 space-y-2 pt-2" style={{ borderTop: "1px solid var(--nf-border-subtle)" }}>
                        <textarea
                          rows={2}
                          value={closeSummary}
                          onChange={(e) => setCloseSummary(e.target.value)}
                          placeholder="可选：输入本次协作沉淀纪要（留空则仅结束并自动解绑全部 Agent）"
                          className="w-full rounded-md p-2 text-[11px] outline-none"
                          style={{
                            background: "var(--nf-bg-surface)",
                            border: "1px solid var(--nf-border-subtle)",
                            color: "var(--nf-text-primary)",
                          }}
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setClosingSessionId(null)}
                            className="rounded-md px-2.5 py-1 text-[11px]"
                            style={{ color: "var(--nf-text-secondary)" }}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={busyAction === `close:${s.session_id}`}
                            onClick={() => void handleCloseSession(s.session_id)}
                            className="rounded-md px-2.5 py-1 text-[11px] font-medium text-white"
                            style={{ background: "var(--nf-accent)" }}
                          >
                            确认结束
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 三、记忆治理健康度与 24h 快速降级 */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 24h 快速降级（后悔药） */}
        <div
          className="rounded-xl p-5"
          style={{
            background: "var(--nf-bg-surface)",
            border: "1px solid var(--nf-border-subtle)",
          }}
        >
          <div className="flex items-center justify-between pb-3" style={{ borderBottom: "1px solid var(--nf-border-subtle)" }}>
            <div>
              <div className="font-mono text-[10px] tracking-wider uppercase" style={{ color: "var(--nf-text-muted)" }}>
                24H FAST DEMOTE WINDOW
              </div>
              <h2 className="mt-0.5 text-sm font-semibold" style={{ color: "var(--nf-text-primary)" }}>
                近期自动生效条目（{health?.summary.demotable_recent_items ?? 0}）
              </h2>
            </div>
            <span className="font-mono text-[11px] tabular-nums" style={{ color: "var(--nf-text-muted)" }}>
              窗口 {trust?.demote_window_hours ?? 24}h
            </span>
          </div>

          {(health?.recent_auto_activated.length ?? 0) === 0 ? (
            <p className="py-6 text-center text-xs" style={{ color: "var(--nf-text-muted)" }}>
              24 小时内暂无自动生效的受信任 Agent 条目。
            </p>
          ) : (
            <div className="mt-3 space-y-2">
              {health!.recent_auto_activated.map((item) => (
                <div
                  key={item.item_id}
                  className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-xs"
                  style={{
                    background: "var(--nf-bg-surface-subtle)",
                    border: "1px solid var(--nf-border-subtle)",
                  }}
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onJumpToItem?.(item.space_id, item.item_id)}
                      className="block truncate font-medium hover:underline"
                      style={{ color: "var(--nf-text-primary)" }}
                    >
                      {item.title}
                    </button>
                    <div className="mt-0.5 font-mono text-[10.5px]" style={{ color: "var(--nf-text-muted)" }}>
                      {item.source_agent} · {formatTime(item.auto_activated_at)}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction === `demote:${item.item_id}`}
                    onClick={() => void handleDemote(item.item_id, item.title)}
                    className="shrink-0 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors"
                    style={{
                      background: "var(--nf-bg-surface)",
                      border: "1px solid var(--nf-border-default)",
                      color: "var(--nf-text-primary)",
                    }}
                  >
                    退回草稿
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 0.92 疑似重复 & 长期未命中巡检 */}
        <div
          className="rounded-xl p-5"
          style={{
            background: "var(--nf-bg-surface)",
            border: "1px solid var(--nf-border-subtle)",
          }}
        >
          <div className="flex items-center justify-between pb-3" style={{ borderBottom: "1px solid var(--nf-border-subtle)" }}>
            <div>
              <div className="font-mono text-[10px] tracking-wider uppercase" style={{ color: "var(--nf-text-muted)" }}>
                DEDUP &amp; STALE OBSERVABILITY
              </div>
              <h2 className="mt-0.5 text-sm font-semibold" style={{ color: "var(--nf-text-primary)" }}>
                去重护栏与过期巡检
              </h2>
            </div>
            <span className="font-mono text-[11px] tabular-nums" style={{ color: "var(--nf-text-muted)" }}>
              阈值 {health?.dedup_threshold ?? 0.92} · 生效 {health?.summary.active_items ?? 0} / 草稿{" "}
              {health?.summary.draft_items ?? 0}
            </span>
          </div>

          <div className="mt-3 space-y-4">
            <div>
              <div className="mb-1.5 text-[11px] font-medium" style={{ color: "var(--nf-text-secondary)" }}>
                疑似重复对（仅提示，绝不自动覆盖）：{health?.summary.duplicate_pairs ?? 0}
              </div>
              {(health?.duplicate_pairs.length ?? 0) === 0 ? (
                <div className="text-xs" style={{ color: "var(--nf-text-muted)" }}>
                  当前无高相似疑似重复条目。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {health!.duplicate_pairs.slice(0, 5).map((pair) => (
                    <div
                      key={`${pair.item_a.id}-${pair.item_b.id}`}
                      className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs"
                      style={{
                        background: "var(--nf-bg-surface-subtle)",
                        border: "1px solid var(--nf-border-subtle)",
                      }}
                    >
                      <div className="min-w-0 truncate">
                        <button
                          type="button"
                          onClick={() => onJumpToItem?.(pair.space_id, pair.item_a.id)}
                          className="font-medium hover:underline"
                          style={{ color: "var(--nf-text-primary)" }}
                        >
                          {pair.item_a.title}
                        </button>
                        <span className="mx-1.5" style={{ color: "var(--nf-text-muted)" }}>
                          ↔
                        </span>
                        <button
                          type="button"
                          onClick={() => onJumpToItem?.(pair.space_id, pair.item_b.id)}
                          className="font-medium hover:underline"
                          style={{ color: "var(--nf-text-primary)" }}
                        >
                          {pair.item_b.title}
                        </button>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums" style={{ color: "var(--nf-accent)" }}>
                        {(pair.similarity * 100).toFixed(1)}%
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-2" style={{ borderTop: "1px solid var(--nf-border-subtle)" }}>
              <div className="mb-1.5 text-[11px] font-medium" style={{ color: "var(--nf-text-secondary)" }}>
                长期未命中 / 待复查（超过 {health?.stale_days ?? 30} 天）：{health?.summary.stale_items ?? 0}
              </div>
              {(health?.stale_candidates.length ?? 0) === 0 ? (
                <div className="text-xs" style={{ color: "var(--nf-text-muted)" }}>
                  所有生效条目近期均有活跃或命中记录。
                </div>
              ) : (
                <div className="space-y-1.5">
                  {health!.stale_candidates.slice(0, 5).map((st) => (
                    <div
                      key={st.item_id}
                      className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs"
                      style={{
                        background: "var(--nf-bg-surface-subtle)",
                        border: "1px solid var(--nf-border-subtle)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onJumpToItem?.(st.space_id, st.item_id)}
                        className="truncate font-medium hover:underline"
                        style={{ color: "var(--nf-text-primary)" }}
                      >
                        {st.title}
                      </button>
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums" style={{ color: "var(--nf-text-muted)" }}>
                        命中 {st.hit_count} · {formatTime(st.last_activity_at)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
