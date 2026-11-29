"use client";

import * as Tabs from "@radix-ui/react-tabs";
import { Gauge, Play, Send } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useAuth } from "@/components/auth-provider";
import { apiFetch } from "@/lib/api";
import type { BenchmarkReport } from "@/lib/types";

export default function PlaygroundPage() {
  const { user } = useAuth();
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("mock/echo-fast");
  const [prompt, setPrompt] = useState(
    "Explain why an enterprise AI gateway enforces token budgets.",
  );
  const [stream, setStream] = useState(true);
  const [responseText, setResponseText] = useState("");
  const [meta, setMeta] = useState<string | null>(null);
  const [runningChat, setRunningChat] = useState(false);

  const [benchModel, setBenchModel] = useState("mock/echo-fast");
  const [benchRequests, setBenchRequests] = useState("500");
  const [benchConcurrency, setBenchConcurrency] = useState("50");
  const [benchCache, setBenchCache] = useState(false);
  const [benchRunning, setBenchRunning] = useState(false);
  const [benchReport, setBenchReport] = useState<BenchmarkReport | null>(null);

  const runChat = async (e: FormEvent) => {
    e.preventDefault();
    setRunningChat(true);
    setResponseText("");
    setMeta(null);

    try {
      const res = await fetch("/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          model,
          stream,
          messages: [{ role: "user", content: prompt }],
        }),
      });

      if (!res.ok) {
        const text = await res.text();
        setResponseText(`HTTP ${res.status}: ${text}`);
        return;
      }

      const providerUsed = res.headers.get("x-provider-used") ?? "gateway";
      const cacheState = res.headers.get("x-cache") ?? "MISS";
      const traceId = res.headers.get("x-trace-id") ?? "-";
      setMeta(
        `provider=${providerUsed} · cache=${cacheState} · trace=${traceId.slice(0, 12)}`,
      );

      if (!stream || !res.body) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { total_tokens?: number };
        };
        setResponseText(json.choices?.[0]?.message?.content ?? "");
        if (json.usage?.total_tokens) {
          setMeta((m) => `${m} · tokens=${json.usage?.total_tokens}`);
        }
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") continue;
          try {
            const chunk = JSON.parse(payload) as {
              choices?: Array<{ delta?: { content?: string } }>;
            };
            const delta = chunk.choices?.[0]?.delta?.content;
            if (delta) {
              setResponseText((prev) => prev + delta);
            }
          } catch {
            // ignore
          }
        }
      }
    } finally {
      setRunningChat(false);
    }
  };

  const runBenchmark = async (e: FormEvent) => {
    e.preventDefault();
    setBenchRunning(true);
    try {
      const report = await apiFetch<BenchmarkReport>("/api/admin/benchmark", {
        method: "POST",
        body: JSON.stringify({
          model: benchModel,
          requests: Number(benchRequests),
          concurrency: Number(benchConcurrency),
          useCache: benchCache,
        }),
      });
      setBenchReport(report);
    } finally {
      setBenchRunning(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">
          Model Playground & Gateway Benchmark
        </h1>
        <p className="text-xs text-[var(--fg-muted)]">
          Test live OpenAI/Gemini/Ollama completions via your virtual key or
          benchmark gateway RPS and latency overhead
        </p>
      </div>

      <Tabs.Root defaultValue="chat" className="space-y-4">
        <Tabs.List className="inline-flex rounded-lg border bg-[var(--surface)] p-1 text-xs">
          <Tabs.Trigger
            value="chat"
            className="rounded-md px-3 py-1.5 font-medium text-[var(--fg-muted)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[#33C09E]"
          >
            Chat Playground
          </Tabs.Trigger>
          {user?.isAdmin && (
            <Tabs.Trigger
              value="bench"
              className="rounded-md px-3 py-1.5 font-medium text-[var(--fg-muted)] data-[state=active]:bg-[var(--accent-soft)] data-[state=active]:text-[#33C09E]"
            >
              Benchmark Runner
            </Tabs.Trigger>
          )}
        </Tabs.List>

        <Tabs.Content value="chat">
          <div className="grid gap-4 lg:grid-cols-2">
            <form
              onSubmit={(e) => void runChat(e)}
              className="rounded-xl border bg-[var(--surface)] p-4 space-y-3"
            >
              <div>
                <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                  Virtual Key (`sk-bf-...`)
                </label>
                <input
                  required
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Paste your sk-bf-... key"
                  className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs outline-none focus:border-[#33C09E]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                    Model
                  </label>
                  <input
                    required
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="openai/gpt-4o, gemini/gemini-2.5-flash, ollama/llama3.2"
                    className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs outline-none focus:border-[#33C09E]"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={stream}
                      onChange={(e) => setStream(e.target.checked)}
                    />
                    SSE Streaming
                  </label>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-[var(--fg-muted)]">
                  Prompt
                </label>
                <textarea
                  rows={4}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  className="w-full rounded-md border bg-[var(--bg-subtle)] px-3 py-2 text-sm outline-none focus:border-[#33C09E]"
                />
              </div>
              <button
                disabled={runningChat}
                type="submit"
                className="flex items-center gap-1.5 rounded-md bg-[#33C09E] px-4 py-2 text-xs font-medium text-black hover:bg-[#28a688] disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                {runningChat ? "Streaming..." : "Send Completion"}
              </button>
            </form>

            <div className="rounded-xl border bg-[var(--surface)] p-4 flex flex-col">
              <div className="flex items-center justify-between border-b pb-2">
                <span className="text-xs font-semibold">Gateway Output</span>
                {meta && (
                  <span className="font-mono text-[10px] text-[#33C09E]">
                    {meta}
                  </span>
                )}
              </div>
              <div className="mt-3 flex-1 whitespace-pre-wrap font-mono text-xs leading-relaxed text-[var(--fg)]">
                {responseText || "Response will stream here..."}
              </div>
            </div>
          </div>
        </Tabs.Content>

        {user?.isAdmin && (
          <Tabs.Content value="bench" className="space-y-4">
            <form
              onSubmit={(e) => void runBenchmark(e)}
              className="rounded-xl border bg-[var(--surface)] p-4 grid gap-3 sm:grid-cols-5 items-end text-xs"
            >
              <div>
                <label className="mb-1 block text-[var(--fg-muted)]">
                  Target Model
                </label>
                <input
                  value={benchModel}
                  onChange={(e) => setBenchModel(e.target.value)}
                  className="w-full rounded border bg-[var(--bg-subtle)] px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--fg-muted)]">
                  Total Requests (max 2000)
                </label>
                <input
                  type="number"
                  min={1}
                  max={2000}
                  value={benchRequests}
                  onChange={(e) => setBenchRequests(e.target.value)}
                  className="w-full rounded border bg-[var(--bg-subtle)] px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--fg-muted)]">
                  Concurrency
                </label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={benchConcurrency}
                  onChange={(e) => setBenchConcurrency(e.target.value)}
                  className="w-full rounded border bg-[var(--bg-subtle)] px-2.5 py-2 font-mono"
                />
              </div>
              <label className="flex items-center gap-2 pb-2">
                <input
                  type="checkbox"
                  checked={benchCache}
                  onChange={(e) => setBenchCache(e.target.checked)}
                />
                Test Cache Hits
              </label>
              <button
                disabled={benchRunning}
                type="submit"
                className="flex items-center justify-center gap-1.5 rounded bg-[#33C09E] px-3 py-2 font-medium text-black hover:bg-[#28a688] disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" />
                {benchRunning ? "Running..." : "Run Benchmark"}
              </button>
            </form>

            {benchReport && (
              <div className="grid gap-4 sm:grid-cols-4">
                <div className="rounded-xl border bg-[var(--surface)] p-4">
                  <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
                    <span>Throughput</span>
                    <Gauge className="h-4 w-4 text-[#33C09E]" />
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold text-[#33C09E]">
                    {benchReport.rps} RPS
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-[var(--fg-muted)]">
                    {benchReport.totalRequests} reqs in {benchReport.durationMs}
                    ms
                  </div>
                </div>
                <div className="rounded-xl border bg-[var(--surface)] p-4">
                  <div className="text-xs text-[var(--fg-muted)]">
                    p50 / p95 Latency
                  </div>
                  <div className="mt-2 font-mono text-xl font-semibold">
                    {benchReport.latencyMs.p50} / {benchReport.latencyMs.p95} ms
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-[var(--fg-muted)]">
                    p99: {benchReport.latencyMs.p99} ms · max:{" "}
                    {benchReport.latencyMs.max} ms
                  </div>
                </div>
                <div className="rounded-xl border bg-[var(--surface)] p-4">
                  <div className="text-xs text-[var(--fg-muted)]">
                    Error Rate
                  </div>
                  <div className="mt-2 font-mono text-2xl font-semibold">
                    {benchReport.errorRatePct}%
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-[var(--fg-muted)]">
                    OK: {benchReport.okCount} · Failed: {benchReport.errorCount}
                  </div>
                </div>
                <div className="rounded-xl border bg-[var(--surface)] p-4">
                  <div className="text-xs text-[var(--fg-muted)]">
                    Memory Footprint
                  </div>
                  <div className="mt-2 font-mono text-xl font-semibold">
                    {benchReport.resources.heapUsedMb} MB
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-[var(--fg-muted)]">
                    RSS: {benchReport.resources.rssMb} MB
                  </div>
                </div>
              </div>
            )}
          </Tabs.Content>
        )}
      </Tabs.Root>
    </div>
  );
}
