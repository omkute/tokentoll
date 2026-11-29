"use client";

import { Pause, Play, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch, getLogsWebSocketUrl } from "@/lib/api";
import type { RequestLog } from "@/lib/types";

export default function LogsPage() {
  const { user } = useAuth();
  const [logs, setLogs] = useState<RequestLog[]>([]);
  const [search, setSearch] = useState("");
  const [provider, setProvider] = useState("");
  const [statusGroup, setStatusGroup] = useState("");
  const [live, setLive] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [selected, setSelected] = useState<RequestLog | null>(null);

  const loadLogs = useCallback(async () => {
    if (!user) return;
    const params = new URLSearchParams({ limit: "60" });
    if (search.trim()) params.set("search", search.trim());
    if (provider) params.set("provider", provider);
    if (statusGroup) params.set("statusGroup", statusGroup);

    const path = user.isAdmin
      ? `/api/admin/logs?${params.toString()}`
      : `/api/me/logs?${params.toString()}`;
    const data = await apiFetch<{ items: RequestLog[] }>(path);
    setLogs(data.items);
  }, [provider, search, statusGroup, user]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    if (!user || !live) {
      setWsConnected(false);
      return;
    }
    const ws = new WebSocket(getLogsWebSocketUrl());
    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onerror = () => setWsConnected(false);
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as {
          type?: string;
          log?: RequestLog;
        };
        if (msg.type === "request_log" && msg.log) {
          setLogs((prev) => [msg.log!, ...prev].slice(0, 100));
        }
      } catch {
        // ignore malformed frame
      }
    };
    return () => {
      ws.close();
    };
  }, [live, user]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Live Request Logs</h1>
          <p className="text-xs text-[var(--fg-muted)]">
            Real-time gateway telemetry with trace IDs, token splits, cache
            hits, and failover events
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLive((v) => !v)}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
              live
                ? "border-[#33C09E]/50 bg-[var(--accent-soft)] text-[#33C09E]"
                : "bg-[var(--surface)] text-[var(--fg-muted)]"
            }`}
          >
            {live ? (
              <Pause className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>
              {live
                ? wsConnected
                  ? "Live Stream"
                  : "Connecting..."
                : "Paused"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="flex items-center gap-1.5 rounded-md border bg-[var(--surface)] px-3 py-1.5 text-xs hover:bg-[var(--surface-muted)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-[var(--surface)] p-3">
        <div className="relative flex-1 min-w-52">
          <Search className="absolute top-2.5 left-2.5 h-3.5 w-3.5 text-[var(--fg-muted)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by employee, model, trace_id..."
            className="w-full rounded-md border bg-[var(--bg-subtle)] py-1.5 pr-3 pl-8 text-xs outline-none focus:border-[#33C09E]"
          />
        </div>
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          className="rounded-md border bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs outline-none"
        >
          <option value="">All Providers</option>
          <option value="openai">OpenAI</option>
          <option value="anthropic">Anthropic</option>
          <option value="gemini">Google Gemini</option>
          <option value="azure">Azure OpenAI</option>
          <option value="bedrock">AWS Bedrock</option>
          <option value="ollama">Local Ollama</option>
          <option value="mock">Mock</option>
          <option value="cache">Cache</option>
        </select>
        <select
          value={statusGroup}
          onChange={(e) => setStatusGroup(e.target.value)}
          className="rounded-md border bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs outline-none"
        >
          <option value="">All Statuses</option>
          <option value="2xx">2xx OK</option>
          <option value="4xx">4xx Client / Budget</option>
          <option value="5xx">5xx Upstream Error</option>
        </select>
      </div>

      {/* Log Table */}
      <div className="overflow-hidden rounded-xl border bg-[var(--surface)]">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-[var(--bg-subtle)] text-[var(--fg-muted)]">
              <tr>
                <th className="px-3 py-2.5">Time</th>
                <th className="px-3 py-2.5">Employee</th>
                <th className="px-3 py-2.5">Provider / Model</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Tokens (P/C/Tot)</th>
                <th className="px-3 py-2.5">Est. Cost</th>
                <th className="px-3 py-2.5">Latency (Overhead)</th>
                <th className="px-3 py-2.5">Flags</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="px-3 py-8 text-center text-[var(--fg-muted)]"
                  >
                    No logs match the current filters.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr
                    key={log.id}
                    onClick={() => setSelected(log)}
                    className="cursor-pointer border-b last:border-0 hover:bg-[var(--bg-subtle)]"
                  >
                    <td className="px-3 py-2 font-mono text-[11px] text-[var(--fg-muted)]">
                      {new Date(log.createdAt).toLocaleTimeString()}
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium">{log.userEmail}</div>
                      <div className="text-[10px] text-[var(--fg-muted)]">
                        {log.roleName}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono">
                      <span className="rounded border px-1.5 py-0.5 text-[10px] uppercase">
                        {log.provider}
                      </span>{" "}
                      <span>{log.model}</span>
                    </td>
                    <td className="px-3 py-2 font-mono">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                          log.statusCode < 300
                            ? "bg-[var(--accent-soft)] text-[#33C09E]"
                            : log.statusCode < 500
                              ? "bg-amber-500/15 text-amber-400"
                              : "bg-red-500/15 text-red-400"
                        }`}
                      >
                        {log.statusCode}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {log.promptTokens}/{log.completionTokens}/
                      <span className="font-semibold">{log.totalTokens}</span>
                    </td>
                    <td className="px-3 py-2 font-mono text-[#33C09E]">
                      ${(log.costUsd ?? 0).toFixed(4)}
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {log.latencyMs}ms{" "}
                      <span className="text-[var(--fg-muted)]">
                        ({log.gatewayOverheadMs}ms)
                      </span>
                    </td>
                    <td className="px-3 py-2 space-x-1">
                      {log.cacheHit && (
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] text-[#33C09E]">
                          CACHE
                        </span>
                      )}
                      {log.stream && (
                        <span className="rounded border px-1.5 py-0.5 text-[10px]">
                          SSE
                        </span>
                      )}
                      {log.failoverFrom && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-400">
                          FAILOVER:{log.failoverFrom}
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Trace Inspector Drawer */}
      {selected && (
        <div className="fixed inset-y-0 right-0 z-50 w-full max-w-md border-l bg-[var(--surface)] p-5 shadow-2xl overflow-y-auto">
          <div className="flex items-center justify-between border-b pb-3">
            <div>
              <h2 className="text-sm font-semibold">Request Trace Inspector</h2>
              <p className="font-mono text-[11px] text-[var(--fg-muted)]">
                {selected.requestId}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="rounded p-1 hover:bg-[var(--surface-muted)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <pre className="mt-4 overflow-x-auto rounded-lg border bg-[var(--bg-subtle)] p-3 font-mono text-[11px]">
            {JSON.stringify(selected, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
