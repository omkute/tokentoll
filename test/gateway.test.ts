import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fastify from "fastify";
import { loadConfig } from "../src/config.js";
import { SqliteGatewayStore } from "../src/db/client.js";
import { registerGatewayRoutes } from "../src/gateway/proxy-routes.js";
import { MetricsRegistry } from "../src/observability/metrics.js";
import { TelemetryPipeline } from "../src/observability/telemetry.js";
import { createAdapterRegistry } from "../src/providers/router.js";
import type { NormalizedChatResponse } from "../src/providers/types.js";
import { LruTtlCache } from "../src/reliability/cache.js";
import { CircuitBreakerRegistry } from "../src/reliability/circuit-breaker.js";
import { ConcurrencyGate } from "../src/reliability/concurrency.js";
import { SlidingWindowRateLimiter } from "../src/reliability/rate-limiter.js";
import {
  encryptSecret,
  generateVirtualKey,
  hashPassword,
} from "../src/security/crypto.js";

describe("gateway data plane", () => {
  let upstreamServer: ReturnType<typeof Bun.serve>;
  let openaiCalls = 0;

  beforeAll(() => {
    upstreamServer = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/chat/completions") {
          openaiCalls += 1;
          return new Response("upstream overloaded", { status: 503 });
        }
        if (url.pathname.endsWith(":generateContent")) {
          return Response.json({
            candidates: [
              {
                content: { parts: [{ text: "Failover Gemini reply" }] },
                finishReason: "STOP",
              },
            ],
            usageMetadata: {
              promptTokenCount: 5,
              candidatesTokenCount: 4,
              totalTokenCount: 9,
            },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    });
  });

  afterAll(() => {
    upstreamServer.stop(true);
  });

  function buildTestGateway() {
    const config = loadConfig({
      DATABASE_PATH: ":memory:",
      MAX_RETRIES: "0",
      CIRCUIT_FAILURE_THRESHOLD: "2",
    });
    const store = new SqliteGatewayStore(":memory:");
    const telemetry = new TelemetryPipeline(store, 1000, 10);
    const app = fastify({ logger: false });

    registerGatewayRoutes(app, {
      config,
      store,
      adapters: createAdapterRegistry(),
      concurrencyGate: new ConcurrencyGate(32),
      circuitBreakers: new CircuitBreakerRegistry({
        failureThreshold: 2,
        failureWindowMs: 60_000,
        resetTimeoutMs: 30_000,
        halfOpenLimit: 1,
      }),
      rateLimiter: new SlidingWindowRateLimiter(),
      responseCache: new LruTtlCache<NormalizedChatResponse>(100, 60_000),
      metrics: new MetricsRegistry(),
      telemetry,
    });

    const engineerRole = store.getRoleByName("engineer")!;
    const analystRole = store.getRoleByName("analyst")!;
    const emp = store.createUser({
      email: "eng@acme.dev",
      name: "Engineer",
      passwordHash: hashPassword("pass1234"),
      roleId: engineerRole.id,
      isAdmin: false,
    });
    const analyst = store.createUser({
      email: "analyst@acme.dev",
      name: "Analyst",
      passwordHash: hashPassword("pass1234"),
      roleId: analystRole.id,
      isAdmin: false,
      tokenLimitOverride: 300,
    });

    const engKey = generateVirtualKey();
    store.createVirtualKey({
      userId: emp.id,
      name: "eng-key",
      keyPrefix: engKey.prefix,
      keyHash: engKey.hash,
    });

    const analystKey = generateVirtualKey();
    store.createVirtualKey({
      userId: analyst.id,
      name: "analyst-key",
      keyPrefix: analystKey.prefix,
      keyHash: analystKey.hash,
    });

    return {
      app,
      store,
      telemetry,
      config,
      engRawKey: engKey.rawKey,
      analystRawKey: analystKey.rawKey,
    };
  }

  test("caches deterministic mock responses and enforces role allowlist & budget", async () => {
    const gw = buildTestGateway();
    try {
      // 1. Analyst denied gpt-4o by role allowlist
      const denied = await gw.app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${gw.analystRawKey}` },
        payload: {
          model: "openai/gpt-4o",
          messages: [{ role: "user", content: "hello" }],
        },
      });
      expect(denied.statusCode).toBe(403);

      // 2. Cache MISS then HIT on mock/echo-fast with temperature=0
      const first = await gw.app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { "x-bf-vk": gw.engRawKey },
        payload: {
          model: "mock/echo-fast",
          temperature: 0,
          messages: [{ role: "user", content: "deterministic prompt" }],
        },
      });
      expect(first.statusCode).toBe(200);
      expect(first.headers["x-cache"]).toBe("MISS");

      const second = await gw.app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${gw.engRawKey}` },
        payload: {
          model: "mock/echo-fast",
          temperature: 0,
          messages: [{ role: "user", content: "deterministic prompt" }],
        },
      });
      expect(second.statusCode).toBe(200);
      expect(second.headers["x-cache"]).toBe("HIT");

      // 3. Analyst budget cutoff (limit = 300, max_tokens reserve exceeds limit)
      const overBudget = await gw.app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${gw.analystRawKey}` },
        payload: {
          model: "mock/echo-fast",
          max_tokens: 500,
          messages: [{ role: "user", content: "too big" }],
        },
      });
      expect(overBudget.statusCode).toBe(429);

      // 4. SSE streaming works
      const sseRes = await gw.app.inject({
        method: "POST",
        url: "/openai/v1/chat/completions",
        headers: { authorization: `Bearer ${gw.engRawKey}` },
        payload: {
          model: "mock/echo-fast",
          stream: true,
          messages: [{ role: "user", content: "stream test" }],
        },
      });
      expect(sseRes.statusCode).toBe(200);
      expect(sseRes.body).toContain("data: [DONE]");

      // 5. Prometheus metrics endpoint works
      const metricsRes = await gw.app.inject({
        method: "GET",
        url: "/metrics",
      });
      expect(metricsRes.statusCode).toBe(200);
      expect(metricsRes.body).toContain("tokentoll_requests_total");
    } finally {
      gw.telemetry.close();
      gw.store.close();
      await gw.app.close();
    }
  });

  test("fails over automatically from failing OpenAI to healthy Gemini", async () => {
    const gw = buildTestGateway();
    try {
      openaiCalls = 0;
      const upstreamBase = `http://127.0.0.1:${upstreamServer.port}`;
      gw.store.upsertProvider({
        provider: "openai",
        displayName: "OpenAI",
        encryptedApiKey: encryptSecret(
          "sk-openai-test",
          gw.config.masterEncryptionKey,
        ),
        keyLast4: "test",
        baseUrl: `${upstreamBase}/v1`,
        enabled: true,
        priority: 1,
        models: ["gpt-4o"],
      });
      gw.store.upsertProvider({
        provider: "gemini",
        displayName: "Google Gemini",
        encryptedApiKey: encryptSecret(
          "gem-test",
          gw.config.masterEncryptionKey,
        ),
        keyLast4: "test",
        baseUrl: upstreamBase,
        enabled: true,
        priority: 2,
        models: ["gemini-2.5-flash"],
      });

      const res = await gw.app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${gw.engRawKey}` },
        payload: {
          model: "openai/gpt-4o",
          messages: [{ role: "user", content: "hello failover" }],
        },
      });
      expect(res.statusCode).toBe(200);
      expect(openaiCalls).toBe(1);
      expect(res.headers["x-provider-used"]).toBe("gemini");
      const json = res.json() as {
        choices: Array<{ message: { content: string } }>;
      };
      expect(json.choices[0]?.message.content).toBe("Failover Gemini reply");
    } finally {
      gw.telemetry.close();
      gw.store.close();
      await gw.app.close();
    }
  });
});
