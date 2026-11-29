"use client";

import { Check, Copy } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch, formatTokens } from "@/lib/api";

interface InviteInfo {
  email: string;
  name: string;
  roleName: string;
  defaultTokenLimit: number | null;
  budgetWindow: string;
  usable: boolean;
  status: string;
}

export default function AcceptInvitePage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const { refresh } = useAuth();
  const token = params.token;

  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [virtualKey, setVirtualKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    apiFetch<InviteInfo>(`/api/auth/invite/${encodeURIComponent(token)}`)
      .then((data) => {
        setInvite(data);
        setName(data.name);
      })
      .catch((err) =>
        setLoadError(
          err instanceof Error ? err.message : "Failed to load invite",
        ),
      );
  }, [token]);

  const onAccept = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ initialVirtualKey: string }>(
        "/api/auth/accept-invite",
        {
          method: "POST",
          body: JSON.stringify({ token, name, password }),
        },
      );
      setVirtualKey(res.initialVirtualKey);
      await refresh();
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Failed to accept invite",
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (virtualKey) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-subtle)] p-4">
        <div className="w-full max-w-lg rounded-xl border bg-[var(--surface)] p-6 shadow-sm">
          <h1 className="text-lg font-semibold">
            Welcome to TokenToll Gateway
          </h1>
          <p className="mt-1 text-xs text-[var(--fg-muted)]">
            Your account is active. Copy your personal Virtual Key below—it will
            not be shown again.
          </p>

          <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border bg-[var(--bg-subtle)] p-3">
            <code className="truncate font-mono text-xs text-[#33C09E]">
              {virtualKey}
            </code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(virtualKey);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="flex items-center gap-1 rounded border px-2.5 py-1 text-xs hover:bg-[var(--surface-muted)]"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[#33C09E]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <pre className="mt-4 overflow-x-auto rounded-lg border bg-[var(--bg-subtle)] p-3 font-mono text-[11px] text-[var(--fg-muted)]">
            {`from openai import OpenAI\nclient = OpenAI(api_key="${virtualKey}", base_url="http://localhost:3000/v1")`}
          </pre>

          <button
            type="button"
            onClick={() => router.replace("/")}
            className="mt-5 w-full rounded-md bg-[#33C09E] px-4 py-2 text-sm font-medium text-black hover:bg-[#28a688]"
          >
            Open My Employee Portal
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-subtle)] p-4">
      <div className="w-full max-w-md rounded-xl border bg-[var(--surface)] p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#33C09E] font-mono font-bold text-black">
            B
          </div>
          <div>
            <h1 className="text-lg font-semibold">Accept Team Invitation</h1>
            <p className="text-xs text-[var(--fg-muted)]">
              Onboard to TokenToll AI Gateway
            </p>
          </div>
        </div>

        {loadError && (
          <div className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {loadError}
          </div>
        )}

        {invite && !invite.usable && (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-400">
            This invitation is {invite.status} and cannot be used.
          </div>
        )}

        {invite && invite.usable && (
          <form onSubmit={(e) => void onAccept(e)} className="space-y-4">
            <div className="rounded-lg border bg-[var(--bg-subtle)] p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-[var(--fg-muted)]">Email</span>
                <span className="font-mono">{invite.email}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--fg-muted)]">Assigned Role</span>
                <span className="font-semibold text-[#33C09E]">
                  {invite.roleName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--fg-muted)]">Token Budget</span>
                <span className="font-mono">
                  {formatTokens(invite.defaultTokenLimit)} /{" "}
                  {invite.budgetWindow}
                </span>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">
                Display Name
              </label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">
                Set Password (min 6 chars)
              </label>
              <input
                required
                type="password"
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
              />
            </div>

            {submitError && (
              <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {submitError}
              </div>
            )}

            <button
              disabled={submitting}
              type="submit"
              className="w-full rounded-md bg-[#33C09E] px-4 py-2 text-sm font-medium text-black hover:bg-[#28a688] disabled:opacity-60"
            >
              {submitting ? "Activating..." : "Activate Account & Get Key"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
