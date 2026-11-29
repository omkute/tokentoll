import { describe, expect, test } from "bun:test";
import type { Redis } from "ioredis";
import { MetricsRegistry } from "../src/observability/metrics.js";
import { resolveTraceContext } from "../src/observability/telemetry.js";
import { LruTtlCache } from "../src/reliability/cache.js";
import { CircuitBreakerRegistry } from "../src/reliability/circuit-breaker.js";
import { ConcurrencyGate } from "../src/reliability/concurrency.js";
import { SlidingWindowRateLimiter } from "../src/reliability/rate-limiter.js";
import { RedisCache, RedisRateLimiter } from "../src/reliability/redis.js";
import { withExponentialRetries } from "../src/reliability/retry.js";

describe("reliability & observability primitives", () => {
  test("bounded concurrency gate enforces capacity", () => {
    const gate = new ConcurrencyGate(2);
    expect(gate.tryAcquire()).toBe(true);
    expect(gate.tryAcquire()).toBe(true);
    expect(gate.tryAcquire()).toBe(false);
    expect(gate.inFlight()).toBe(2);

    gate.release();
    expect(gate.tryAcquire()).toBe(true);
  });

  test("circuit breaker transitions closed -> open -> half_open -> closed", () => {
    const circuits = new CircuitBreakerRegistry({
      failureThreshold: 2,
      failureWindowMs: 10_000,
      resetTimeoutMs: 500,
      halfOpenLimit: 1,
    });

    expect(circuits.canExecute("openai", 1000)).toBe(true);
    circuits.recordFailure("openai", 1000);
    circuits.recordFailure("openai", 1100);
    expect(circuits.canExecute("openai", 1200)).toBe(false);

    // After resetTimeoutMs, allows one half_open probe
    expect(circuits.canExecute("openai", 1700)).toBe(true);
    expect(circuits.canExecute("openai", 1750)).toBe(false);

    circuits.recordSuccess("openai");
    expect(circuits.canExecute("openai", 1800)).toBe(true);
  });

  test("retries transient errors with bounded attempts", async () => {
    let calls = 0;
    const result = await withExponentialRetries(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw new Error("transient");
        }
        return "ok";
      },
      {
        maxRetries: 2,
        baseDelayMs: 1,
        shouldRetry: () => true,
      },
    );
    expect(result.value).toBe("ok");
    expect(result.retriesUsed).toBe(2);
  });

  test("sliding-window rate limiter blocks over RPM threshold", () => {
    const limiter = new SlidingWindowRateLimiter();
    expect(limiter.check("vk-1", 2, 1_000).allowed).toBe(true);
    expect(limiter.check("vk-1", 2, 2_000).allowed).toBe(true);
    const blocked = limiter.check("vk-1", 2, 3_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(limiter.check("vk-1", 2, 62_000).allowed).toBe(true);
  });

  test("LRU TTL cache evicts oldest and expires stale entries", () => {
    const cache = new LruTtlCache<string>(2, 1000);
    cache.set("a", "1", 0);
    cache.set("b", "2", 0);
    expect(cache.get("a", 10)).toBe("1");
    cache.set("c", "3", 20); // evicts b
    expect(cache.get("b", 30)).toBeUndefined();
    expect(cache.get("a", 30)).toBe("1");
    expect(cache.get("a", 2000)).toBeUndefined();
  });

  test("metrics registry exports Prometheus counters and histograms", () => {
    const metrics = new MetricsRegistry();
    metrics.recordRequest({
      provider: "mock",
      model: "mock/echo-fast",
      statusCode: 200,
      latencyMs: 3,
      gatewayOverheadMs: 1,
      promptTokens: 10,
      completionTokens: 20,
      cacheHit: false,
    });
    const text = metrics.toPrometheusText({
      inflightRequests: 0,
      circuits: [{ provider: "mock", state: "closed", recentFailures: 0 }],
    });
    expect(text).toContain("tokentoll_requests_total");
    expect(text).toContain("tokentoll_gateway_overhead_ms_bucket");
    expect(text).toContain('tokentoll_circuit_state{provider="mock"} 0');
  });

  test("resolves W3C traceparent headers", () => {
    const trace = resolveTraceContext({
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    });
    expect(trace.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(trace.traceparent).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-/);
  });

  test("Redis distributed rate limiter and cache handle operations", async () => {
    const memory = new Map<string, string>();
    const zsets = new Map<string, Array<{ score: number; member: string }>>();

    const mockRedis = {
      pipeline() {
        const operations: Array<() => unknown> = [];
        const pipe = {
          zremrangebyscore(key: string, min: number, max: number) {
            operations.push(() => {
              const items = zsets.get(key) ?? [];
              const filtered = items.filter(
                (i) => i.score < min || i.score > max,
              );
              zsets.set(key, filtered);
              return items.length - filtered.length;
            });
            return pipe;
          },
          zcard(key: string) {
            operations.push(() => {
              return zsets.get(key)?.length ?? 0;
            });
            return pipe;
          },
          zrange(key: string) {
            operations.push(() => {
              const items = zsets.get(key) ?? [];
              if (items.length === 0) return [];
              return [items[0]!.member, String(items[0]!.score)];
            });
            return pipe;
          },
          expire() {
            operations.push(() => 1);
            return pipe;
          },
          async exec() {
            return operations.map((op) => [null, op()]);
          },
        };
        return pipe;
      },
      async zadd(key: string, score: number, member: string) {
        const list = zsets.get(key) ?? [];
        list.push({ score, member });
        zsets.set(key, list);
      },
      async get(key: string) {
        return memory.get(key) ?? null;
      },
      async set(key: string, val: string) {
        memory.set(key, val);
        return "OK";
      },
      async keys(pattern: string) {
        const prefix = pattern.replace("*", "");
        return [...memory.keys()].filter((k) => k.startsWith(prefix));
      },
      async del(...keys: string[]) {
        for (const k of keys) memory.delete(k);
        return keys.length;
      },
    } as unknown as Redis;

    const rateLimiter = new RedisRateLimiter(mockRedis);
    const r1 = await rateLimiter.check("user-1", 2, 1000);
    expect(r1.allowed).toBe(true);
    const r2 = await rateLimiter.check("user-1", 2, 2000);
    expect(r2.allowed).toBe(true);
    const r3 = await rateLimiter.check("user-1", 2, 3000);
    expect(r3.allowed).toBe(false);

    const cache = new RedisCache<{ greeting: string }>(mockRedis, 60_000);
    expect(await cache.get("hello")).toBeUndefined();
    await cache.set("hello", { greeting: "world" });
    const cached = await cache.get("hello");
    expect(cached?.greeting).toBe("world");
  });
});
