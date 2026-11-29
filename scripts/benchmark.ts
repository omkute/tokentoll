import { createGatewayApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { generateVirtualKey, hashPassword } from "../src/security/crypto.js";

function parseArgs(argv: readonly string[]) {
  let requests = 5_000;
  let concurrency = 100;
  let model = "mock/echo-fast";
  let url: string | null = null;
  let virtualKey: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--requests" && next) {
      requests = Number(next);
      i += 1;
    } else if (arg === "--concurrency" && next) {
      concurrency = Number(next);
      i += 1;
    } else if (arg === "--model" && next) {
      model = next;
      i += 1;
    } else if (arg === "--url" && next) {
      url = next;
      i += 1;
    } else if (arg === "--key" && next) {
      virtualKey = next;
      i += 1;
    }
  }
  return { requests, concurrency, model, url, virtualKey };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let targetUrl = opts.url;
  let rawKey = opts.virtualKey;
  let cleanup: (() => Promise<void>) | null = null;

  if (!targetUrl) {
    const config = loadConfig({
      DATABASE_PATH: ":memory:",
      MAX_CONCURRENT_REQUESTS: String(Math.max(512, opts.concurrency * 2)),
      RESPONSE_CACHE_MAX_ENTRIES: "0",
    });
    const ctx = await createGatewayApp({ config });
    const adminRole = (await ctx.store.getRoleByName("admin"))!;
    const admin = await ctx.store.createUser({
      email: "bench@tokentoll.local",
      name: "Bench Admin",
      passwordHash: hashPassword("benchmark-secret"),
      roleId: adminRole.id,
      isAdmin: true,
    });
    const generated = generateVirtualKey();
    await ctx.store.createVirtualKey({
      userId: admin.id,
      name: "bench-key",
      keyPrefix: generated.prefix,
      keyHash: generated.hash,
      rateLimitRpm: 10_000_000,
    });
    rawKey = generated.rawKey;
    await ctx.app.listen({ host: "127.0.0.1", port: 0 });
    const addr = ctx.app.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 3000;
    targetUrl = `http://127.0.0.1:${port}/v1/chat/completions`;
    cleanup = async () => {
      await ctx.app.close();
    };
  }

  if (!rawKey) {
    throw new Error("--key is required when --url is specified");
  }

  const payload = JSON.stringify({
    model: opts.model,
    messages: [{ role: "user", content: "benchmark payload" }],
  });

  const latencies: number[] = [];
  let ok = 0;
  let failed = 0;
  let nextIndex = 0;

  const cpuStart = process.cpuUsage();
  const wallStart = performance.now();

  const worker = async () => {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= opts.requests) {
        break;
      }
      const t0 = performance.now();
      try {
        const res = await fetch(targetUrl!, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${rawKey}`,
          },
          body: payload,
        });
        await res.arrayBuffer();
        latencies.push(performance.now() - t0);
        if (res.status >= 200 && res.status < 300) {
          ok += 1;
        } else {
          failed += 1;
        }
      } catch {
        latencies.push(performance.now() - t0);
        failed += 1;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(opts.concurrency, opts.requests) }, () =>
      worker(),
    ),
  );

  const wallMs = Math.max(1, performance.now() - wallStart);
  const cpuUsed = process.cpuUsage(cpuStart);
  const mem = process.memoryUsage();
  latencies.sort((a, b) => a - b);

  const report = {
    targetUrl,
    model: opts.model,
    requests: opts.requests,
    concurrency: opts.concurrency,
    durationMs: Math.round(wallMs * 100) / 100,
    throughputRps: Math.round((opts.requests / (wallMs / 1000)) * 100) / 100,
    ok,
    failed,
    errorRatePct: Math.round((failed / opts.requests) * 10_000) / 100,
    latencyMs: {
      min: Math.round((latencies[0] ?? 0) * 100) / 100,
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: Math.round((latencies[latencies.length - 1] ?? 0) * 100) / 100,
    },
    resources: {
      cpuUserMs: Math.round(cpuUsed.user / 1000),
      cpuSystemMs: Math.round(cpuUsed.system / 1000),
      rssMb: Math.round((mem.rss / 1024 / 1024) * 100) / 100,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100,
    },
  };

  console.info(JSON.stringify(report, null, 2));
  if (cleanup) {
    await cleanup();
  }
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("[bench] Failed:", err);
  process.exit(1);
});
