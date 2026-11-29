"use client";

import * as Tabs from "@radix-ui/react-tabs";
import { Check, Plus, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch, formatTokens } from "@/lib/api";
import type {
  BudgetRequest,
  BudgetWindow,
  RoleRecord,
  SessionUser,
} from "@/lib/types";

export default function BudgetsPage() {
  const { user } = useAuth();
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [users, setUsers] = useState<SessionUser[]>([]);
  const [requests, setRequests] = useState<BudgetRequest[]>([]);

  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleLimit, setNewRoleLimit] = useState("150000");
  const [newRoleWindow, setNewRoleWindow] = useState<BudgetWindow>("monthly");
  const [newRoleModels, setNewRoleModels] = useState(
    "gemini/*, ollama/*, mock/*",
  );
  const [newRoleRpm, setNewRoleRpm] = useState("60");

  const [overrideEdits, setOverrideEdits] = useState<Record<string, string>>(
    {},
  );
  const [roleEdits, setRoleEdits] = useState<
    Record<
      string,
      {
        limit: string;
        window: BudgetWindow;
        models: string;
        rpm: string;
      }
    >
  >({});

  const load = useCallback(async () => {
    if (!user) return;
    if (!user.isAdmin) {
      const reqs = await apiFetch<{ items: BudgetRequest[] }>(
        "/api/me/budget-requests",
      );
      setRequests(reqs.items);
      return;
    }
    const [r, u, br] = await Promise.all([
      apiFetch<{ items: RoleRecord[] }>("/api/admin/roles"),
      apiFetch<{ items: SessionUser[] }>("/api/admin/users"),
      apiFetch<{ items: BudgetRequest[] }>("/api/admin/budget-requests"),
    ]);
    setRoles(r.items);
    setUsers(u.items);
    setRequests(br.items);

    const nextRoles: typeof roleEdits = {};
    for (const role of r.items) {
      nextRoles[role.id] = {
        limit:
          role.defaultTokenLimit === null ? "" : String(role.defaultTokenLimit),
        window: role.budgetWindow,
        models: role.allowedModels.join(", "),
        rpm: String(role.rateLimitRpm),
      };
    }
    setRoleEdits(nextRoles);

    const nextOverrides: Record<string, string> = {};
    for (const emp of u.items) {
      nextOverrides[emp.id] =
        emp.tokenLimitOverride === null ? "" : String(emp.tokenLimitOverride);
    }
    setOverrideEdits(nextOverrides);
  }, [user]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!user) return null;

  if (!user.isAdmin) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold">My Role Policy & Token Budget</h1>
        <div className="rounded-xl border bg-[var(--surface)] p-5 text-xs space-y-2">
          <div className="flex justify-between">
            <span className="text-[var(--fg-muted)]">Role</span>
            <span className="font-semibold text-[#33C09E]">
              {user.roleName}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--fg-muted)]">Effective Token Cap</span>
            <span className="font-mono">
              {formatTokens(user.effectiveTokenLimit)} / {user.budgetWindow}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--fg-muted)]">Tokens Used</span>
            <span className="font-mono">{formatTokens(user.tokensUsed)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--fg-muted)]">Rate Limit</span>
            <span className="font-mono">{user.rateLimitRpm} RPM</span>
          </div>
        </div>
        <div className="rounded-xl border bg-[var(--surface)] p-5">
          <h2 className="text-sm font-semibold">My Budget Requests</h2>
          <div className="mt-3 space-y-2 text-xs">
            {requests.map((r) => (
              <div
                key={r.id}
                className="flex items-center justify-between rounded border bg-[var(--bg-subtle)] p-2.5"
              >
                <div>
                  <span className="font-mono font-semibold">
                    +{formatTokens(r.requestedTokens)}
                  </span>{" "}
                  — {r.reason}
                </div>
                <span className="uppercase text-[11px] font-medium">
                  {r.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const createRole = async (e: FormEvent) => {
    e.preventDefault();
    await apiFetch("/api/admin/roles", {
      method: "POST",
      body: JSON.stringify({
        name: newRoleName,
        defaultTokenLimit: newRoleLimit.trim() ? Number(newRoleLimit) : null,
        budgetWindow: newRoleWindow,
        allowedModels: newRoleModels
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        rateLimitRpm: Number(newRoleRpm || 60),
      }),
    });
    setNewRoleName("");
    await load();
  };

  const saveRole = async (id: string) => {
    const edit = roleEdits[id];
    if (!edit) return;
    await apiFetch(`/api/admin/roles/${id}`, {
      method: "PATCH",
      body: JSON.stringify({
        defaultTokenLimit: edit.limit.trim() ? Number(edit.limit) : null,
        budgetWindow: edit.window,
        allowedModels: edit.models
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        rateLimitRpm: Number(edit.rpm || 60),
      }),
    });
    await load();
  };

  const saveOverride = async (userId: string) => {
    const raw = overrideEdits[userId] ?? "";
    await apiFetch(`/api/admin/users/${userId}`, {
      method: "PATCH",
      body: JSON.stringify({
        tokenLimitOverride: raw.trim() ? Number(raw) : null,
      }),
    });
    await load();
  };

  const resetUserUsage = async (userId: string) => {
    await apiFetch(`/api/admin/users/${userId}`, {
      method: "PATCH",
      body: JSON.stringify({ resetUsage: true }),
    });
    await load();
  };

  const resolveRequest = async (
    id: string,
    decision: "approved" | "denied",
  ) => {
    await apiFetch(`/api/admin/budget-requests/${id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    });
    await load();
  };

  const pendingCount = requests.filter((r) => r.status === "pending").length;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">
          Role Policies, Token Budgets & Approvals
        </h1>
        <p className="text-xs text-[var(--fg-muted)]">
          Set default token quotas & model allowlists per role, override
          individual employee caps, and review top-up requests
        </p>
      </div>

      <Tabs.Root defaultValue="roles" className="space-y-4">
        <Tabs.List className="inline-flex rounded-lg border bg-[var(--surface)] p-1 text-xs">
          <Tabs.Trigger
            value="roles"
            className="rounded-md px-3 py-1.5 font-medium text-[var(--fg-muted)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[#33C09E]"
          >
            Role Policies
          </Tabs.Trigger>
          <Tabs.Trigger
            value="employees"
            className="rounded-md px-3 py-1.5 font-medium text-[var(--fg-muted)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[#33C09E]"
          >
            Employee Overrides
          </Tabs.Trigger>
          <Tabs.Trigger
            value="approvals"
            className="rounded-md px-3 py-1.5 font-medium text-[var(--fg-muted)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[#33C09E]"
          >
            Top-Up Requests {pendingCount > 0 ? `(${pendingCount})` : ""}
          </Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="roles" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            {roles.map((r) => {
              const edit = roleEdits[r.id];
              if (!edit) return null;
              return (
                <div
                  key={r.id}
                  className="rounded-xl border bg-[var(--surface)] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold uppercase text-sm text-[#33C09E]">
                      {r.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => void saveRole(r.id)}
                      className="rounded-md bg-[#33C09E] px-3 py-1 text-xs font-medium text-black hover:bg-[#28a688]"
                    >
                      Save Policy
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <label className="mb-1 block text-[var(--fg-muted)]">
                        Token Limit
                      </label>
                      <input
                        value={edit.limit}
                        onChange={(e) =>
                          setRoleEdits((prev) => ({
                            ...prev,
                            [r.id]: { ...edit, limit: e.target.value },
                          }))
                        }
                        placeholder="Unlimited"
                        className="w-full rounded border bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[var(--fg-muted)]">
                        Window
                      </label>
                      <select
                        value={edit.window}
                        onChange={(e) =>
                          setRoleEdits((prev) => ({
                            ...prev,
                            [r.id]: {
                              ...edit,
                              window: e.target.value as BudgetWindow,
                            },
                          }))
                        }
                        className="w-full rounded border bg-[var(--bg-subtle)] px-2 py-1.5"
                      >
                        <option value="monthly">Monthly</option>
                        <option value="daily">Daily</option>
                        <option value="unlimited">Unlimited</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[var(--fg-muted)]">
                        RPM Limit
                      </label>
                      <input
                        type="number"
                        value={edit.rpm}
                        onChange={(e) =>
                          setRoleEdits((prev) => ({
                            ...prev,
                            [r.id]: { ...edit, rpm: e.target.value },
                          }))
                        }
                        className="w-full rounded border bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                  <div className="text-xs">
                    <label className="mb-1 block text-[var(--fg-muted)]">
                      Allowed Models (glob patterns, comma-separated)
                    </label>
                    <input
                      value={edit.models}
                      onChange={(e) =>
                        setRoleEdits((prev) => ({
                          ...prev,
                          [r.id]: { ...edit, models: e.target.value },
                        }))
                      }
                      className="w-full rounded border bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <form
            onSubmit={(e) => void createRole(e)}
            className="rounded-xl border bg-[var(--surface)] p-4 space-y-3"
          >
            <h2 className="text-sm font-semibold">Create Custom Role</h2>
            <div className="grid gap-2 sm:grid-cols-5 text-xs">
              <input
                required
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                placeholder="role-name (e.g. intern)"
                className="rounded border bg-[var(--bg-subtle)] px-2.5 py-1.5"
              />
              <input
                value={newRoleLimit}
                onChange={(e) => setNewRoleLimit(e.target.value)}
                placeholder="Token cap"
                className="rounded border bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono"
              />
              <select
                value={newRoleWindow}
                onChange={(e) =>
                  setNewRoleWindow(e.target.value as BudgetWindow)
                }
                className="rounded border bg-[var(--bg-subtle)] px-2 py-1.5"
              >
                <option value="monthly">Monthly</option>
                <option value="daily">Daily</option>
                <option value="unlimited">Unlimited</option>
              </select>
              <input
                value={newRoleModels}
                onChange={(e) => setNewRoleModels(e.target.value)}
                placeholder="Allowed models"
                className="rounded border bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  value={newRoleRpm}
                  onChange={(e) => setNewRoleRpm(e.target.value)}
                  className="w-20 rounded border bg-[var(--bg-subtle)] px-2 py-1.5 font-mono"
                />
                <button
                  type="submit"
                  className="flex flex-1 items-center justify-center gap-1 rounded bg-[#33C09E] px-3 py-1.5 font-medium text-black hover:bg-[#28a688]"
                >
                  <Plus className="h-3.5 w-3.5" /> Add
                </button>
              </div>
            </div>
          </form>
        </Tabs.Content>

        <Tabs.Content value="employees">
          <div className="overflow-hidden rounded-xl border bg-[var(--surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-[var(--bg-subtle)] text-[var(--fg-muted)]">
                <tr>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Role</th>
                  <th className="px-4 py-2.5">Used</th>
                  <th className="px-4 py-2.5">Override Token Cap</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((emp) => (
                  <tr key={emp.id} className="border-b last:border-0">
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{emp.name}</div>
                      <div className="text-[11px] text-[var(--fg-muted)]">
                        {emp.email}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">{emp.roleName}</td>
                    <td className="px-4 py-2.5 font-mono">
                      {formatTokens(emp.tokensUsed)} /{" "}
                      {formatTokens(emp.effectiveTokenLimit)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <input
                          value={overrideEdits[emp.id] ?? ""}
                          onChange={(e) =>
                            setOverrideEdits((prev) => ({
                              ...prev,
                              [emp.id]: e.target.value,
                            }))
                          }
                          placeholder="Role default"
                          className="w-32 rounded border bg-[var(--bg-subtle)] px-2 py-1 font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => void saveOverride(emp.id)}
                          className="rounded border px-2 py-1 hover:bg-[var(--surface-muted)]"
                        >
                          Apply
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void resetUserUsage(emp.id)}
                        className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] hover:bg-[var(--surface-muted)]"
                      >
                        <RotateCcw className="h-3 w-3" /> Reset Counter
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Tabs.Content>

        <Tabs.Content value="approvals">
          <div className="overflow-hidden rounded-xl border bg-[var(--surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-[var(--bg-subtle)] text-[var(--fg-muted)]">
                <tr>
                  <th className="px-4 py-2.5">Employee</th>
                  <th className="px-4 py-2.5">Requested</th>
                  <th className="px-4 py-2.5">Reason</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Decision</th>
                </tr>
              </thead>
              <tbody>
                {requests.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-4 py-8 text-center text-[var(--fg-muted)]"
                    >
                      No token increase requests yet.
                    </td>
                  </tr>
                ) : (
                  requests.map((r) => (
                    <tr key={r.id} className="border-b last:border-0">
                      <td className="px-4 py-2.5">
                        <div className="font-medium">{r.userName}</div>
                        <div className="text-[11px] text-[var(--fg-muted)]">
                          {r.userEmail} ({r.roleName})
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#33C09E]">
                        +{formatTokens(r.requestedTokens)}
                      </td>
                      <td className="px-4 py-2.5">{r.reason}</td>
                      <td className="px-4 py-2.5 uppercase font-semibold text-[11px]">
                        {r.status}
                      </td>
                      <td className="px-4 py-2.5 text-right space-x-1">
                        {r.status === "pending" && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void resolveRequest(r.id, "approved")
                              }
                              className="inline-flex items-center gap-1 rounded bg-[#33C09E] px-2.5 py-1 text-black font-medium"
                            >
                              <Check className="h-3 w-3" /> Approve
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void resolveRequest(r.id, "denied")
                              }
                              className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-red-400"
                            >
                              <X className="h-3 w-3" /> Deny
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
