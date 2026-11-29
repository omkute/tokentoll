"use client";

import { Check, Copy, Mail, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch, formatTokens } from "@/lib/api";
import type { InviteRecord, RoleRecord, SessionUser } from "@/lib/types";

export default function TeamPage() {
  const { user } = useAuth();
  const [users, setUsers] = useState<SessionUser[]>([]);
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [invites, setInvites] = useState<InviteRecord[]>([]);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [roleId, setRoleId] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [u, r, inv] = await Promise.all([
      apiFetch<{ items: SessionUser[] }>("/api/admin/users"),
      apiFetch<{ items: RoleRecord[] }>("/api/admin/roles"),
      apiFetch<{ items: InviteRecord[] }>("/api/admin/invites"),
    ]);
    setUsers(u.items);
    setRoles(r.items);
    setInvites(inv.items);
    if (!roleId) {
      const eng = r.items.find((role) => role.name === "engineer");
      if (eng) setRoleId(eng.id);
    }
  }, [roleId]);

  useEffect(() => {
    if (user?.isAdmin) {
      void load();
    }
  }, [load, user]);

  if (!user?.isAdmin) {
    return (
      <div className="rounded-xl border bg-[var(--surface)] p-6 text-sm text-[var(--fg-muted)]">
        Admin access required to manage team members and invites.
      </div>
    );
  }

  const sendInvite = async (e: FormEvent) => {
    e.preventDefault();
    setNote(null);
    const res = await apiFetch<{ invite: InviteRecord; deliveryNote: string }>(
      "/api/admin/invites",
      {
        method: "POST",
        body: JSON.stringify({ email, name, roleId }),
      },
    );
    setEmail("");
    setName("");
    setNote(res.deliveryNote);
    await load();
  };

  const changeRole = async (userId: string, nextRoleId: string) => {
    await apiFetch(`/api/admin/users/${userId}`, {
      method: "PATCH",
      body: JSON.stringify({ roleId: nextRoleId }),
    });
    await load();
  };

  const toggleStatus = async (emp: SessionUser) => {
    await apiFetch(`/api/admin/users/${emp.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: emp.status === "active" ? "disabled" : "active",
      }),
    });
    await load();
  };

  const revokeInvite = async (id: string) => {
    await apiFetch(`/api/admin/invites/${id}`, { method: "DELETE" });
    await load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Team Members & Email Invites</h1>
        <p className="text-xs text-[var(--fg-muted)]">
          Invite employees via email with an assigned role and token budget.
          Links are sent via SMTP and also captured in the Dev Outbox below.
        </p>
      </div>

      {/* Invite Form */}
      <form
        onSubmit={(e) => void sendInvite(e)}
        className="rounded-xl border bg-[var(--surface)] p-4 space-y-3"
      >
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Mail className="h-4 w-4 text-[#33C09E]" />
          <span>Invite Team Member</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-4 text-xs">
          <input
            required
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="employee@company.com"
            className="rounded-md border bg-[var(--bg-subtle)] px-3 py-2 outline-none focus:border-[#33C09E]"
          />
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full Name (optional)"
            className="rounded-md border bg-[var(--bg-subtle)] px-3 py-2 outline-none focus:border-[#33C09E]"
          />
          <select
            value={roleId}
            onChange={(e) => setRoleId(e.target.value)}
            className="rounded-md border bg-[var(--bg-subtle)] px-3 py-2 outline-none"
          >
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({formatTokens(r.defaultTokenLimit)})
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="rounded-md bg-[#33C09E] px-4 py-2 font-medium text-black hover:bg-[#28a688]"
          >
            Send Email Invite
          </button>
        </div>
        {note && (
          <div className="rounded border border-[#33C09E]/40 bg-[var(--accent-soft)] px-3 py-2 text-xs text-[#33C09E]">
            {note}
          </div>
        )}
      </form>

      {/* Dev Outbox / Invites */}
      <div className="overflow-hidden rounded-xl border bg-[var(--surface)]">
        <div className="border-b px-4 py-3 text-sm font-semibold">
          Invitations & Dev Outbox
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-[var(--bg-subtle)] text-[var(--fg-muted)]">
              <tr>
                <th className="px-4 py-2">Invitee</th>
                <th className="px-4 py-2">Role</th>
                <th className="px-4 py-2">Delivery</th>
                <th className="px-4 py-2">Onboarding Link</th>
                <th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {invites.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-6 text-center text-[var(--fg-muted)]"
                  >
                    No invitations created yet.
                  </td>
                </tr>
              ) : (
                invites.map((inv) => (
                  <tr key={inv.id} className="border-b last:border-0">
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{inv.name}</div>
                      <div className="text-[11px] text-[var(--fg-muted)]">
                        {inv.email}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">{inv.roleName}</td>
                    <td className="px-4 py-2.5">
                      <span className="rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase">
                        {inv.deliveryStatus}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(
                            inv.inviteUrlPreview,
                          );
                          setCopiedId(inv.id);
                          setTimeout(() => setCopiedId(null), 1500);
                        }}
                        className="inline-flex items-center gap-1 rounded border bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px] hover:border-[#33C09E]"
                      >
                        {copiedId === inv.id ? (
                          <Check className="h-3 w-3 text-[#33C09E]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedId === inv.id
                          ? "Copied URL"
                          : "Copy Invite Link"}
                      </button>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {inv.deliveryStatus !== "accepted" &&
                        inv.deliveryStatus !== "revoked" && (
                          <button
                            type="button"
                            onClick={() => void revokeInvite(inv.id)}
                            className="rounded p-1 text-[var(--fg-muted)] hover:bg-red-500/15 hover:text-red-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Directory */}
      <div className="overflow-hidden rounded-xl border bg-[var(--surface)]">
        <div className="border-b px-4 py-3 text-sm font-semibold">
          Active Team Directory
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-[var(--bg-subtle)] text-[var(--fg-muted)]">
              <tr>
                <th className="px-4 py-2">Member</th>
                <th className="px-4 py-2">Role</th>
                <th className="px-4 py-2">Tokens Used</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2 text-right">Access</th>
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
                  <td className="px-4 py-2.5">
                    <select
                      disabled={emp.isAdmin}
                      value={emp.roleId}
                      onChange={(e) => void changeRole(emp.id, e.target.value)}
                      className="rounded border bg-[var(--bg-subtle)] px-2 py-1"
                    >
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-2.5 font-mono">
                    {formatTokens(emp.tokensUsed)} /{" "}
                    {formatTokens(emp.effectiveTokenLimit)}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        emp.status === "active"
                          ? "bg-[var(--accent-soft)] text-[#33C09E]"
                          : "bg-red-500/15 text-red-400"
                      }`}
                    >
                      {emp.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {!emp.isAdmin && (
                      <button
                        type="button"
                        onClick={() => void toggleStatus(emp)}
                        className="rounded border px-2.5 py-1 hover:bg-[var(--surface-muted)]"
                      >
                        {emp.status === "active" ? "Disable" : "Enable"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
