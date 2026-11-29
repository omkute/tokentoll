"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {
  Activity,
  ArrowUpRight,
  Coins,
  Cpu,
  Gauge,
  Plus,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch, formatTokens } from "@/lib/api";
import type {
  AnalyticsSummary,
  BudgetRequest,
  RequestLog,
  SessionUser,
} from "@/lib/types";

interface EmployeeOverview {
  user: SessionUser;
  virtualKeysCount: number;
  recentLogs: RequestLog[];
  budgetRequests: BudgetRequest[];
  enabledModels: string[];
}

export default function DashboardPage() {
  const { user, refresh } = useAuth();
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [circuits, setCircuits] = useState<
    Array<{ provider: string; state: string; recentFailures: number }>
  >([]);
  const [empOverview, setEmpOverview] = useState<EmployeeOverview | null>(null);
  const [reqOpen, setReqOpen] = useState(false);
  const [reqTokens, setReqTokens] = useState("100000");
  const [reqReason, setReqReason] = useState("");
  const [reqStatus, setReqStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    if (user.isAdmin) {
      const data = await apiFetch<{
        summary: AnalyticsSummary;
        circuits: Array<{
          provider: string;
          state: string;
          recentFailures: number;
        }>;
      }>("/api/admin/analytics");
      setSummary(data.summary);
      setCircuits(data.circuits);
    } else {
      const data = await apiFetch<EmployeeOverview>("/api/me/overview");
      setEmpOverview(data);
    }
  }, [user]);

  useEffect(() => {
    void load();
  }, [load]);

  const submitTopUp = async (e: FormEvent) => {
    e.preventDefault();
    setReqStatus(null);
    await apiFetch("/api/me/budget-requests", {
      method: "POST",
      body: JSON.stringify({
        requestedTokens: Number(reqTokens),
        reason: reqReason,
      }),
    });
    setReqOpen(false);
    setReqReason("");
    setReqStatus("Token increase request submitted for Admin review.");
    await load();
    await refresh();
  };

  if (!user) return null;

  if (!user.isAdmin) {
    const me = empOverview?.user ?? user;
    const limit = me.effectiveTokenLimit;
    const pct =
      limit && limit > 0
        ? Math.min(100, Math.round((me.tokensUsed / limit) * 100))
        : 0;

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">Employee AI Workspace</h1>
            <p className="text-xs text-[var(--fg-muted)]">
              Role: <span className="text-[#33C09E]">{me.roleName}</span> ·{" "}
              Window: {me.budgetWindow} · Rate Limit: {me.rateLimitRpm} RPM
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReqOpen(true)}
            className="flex items-center gap-1.5 rounded-md bg-[#33C09E] px-3 py-2 text-xs font-medium text-black hover:bg-[#28a688]"
          >
            <Plus className="h-3.5 w-3.5" />
            Request Token Increase
          </button>
        </div>

        {reqStatus && (
          <div className="rounded-lg border border-[#33C09E]/40 bg-[var(--accent-soft)] px-3 py-2 text-xs text-[#33C09E]">
            {reqStatus}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-xl border bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
              <span>Tokens Consumed</span>
              <Coins className="h-4 w-4 text-[#33C09E]" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold">
              {formatTokens(me.tokensUsed)}
            </div>
            <div className="mt-1 text-xs text-[var(--fg-muted)]">
              of {formatTokens(limit)} ({me.budgetWindow})
            </div>
            {limit !== null && (
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                <div
                  className={`h-full rounded-full ${
                    pct >= 90 ? "bg-red-500" : "bg-[#33C09E]"
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>

          <div className="rounded-xl border bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
              <span>Virtual Keys</span>
              <Activity className="h-4 w-4 text-[#33C09E]" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold">
              {empOverview?.virtualKeysCount ?? 0}
            </div>
            <div className="mt-1 text-xs text-[var(--fg-muted)]">
              Active credentials bound to your role
            </div>
          </div>

          <div className="rounded-xl border bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
              <span>Allowed Models</span>
              <Cpu className="h-4 w-4 text-[#33C09E]" />
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {me.allowedModels.map((m) => (
                <span
                  key={m}
                  className="rounded border bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px]"
                >
                  {m}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="rounded-xl border bg-[var(--surface)] p-4">
          <h2 className="text-sm font-semibold">My Token Increase Requests</h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b text-[var(--fg-muted)]">
                <tr>
                  <th className="py-2 pr-4">Requested Tokens</th>
                  <th className="py-2 pr-4">Reason</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2">Submitted</th>
                </tr>
              </thead>
              <tbody>
                {(empOverview?.budgetRequests ?? []).length === 0 ? (
                  <tr>
                    <td
                      colSpan={4}
                      className="py-4 text-center text-[var(--fg-muted)]"
                    >
                      No budget requests submitted yet.
                    </td>
                  </tr>
                ) : (
                  (empOverview?.budgetRequests ?? []).map((r) => (
                    <tr key={r.id} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-mono">
                        +{formatTokens(r.requestedTokens)}
                      </td>
                      <td className="py-2 pr-4">{r.reason}</td>
                      <td className="py-2 pr-4">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-medium uppercase ${
                            r.status === "approved"
                              ? "bg-[var(--accent-soft)] text-[#33C09E]"
                              : r.status === "denied"
                                ? "bg-red-500/15 text-red-400"
                                : "bg-amber-500/15 text-amber-400"
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="py-2 font-mono text-[var(--fg-muted)]">
                        {new Date(r.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <Dialog.Root open={reqOpen} onOpenChange={setReqOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
            <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-[var(--surface)] p-5 shadow-2xl">
              <Dialog.Title className="text-base font-semibold">
                Request Token Budget Increase
              </Dialog.Title>
              <form
                onSubmit={(e) => void submitTopUp(e)}
                className="mt-4 space-y-3"
              >
                <div>
                  <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                    Additional Tokens Requested
                  </label>
                  <input
                    required
                    type="number"
                    min={1000}
                    step={1000}
                    value={reqTokens}
                    onChange={(e) => setReqTokens(e.target.value)}
                    className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 font-mono text-sm outline-none focus:border-[#33C09E]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                    Reason / Project Context
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={reqReason}
                    onChange={(e) => setReqReason(e.target.value)}
                    placeholder="Evaluation run for Q4 benchmark"
                    className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setReqOpen(false)}
                    className="rounded-md border px-3 py-1.5 text-xs hover:bg-[var(--surface-muted)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-md bg-[#33C09E] px-3 py-1.5 text-xs font-medium text-black hover:bg-[#28a688]"
                  >
                    Submit Request
                  </button>
                </div>
              </form>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    );
  }

  const maxDayTokens = Math.max(
    1,
    ...(summary?.byDay.map((d) => d.totalTokens) ?? [1]),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Observability Overview</h1>
          <p className="text-xs text-[var(--fg-muted)]">
            Real-time token burn, latency overhead, provider traffic, and
            employee quotas
          </p>
        </div>
        <a
          href="/metrics"
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-1 rounded-md border bg-[var(--surface)] px-3 py-1.5 font-mono text-xs text-[var(--fg-muted)] hover:text-[#33C09E]"
        >
          Prometheus /metrics
          <ArrowUpRight className="h-3.5 w-3.5" />
        </a>
      </div>

      {/* KPI Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
            <span>Total Tokens</span>
            <Coins className="h-4 w-4 text-[#33C09E]" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold">
            {formatTokens(summary?.totalTokens ?? 0)}
          </div>
          <div className="mt-1 font-mono text-[11px] text-[var(--fg-muted)]">
            Prompt {formatTokens(summary?.promptTokens ?? 0)} · Comp{" "}
            {formatTokens(summary?.completionTokens ?? 0)}
          </div>
        </div>

        <div className="rounded-xl border bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
            <span>Total Spend</span>
            <Coins className="h-4 w-4 text-[#33C09E]" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold">
            ${(summary?.totalCostUsd ?? 0).toFixed(4)}
          </div>
          <div className="mt-1 font-mono text-[11px] text-[var(--fg-muted)]">
            Est. LLM provider cost
          </div>
        </div>

        <div className="rounded-xl border bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
            <span>Total Requests</span>
            <Activity className="h-4 w-4 text-[#33C09E]" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold">
            {formatTokens(summary?.totalRequests ?? 0)}
          </div>
          <div className="mt-1 font-mono text-[11px] text-[var(--fg-muted)]">
            Errors: {summary?.errorCount ?? 0} · Cache hits:{" "}
            {summary?.cacheHitCount ?? 0}
          </div>
        </div>

        <div className="rounded-xl border bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
            <span>Avg Latency / Overhead</span>
            <Gauge className="h-4 w-4 text-[#33C09E]" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold">
            {summary?.avgLatencyMs ?? 0} ms
          </div>
          <div className="mt-1 font-mono text-[11px] text-[#33C09E]">
            Gateway overhead: {summary?.avgGatewayOverheadMs ?? 0} ms
          </div>
        </div>

        <div className="rounded-xl border bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
            <span>Active Team Members</span>
            <Users className="h-4 w-4 text-[#33C09E]" />
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold">
            {summary?.activeUsers ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-[var(--fg-muted)]">
            Circuits open: {circuits.filter((c) => c.state === "open").length}
          </div>
        </div>
      </div>

      {/* Daily Burn & Provider Split */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border bg-[var(--surface)] p-4 lg:col-span-2">
          <h2 className="text-sm font-semibold">Daily Token Consumption</h2>
          {(summary?.byDay ?? []).length === 0 ? (
            <div className="flex h-44 items-center justify-center text-xs text-[var(--fg-muted)]">
              No proxy requests recorded yet. Try Playground or Virtual Keys.
            </div>
          ) : (
            <div className="mt-4 flex h-44 items-end gap-2">
              {summary?.byDay.map((d) => {
                const heightPct = Math.max(
                  8,
                  Math.round((d.totalTokens / maxDayTokens) * 100),
                );
                return (
                  <div
                    key={d.day}
                    className="flex flex-1 flex-col items-center gap-1"
                  >
                    <div className="font-mono text-[10px] text-[var(--fg-muted)]">
                      {d.totalTokens}
                    </div>
                    <div
                      className="w-full max-w-10 rounded-t bg-[#33C09E]"
                      style={{ height: `${heightPct}%` }}
                      title={`${d.day}: ${d.totalTokens} tokens (${d.requests} reqs)`}
                    />
                    <div className="font-mono text-[10px] text-[var(--fg-muted)]">
                      {d.day.slice(5)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-xl border bg-[var(--surface)] p-4">
          <h2 className="text-sm font-semibold">Traffic by Provider</h2>
          <div className="mt-3 space-y-2.5">
            {(summary?.byProvider ?? []).length === 0 ? (
              <div className="py-10 text-center text-xs text-[var(--fg-muted)]">
                No provider traffic yet.
              </div>
            ) : (
              summary?.byProvider.map((p) => (
                <div
                  key={p.provider}
                  className="flex items-center justify-between rounded-lg border bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-semibold uppercase">{p.provider}</div>
                    <div className="font-mono text-[11px] text-[var(--fg-muted)]">
                      {p.requests} reqs · {p.errorCount} errs
                    </div>
                  </div>
                  <div className="font-mono font-medium text-[#33C09E]">
                    {formatTokens(p.totalTokens)} tok
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Employee Quotas */}
      <div className="rounded-xl border bg-[var(--surface)] p-4">
        <h2 className="text-sm font-semibold">Employee Token Utilization</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b text-[var(--fg-muted)]">
              <tr>
                <th className="py-2 pr-4">Member</th>
                <th className="py-2 pr-4">Role</th>
                <th className="py-2 pr-4">Used / Limit</th>
                <th className="py-2 pr-4">Est. Spend</th>
                <th className="py-2">Utilization</th>
              </tr>
            </thead>
            <tbody>
              {(summary?.topUsers ?? []).map((u) => {
                const pct =
                  u.effectiveTokenLimit && u.effectiveTokenLimit > 0
                    ? Math.min(
                        100,
                        Math.round(
                          (u.tokensUsed / u.effectiveTokenLimit) * 100,
                        ),
                      )
                    : 0;
                return (
                  <tr key={u.userId} className="border-b last:border-0">
                    <td className="py-2.5 pr-4">
                      <div className="font-medium">{u.name}</div>
                      <div className="text-[11px] text-[var(--fg-muted)]">
                        {u.email}
                      </div>
                    </td>
                    <td className="py-2.5 pr-4">
                      <span className="rounded border bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px]">
                        {u.roleName}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 font-mono">
                      {formatTokens(u.tokensUsed)} /{" "}
                      {formatTokens(u.effectiveTokenLimit)}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-[#33C09E]">
                      ${(u.totalCostUsd ?? 0).toFixed(4)}
                    </td>
                    <td className="py-2.5">
                      {u.effectiveTokenLimit === null ? (
                        <span className="text-[var(--fg-muted)]">
                          Unlimited
                        </span>
                      ) : (
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-28 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                            <div
                              className={`h-full rounded-full ${
                                pct >= 90 ? "bg-red-500" : "bg-[#33C09E]"
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="font-mono text-[11px]">{pct}%</span>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
