"use client";

import * as Switch from "@radix-ui/react-switch";
import { CheckCircle2, KeyRound, Play, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch } from "@/lib/api";
import type { ProviderConfig, ProviderKind } from "@/lib/types";

interface DraftState {
  apiKey: string;
  baseUrl: string;
  enabled: boolean;
  priority: number;
  modelsText: string;
}

export default function ProvidersPage() {
  const { user } = useAuth();
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [drafts, setDrafts] = useState<Record<string, DraftState>>({});
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string; discoveredModels: string[] }>
  >({});
  const [saving, setSaving] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<{ items: ProviderConfig[] }>(
      "/api/admin/providers",
    );
    setProviders(res.items);
    const nextDrafts: Record<string, DraftState> = {};
    for (const p of res.items) {
      nextDrafts[p.provider] = {
        apiKey: "",
        baseUrl: p.baseUrl ?? "",
        enabled: p.enabled,
        priority: p.priority,
        modelsText: p.models.join(", "),
      };
    }
    setDrafts(nextDrafts);
  }, []);

  useEffect(() => {
    if (user?.isAdmin) {
      void load();
    }
  }, [load, user]);

  if (!user?.isAdmin) {
    return (
      <div className="rounded-xl border bg-[var(--surface)] p-6 text-sm text-[var(--fg-muted)]">
        Admin access required to manage provider keys.
      </div>
    );
  }

  const saveProvider = async (kind: ProviderKind) => {
    const d = drafts[kind];
    if (!d) return;
    setSaving(kind);
    try {
      await apiFetch(`/api/admin/providers/${kind}`, {
        method: "PUT",
        body: JSON.stringify({
          ...(d.apiKey.trim() ? { apiKey: d.apiKey.trim() } : {}),
          baseUrl: d.baseUrl.trim() || null,
          enabled: d.enabled,
          priority: Number(d.priority),
          models: d.modelsText
            .split(",")
            .map((m) => m.trim())
            .filter(Boolean),
        }),
      });
      await load();
    } finally {
      setSaving(null);
    }
  };

  const testProvider = async (kind: ProviderKind) => {
    const d = drafts[kind];
    setTesting(kind);
    try {
      const res = await apiFetch<{
        ok: boolean;
        message: string;
        discoveredModels: string[];
      }>(`/api/admin/providers/${kind}/test`, {
        method: "POST",
        body: JSON.stringify({
          ...(d?.apiKey.trim() ? { apiKey: d.apiKey.trim() } : {}),
          ...(d?.baseUrl.trim() ? { baseUrl: d.baseUrl.trim() } : {}),
        }),
      });
      setTestResults((prev) => ({ ...prev, [kind]: res }));
      if (res.ok && res.discoveredModels.length > 0 && d) {
        setDrafts((prev) => ({
          ...prev,
          [kind]: {
            ...d,
            modelsText: res.discoveredModels.slice(0, 12).join(", "),
          },
        }));
      }
      await load();
    } finally {
      setTesting(null);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">AI Providers & Failover</h1>
        <p className="text-xs text-[var(--fg-muted)]">
          API keys are encrypted at rest with AES-256-GCM. Lower priority number
          = primary route; remaining enabled providers act as automatic
          failover.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {providers.map((p) => {
          const d = drafts[p.provider];
          if (!d) return null;
          const test = testResults[p.provider];
          return (
            <div
              key={p.id}
              className="rounded-xl border bg-[var(--surface)] p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold">{p.displayName}</h2>
                    <span className="rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--fg-muted)]">
                      {p.provider}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--fg-muted)]">
                    {p.hasApiKey
                      ? `Encrypted key stored (••••${p.keyLast4})`
                      : p.provider === "ollama" || p.provider === "mock"
                        ? "No API key required"
                        : "No API key configured"}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-[var(--fg-muted)]">
                    {d.enabled ? "Enabled" : "Disabled"}
                  </span>
                  <Switch.Root
                    checked={d.enabled}
                    onCheckedChange={(checked) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [p.provider]: { ...d, enabled: checked },
                      }))
                    }
                    className="h-5 w-9 rounded-full bg-[var(--surface-muted)] p-0.5 transition-colors data-[state=checked]:bg-[#33C09E]"
                  >
                    <Switch.Thumb className="block h-4 w-4 rounded-full bg-white transition-transform data-[state=checked]:translate-x-4" />
                  </Switch.Root>
                </div>
              </div>

              <div className="space-y-3">
                {p.provider !== "mock" && (
                  <div>
                    <label className="mb-1 flex items-center gap-1 text-xs text-[var(--fg-muted)]">
                      <KeyRound className="h-3 w-3" />
                      API Key{" "}
                      {p.hasApiKey ? "(leave blank to keep encrypted key)" : ""}
                    </label>
                    <input
                      type="password"
                      value={d.apiKey}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [p.provider]: { ...d, apiKey: e.target.value },
                        }))
                      }
                      placeholder={
                        p.provider === "ollama"
                          ? "Optional bearer token"
                          : "Paste new provider API key..."
                      }
                      className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs outline-none focus:border-[#33C09E]"
                    />
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                      Base URL
                    </label>
                    <input
                      value={d.baseUrl}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [p.provider]: { ...d, baseUrl: e.target.value },
                        }))
                      }
                      className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs outline-none focus:border-[#33C09E]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                      Priority
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={999}
                      value={d.priority}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [p.provider]: {
                            ...d,
                            priority: Number(e.target.value),
                          },
                        }))
                      }
                      className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs outline-none focus:border-[#33C09E]"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                    Enabled Models (comma-separated)
                  </label>
                  <input
                    value={d.modelsText}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [p.provider]: { ...d, modelsText: e.target.value },
                      }))
                    }
                    className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs outline-none focus:border-[#33C09E]"
                  />
                </div>
              </div>

              {(test || p.lastTestStatus) && (
                <div className="flex items-center gap-2 rounded-lg border bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                  {test ? (
                    test.ok ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[#33C09E]" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 text-red-400" />
                    )
                  ) : null}
                  <span className="truncate font-mono text-[11px]">
                    {test?.message ?? p.lastTestStatus}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={testing === p.provider}
                  onClick={() => void testProvider(p.provider)}
                  className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs hover:bg-[var(--surface-muted)] disabled:opacity-60"
                >
                  <Play className="h-3.5 w-3.5" />
                  {testing === p.provider ? "Testing..." : "Test Connection"}
                </button>
                <button
                  type="button"
                  disabled={saving === p.provider}
                  onClick={() => void saveProvider(p.provider)}
                  className="rounded-md bg-[#33C09E] px-3 py-1.5 text-xs font-medium text-black hover:bg-[#28a688] disabled:opacity-60"
                >
                  {saving === p.provider ? "Saving..." : "Save Provider"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
