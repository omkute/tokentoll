import fastifyCookie from "@fastify/cookie";
import fastifyWebsocket from "@fastify/websocket";
import fastify, { type FastifyInstance } from "fastify";
import { registerAdminRoutes } from "./api/admin-routes.js";
import { registerAuthRoutes } from "./api/auth-routes.js";
import { registerEmployeeRoutes } from "./api/employee-routes.js";
import { registerWsLogRoutes } from "./api/ws-logs.js";
import { loadConfig, type GatewayConfig } from "./config.js";
import { SqliteGatewayStore, type GatewayStore } from "./db/client.js";
import { PostgresGatewayStore } from "./db/postgres-client.js";
import { registerGatewayRoutes } from "./gateway/proxy-routes.js";
import { MetricsRegistry } from "./observability/metrics.js";
import { OtelExporter } from "./observability/otel.js";
import { TelemetryPipeline } from "./observability/telemetry.js";
import { createAdapterRegistry } from "./providers/router.js";
import type { NormalizedChatResponse } from "./providers/types.js";
import { LruTtlCache } from "./reliability/cache.js";
import { CircuitBreakerRegistry } from "./reliability/circuit-breaker.js";
import { ConcurrencyGate } from "./reliability/concurrency.js";
import { SlidingWindowRateLimiter } from "./reliability/rate-limiter.js";
import {
  createRedisClient,
  RedisCache,
  RedisRateLimiter,
  type GatewayCache,
  type GatewayRateLimiter,
} from "./reliability/redis.js";
import { generateVirtualKey, hashPassword } from "./security/crypto.js";

export interface GatewayAppContext {
  readonly app: FastifyInstance;
  readonly config: GatewayConfig;
  readonly store: GatewayStore;
  readonly telemetry: TelemetryPipeline;
}

export async function createGatewayApp(options?: {
  readonly config?: GatewayConfig;
  readonly store?: GatewayStore;
}): Promise<GatewayAppContext> {
  const config = options?.config ?? loadConfig();

  let store: GatewayStore;
  if (options?.store) {
    store = options.store;
  } else if (config.databaseUrl?.startsWith("postgres")) {
    const pgStore = new PostgresGatewayStore(config.databaseUrl);
    await pgStore.init();
    store = pgStore;
  } else {
    store = new SqliteGatewayStore(config.databasePath);
  }

  if (config.seedDefaultAdmin) {
    const adminRole = await store.getRoleByName("admin");
    if (adminRole) {
      const email = config.defaultAdminEmail;
      const pass = config.defaultAdminPassword;
      const existing = await store.getUserByEmail(email);
      if (!existing) {
        const adminUser = await store.createUser({
          email,
          name: "Administrator",
          passwordHash: hashPassword(pass),
          roleId: adminRole.id,
          isAdmin: true,
        });
        const initialKey = generateVirtualKey();
        await store.createVirtualKey({
          userId: adminUser.id,
          name: "admin-default",
          keyPrefix: initialKey.prefix,
          keyHash: initialKey.hash,
        });
      } else {
        await store.updateUser(existing.id, {
          passwordHash: hashPassword(pass),
          status: "active",
        });
      }
    }
  }

  const otelExporter = config.otelExporterOtlpEndpoint
    ? new OtelExporter({
        endpoint: config.otelExporterOtlpEndpoint,
        serviceName: config.otelServiceName,
      })
    : null;
  const telemetry = new TelemetryPipeline(store, otelExporter);
  const adapters = createAdapterRegistry();
  const concurrencyGate = new ConcurrencyGate(config.maxConcurrentRequests);
  const circuitBreakers = new CircuitBreakerRegistry({
    failureThreshold: config.circuitFailureThreshold,
    failureWindowMs: config.circuitFailureWindowMs,
    resetTimeoutMs: config.circuitResetTimeoutMs,
    halfOpenLimit: config.circuitHalfOpenLimit,
  });

  const redis = config.redisUrl ? createRedisClient(config.redisUrl) : null;
  const rateLimiter: GatewayRateLimiter = redis
    ? new RedisRateLimiter(redis)
    : new SlidingWindowRateLimiter();
  const responseCache: GatewayCache<NormalizedChatResponse> = redis
    ? new RedisCache<NormalizedChatResponse>(redis, config.responseCacheTtlMs)
    : new LruTtlCache<NormalizedChatResponse>(
        config.responseCacheMaxEntries,
        config.responseCacheTtlMs,
      );
  const metrics = new MetricsRegistry();

  const app = fastify({ logger: false });
  await app.register(fastifyCookie, { secret: config.sessionSecret });
  await app.register(fastifyWebsocket);

  // Allow browser/Electron OpenAI clients (e.g. Hollama) to reach the gateway
  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    const reqHeaders = request.headers["access-control-request-headers"];
    const allowOrigin =
      typeof origin === "string" && origin.length > 0 ? origin : "*";
    const allowHeaders =
      typeof reqHeaders === "string" && reqHeaders.length > 0
        ? reqHeaders
        : "authorization,content-type,x-bf-vk,x-goog-api-key";

    reply.header("access-control-allow-origin", allowOrigin);
    reply.header("vary", "Origin");
    reply.header(
      "access-control-allow-methods",
      "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    );
    reply.header("access-control-allow-headers", allowHeaders);
    reply.header(
      "access-control-expose-headers",
      "x-trace-id,traceparent,x-provider-used,x-cache,x-ratelimit-limit,x-ratelimit-remaining,x-ratelimit-reset",
    );
    if (allowOrigin !== "*") {
      reply.header("access-control-allow-credentials", "true");
    }

    // Mirror onto raw response so hijacked SSE streams retain CORS headers
    reply.raw.setHeader("access-control-allow-origin", allowOrigin);
    reply.raw.setHeader("vary", "Origin");

    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }
  });

  const isPostgres = store instanceof PostgresGatewayStore;
  app.get("/health", async () => ({
    status: "ok",
    db: isPostgres ? "postgres" : "sqlite",
    redis: redis ? "connected" : "in-memory",
    inflight: concurrencyGate.inFlight(),
  }));

  registerGatewayRoutes(app, {
    config,
    store,
    adapters,
    concurrencyGate,
    circuitBreakers,
    rateLimiter,
    responseCache,
    metrics,
    telemetry,
  });

  registerAuthRoutes(app, store);
  registerEmployeeRoutes(app, store);
  registerAdminRoutes(app, {
    config,
    store,
    adapters,
    circuitBreakers,
    metrics,
    telemetry,
  });
  registerWsLogRoutes(app, store, telemetry);

  app.addHook("onClose", async () => {
    telemetry.close();
    await store.close();
    redis?.disconnect();
  });

  return { app, config, store, telemetry };
}
