"use client";

import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import { Check, Copy, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch } from "@/lib/api";
import type { SessionUser, VirtualKey } from "@/lib/types";

export default function VirtualKeysPage() {
  const { user } = useAuth();
  const [keys, setKeys] = useState<VirtualKey[]>([]);
  const [users, setUsers] = useState<SessionUser[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [rpm, setRpm] = useState("");
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    const res = await apiFetch<{ items: VirtualKey[] }>("/api/keys");
    setKeys(res.items);
    if (user.isAdmin) {
      const u = await apiFetch<{ items: SessionUser[] }>("/api/admin/users");
      setUsers(u.items);
    }
  }, [user]);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreate = async (e: FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ key: VirtualKey; rawKey: string }>(
      "/api/keys",
      {
        method: "POST",
        body: JSON.stringify({
          name: name.trim() || "virtual-key",
          ...(user?.isAdmin && ownerId ? { userId: ownerId } : {}),
          ...(rpm.trim() ? { rateLimitRpm: Number(rpm) } : {}),
        }),
      },
    );
    setCreateOpen(false);
    setName("");
    setRpm("");
    setRevealedKey(res.rawKey);
    await load();
  };

  const toggleKey = async (key: VirtualKey, enabled: boolean) => {
    await apiFetch(`/api/keys/${key.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    });
    await load();
  };

  const deleteKey = async (id: string) => {
    await apiFetch(`/api/keys/${id}`, { method: "DELETE" });
    await load();
  };

  const userMap = new Map(users.map((u) => [u.id, u]));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Virtual Keys (`sk-bf-*`)</h1>
          <p className="text-xs text-[var(--fg-muted)]">
            Scoped API keys stored as SHA-256 hashes. Use with any OpenAI SDK
            via Bearer token or `x-bf-vk`.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="flex items-center gap-1.5 rounded-md bg-[#33C09E] px-3 py-2 text-xs font-medium text-black hover:bg-[#28a688]"
        >
          <Plus className="h-3.5 w-3.5" />
          Create Virtual Key
        </button>
      </div>

      {revealedKey && (
        <div className="rounded-xl border border-[#33C09E]/50 bg-[var(--accent-soft)] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-[#33C09E]">
                New Virtual Key Created (copy now — shown only once)
              </div>
              <code className="mt-1 block font-mono text-xs">
                {revealedKey}
              </code>
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(revealedKey);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="flex items-center gap-1 rounded border bg-[var(--surface)] px-2.5 py-1.5 text-xs"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[#33C09E]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "Copied" : "Copy Key"}
            </button>
          </div>
          <pre className="mt-3 overflow-x-auto rounded border bg-[var(--surface)] p-2.5 font-mono text-[11px] text-[var(--fg-muted)]">
            {`curl -X POST http://localhost:3000/v1/chat/completions \\\n  -H "Authorization: Bearer ${revealedKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"mock/echo-fast","messages":[{"role":"user","content":"hello"}]}'`}
          </pre>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border bg-[var(--surface)]">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-[var(--bg-subtle)] text-[var(--fg-muted)]">
              <tr>
                <th className="px-4 py-2.5">Name</th>
                <th className="px-4 py-2.5">Key Prefix</th>
                {user?.isAdmin && <th className="px-4 py-2.5">Owner</th>}
                <th className="px-4 py-2.5">RPM Override</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-8 text-center text-[var(--fg-muted)]"
                  >
                    No virtual keys found.
                  </td>
                </tr>
              ) : (
                keys.map((k) => {
                  const owner = userMap.get(k.userId);
                  return (
                    <tr key={k.id} className="border-b last:border-0">
                      <td className="px-4 py-2.5 font-medium">{k.name}</td>
                      <td className="px-4 py-2.5 font-mono text-[#33C09E]">
                        {k.keyPrefix}
                      </td>
                      {user?.isAdmin && (
                        <td className="px-4 py-2.5 text-[var(--fg-muted)]">
                          {owner?.email ?? k.userId}
                        </td>
                      )}
                      <td className="px-4 py-2.5 font-mono">
                        {k.rateLimitRpm ?? "Role default"}
                      </td>
                      <td className="px-4 py-2.5">
                        <Switch.Root
                          checked={k.enabled}
                          onCheckedChange={(val) => void toggleKey(k, val)}
                          className="h-5 w-9 rounded-full bg-[var(--surface-muted)] p-0.5 transition-colors data-[state=checked]:bg-[#33C09E]"
                        >
                          <Switch.Thumb className="block h-4 w-4 rounded-full bg-white transition-transform data-[state=checked]:translate-x-4" />
                        </Switch.Root>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void deleteKey(k.id)}
                          className="rounded p-1 text-[var(--fg-muted)] hover:bg-red-500/15 hover:text-red-400"
                          title="Revoke key"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
          <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-[var(--surface)] p-5 shadow-2xl">
            <Dialog.Title className="text-base font-semibold">
              Create Virtual Key
            </Dialog.Title>
            <form onSubmit={(e) => void onCreate(e)} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                  Key Label
                </label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="cursor-ide-key"
                  className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
                />
              </div>
              {user?.isAdmin && (
                <div>
                  <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                    Assign to Employee (optional)
                  </label>
                  <select
                    value={ownerId}
                    onChange={(e) => setOwnerId(e.target.value)}
                    className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none"
                  >
                    <option value="">Myself ({user.email})</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                  Custom Rate Limit RPM (optional)
                </label>
                <input
                  type="number"
                  min={1}
                  value={rpm}
                  onChange={(e) => setRpm(e.target.value)}
                  placeholder="Leave blank for role default"
                  className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 font-mono text-sm outline-none focus:border-[#33C09E]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="rounded-md border px-3 py-1.5 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-md bg-[#33C09E] px-3 py-1.5 text-xs font-medium text-black hover:bg-[#28a688]"
                >
                  Generate Key
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
