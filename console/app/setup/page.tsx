"use client";

import { Check, Copy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch } from "@/lib/api";

export default function SetupPage() {
  const router = useRouter();
  const { refresh } = useAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [initialKey, setInitialKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ initialVirtualKey: string }>(
        "/api/auth/setup",
        {
          method: "POST",
          body: JSON.stringify({ name, email, password }),
        },
      );
      setInitialKey(res.initialVirtualKey);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Setup failed");
    } finally {
      setSubmitting(false);
    }
  };

  if (initialKey) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg-subtle)] p-4">
        <div className="w-full max-w-lg rounded-xl border bg-[var(--surface)] p-6 shadow-sm">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#33C09E] font-mono font-bold text-black">
              B
            </div>
            <div>
              <h1 className="text-lg font-semibold">
                Gateway Initialized Successfully
              </h1>
              <p className="text-xs text-[var(--fg-muted)]">
                Save your initial Admin Virtual Key (`sk-bf-*`). It is shown
                only once.
              </p>
            </div>
          </div>

          <div className="mt-5 flex items-center justify-between gap-2 rounded-lg border bg-[var(--bg-subtle)] p-3">
            <code className="truncate font-mono text-xs text-[#33C09E]">
              {initialKey}
            </code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(initialKey);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="flex shrink-0 items-center gap-1 rounded border px-2.5 py-1 text-xs hover:bg-[var(--surface-muted)]"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[#33C09E]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <button
            type="button"
            onClick={() => router.push("/providers")}
            className="mt-5 w-full rounded-md bg-[#33C09E] px-4 py-2 text-sm font-medium text-black hover:bg-[#28a688]"
          >
            Continue to Provider Setup
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-subtle)] p-4">
      <div className="w-full max-w-md rounded-xl border bg-[var(--surface)] p-6 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#33C09E] font-mono text-base font-bold text-black">
            B
          </div>
          <div>
            <h1 className="text-lg font-semibold">
              Initialize TokenToll Gateway
            </h1>
            <p className="text-xs text-[var(--fg-muted)]">
              Create your root Enterprise Admin account
            </p>
          </div>
        </div>

        <form onSubmit={(e) => void onSubmit(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">
              Full Name
            </label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Alex Rivera"
              className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">
              Admin Email
            </label>
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@company.com"
              className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--fg-muted)]">
              Password (min 6 chars)
            </label>
            <input
              required
              type="password"
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
            />
          </div>

          {error && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {error}
            </div>
          )}

          <button
            disabled={submitting}
            type="submit"
            className="w-full rounded-md bg-[#33C09E] px-4 py-2 text-sm font-medium text-black hover:bg-[#28a688] disabled:opacity-60"
          >
            {submitting ? "Initializing..." : "Create Admin & Launch Gateway"}
          </button>
        </form>
      </div>
    </div>
  );
}
