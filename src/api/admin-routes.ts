import type { FastifyInstance } from "fastify";
import type { GatewayConfig } from "../config.js";
import type { GatewayStore } from "../db/client.js";
import type {
  BudgetWindow,
  GuardrailsSettings,
  ProviderKind,
  UserStatus,
} from "../db/types.js";
import { sendInviteEmail } from "../email/mailer.js";
import type { MetricsRegistry } from "../observability/metrics.js";
import type { TelemetryPipeline } from "../observability/telemetry.js";
import type { AdapterRegistry } from "../providers/router.js";
import type { CircuitBreakerRegistry } from "../reliability/circuit-breaker.js";
import {
  decryptSecret,
  encryptSecret,
  generateOpaqueToken,
  generateVirtualKey,
  getSecretLast4,
  hashToken,
} from "../security/crypto.js";
import {
  requireAdminUser,
  sanitizeInvite,
  sanitizeProvider,
  sanitizeUser,
} from "./auth-helpers.js";

const VALID_PROVIDERS: readonly ProviderKind[] = [
  "openai",
  "gemini",
  "ollama",
  "anthropic",
  "azure",
  "bedrock",
  "nemotron",
  "mock",
];

function isProviderKind(value: string): value is ProviderKind {
  return VALID_PROVIDERS.includes(value as ProviderKind);
}

export function registerAdminRoutes(
  app: FastifyInstance,
  deps: {
    readonly config: GatewayConfig;
    readonly store: GatewayStore;
    readonly adapters: AdapterRegistry;
    readonly circuitBreakers: CircuitBreakerRegistry;
    readonly metrics: MetricsRegistry;
    readonly telemetry: TelemetryPipeline;
  },
): void {
  const { config, store, adapters, circuitBreakers } = deps;

  app.get("/api/admin/providers", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    const providers = await store.listProviders();
    return {
      items: providers.map(sanitizeProvider),
      circuits: circuitBreakers.snapshot(),
    };
  });

  app.put<{ Params: { provider: string } }>(
    "/api/admin/providers/:provider",
    async (request, reply) => {
      if (!(await requireAdminUser(request, reply, store))) {
        return;
      }
      const kind = request.params.provider;
      if (!isProviderKind(kind)) {
        return reply.code(400).send({ error: "Unsupported provider" });
      }
      const existing = await store.getProviderByKind(kind);
      const body = request.body as {
        displayName?: string;
        apiKey?: string | null;
        clearApiKey?: boolean;
        baseUrl?: string | null;
        enabled?: boolean;
        priority?: number;
        models?: string[];
      } | null;

      let encryptedApiKey: string | null | undefined = undefined;
      let keyLast4: string | null | undefined = undefined;
      if (body?.clearApiKey) {
        encryptedApiKey = null;
        keyLast4 = null;
      } else if (body?.apiKey && body.apiKey.trim().length > 0) {
        encryptedApiKey = encryptSecret(
          body.apiKey.trim(),
          config.masterEncryptionKey,
        );
        keyLast4 = getSecretLast4(body.apiKey);
      }

      const updated = await store.upsertProvider({
        provider: kind,
        displayName: body?.displayName?.trim() || existing?.displayName || kind,
        ...(encryptedApiKey !== undefined ? { encryptedApiKey } : {}),
        ...(keyLast4 !== undefined ? { keyLast4 } : {}),
        ...(body?.baseUrl !== undefined
          ? { baseUrl: body.baseUrl?.trim() || null }
          : {}),
        enabled: body?.enabled ?? existing?.enabled ?? false,
        priority: body?.priority ?? existing?.priority ?? 10,
        models: body?.models ?? existing?.models ?? [],
      });

      return { provider: sanitizeProvider(updated) };
    },
  );

  app.post<{ Params: { provider: string } }>(
    "/api/admin/providers/:provider/test",
    async (request, reply) => {
      if (!(await requireAdminUser(request, reply, store))) {
        return;
      }
      const kind = request.params.provider;
      if (!isProviderKind(kind)) {
        return reply.code(400).send({ error: "Unsupported provider" });
      }
      const prov = await store.getProviderByKind(kind);
      const adapter = adapters.get(kind);
      if (!prov || !adapter) {
        return reply.code(404).send({ error: "Provider not found" });
      }
      const body = request.body as { apiKey?: string; baseUrl?: string } | null;
      const apiKey = body?.apiKey?.trim()
        ? body.apiKey.trim()
        : prov.encryptedApiKey
          ? decryptSecret(prov.encryptedApiKey, config.masterEncryptionKey)
          : null;
      const baseUrl =
        body?.baseUrl?.trim() ||
        prov.baseUrl ||
        (kind === "openai"
          ? "https://api.openai.com/v1"
          : kind === "gemini"
            ? "https://generativelanguage.googleapis.com/v1beta"
            : kind === "ollama"
              ? "http://localhost:11434"
              : kind === "anthropic"
                ? "https://api.anthropic.com/v1"
                : kind === "azure"
                  ? "https://your-resource.openai.azure.com"
                  : kind === "bedrock"
                    ? "https://bedrock-runtime.us-east-1.amazonaws.com"
                    : "mock://local");

      const result = await adapter.testConnection({
        apiKey,
        baseUrl,
        signal: AbortSignal.timeout(10_000),
      });
      await store.updateProviderTestStatus(
        kind,
        result.ok ? `ok: ${result.message}` : `error: ${result.message}`,
        new Date().toISOString(),
      );
      return result;
    },
  );

  app.get("/api/admin/roles", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    return { items: await store.listRoles() };
  });

  app.post("/api/admin/roles", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    const body = request.body as {
      name?: string;
      defaultTokenLimit?: number | null;
      budgetWindow?: BudgetWindow;
      allowedModels?: string[];
      rateLimitRpm?: number;
    } | null;

    const name = body?.name?.trim().toLowerCase() ?? "";
    if (!name || !/^[a-z0-9-_]{2,32}$/.test(name)) {
      return reply.code(400).send({ error: "Invalid role name" });
    }
    if (await store.getRoleByName(name)) {
      return reply.code(409).send({ error: "Role already exists" });
    }

    const created = await store.createRole({
      name,
      defaultTokenLimit:
        body?.defaultTokenLimit !== undefined
          ? body.defaultTokenLimit
          : 100_000,
      budgetWindow: body?.budgetWindow ?? "monthly",
      allowedModels: body?.allowedModels ?? ["*"],
      rateLimitRpm: body?.rateLimitRpm ?? 60,
    });
    return reply.code(201).send({ role: created });
  });

  app.patch<{ Params: { id: string } }>(
    "/api/admin/roles/:id",
    async (request, reply) => {
      if (!(await requireAdminUser(request, reply, store))) {
        return;
      }
      const body = request.body as {
        defaultTokenLimit?: number | null;
        budgetWindow?: BudgetWindow;
        allowedModels?: string[];
        rateLimitRpm?: number;
      } | null;

      const updated = await store.updateRole(request.params.id, {
        ...(body?.defaultTokenLimit !== undefined
          ? { defaultTokenLimit: body.defaultTokenLimit }
          : {}),
        ...(body?.budgetWindow !== undefined
          ? { budgetWindow: body.budgetWindow }
          : {}),
        ...(body?.allowedModels !== undefined
          ? { allowedModels: body.allowedModels }
          : {}),
        ...(body?.rateLimitRpm !== undefined
          ? { rateLimitRpm: body.rateLimitRpm }
          : {}),
      });
      if (!updated) {
        return reply.code(404).send({ error: "Role not found" });
      }
      return { role: updated };
    },
  );

  app.get("/api/admin/users", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    const users = await store.listUsers();
    return { items: users.map(sanitizeUser) };
  });

  app.patch<{ Params: { id: string } }>(
    "/api/admin/users/:id",
    async (request, reply) => {
      if (!(await requireAdminUser(request, reply, store))) {
        return;
      }
      const body = request.body as {
        roleId?: string;
        status?: UserStatus;
        tokenLimitOverride?: number | null;
        resetUsage?: boolean;
      } | null;

      const updated = await store.updateUser(request.params.id, {
        ...(body?.roleId !== undefined ? { roleId: body.roleId } : {}),
        ...(body?.status !== undefined ? { status: body.status } : {}),
        ...(body?.tokenLimitOverride !== undefined
          ? { tokenLimitOverride: body.tokenLimitOverride }
          : {}),
        ...(body?.resetUsage !== undefined
          ? { resetUsage: body.resetUsage }
          : {}),
      });
      if (!updated) {
        return reply.code(404).send({ error: "User not found" });
      }
      return { user: sanitizeUser(updated) };
    },
  );

  app.get("/api/admin/invites", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    const invites = await store.listInvites();
    return { items: invites.map(sanitizeInvite) };
  });

  app.post("/api/admin/invites", async (request, reply) => {
    const admin = await requireAdminUser(request, reply, store);
    if (!admin) {
      return;
    }
    const body = request.body as {
      email?: string;
      name?: string;
      roleId?: string;
    } | null;

    const email = body?.email?.trim().toLowerCase() ?? "";
    const name = body?.name?.trim() || email.split("@")[0] || "Employee";
    if (!email.includes("@")) {
      return reply.code(400).send({ error: "Valid email is required" });
    }
    if (await store.getUserByEmail(email)) {
      return reply
        .code(409)
        .send({ error: "User with this email already exists" });
    }

    const role =
      (body?.roleId ? await store.getRoleById(body.roleId) : null) ??
      (await store.getRoleByName("engineer"));
    if (!role) {
      return reply.code(400).send({ error: "Role not found" });
    }

    const rawToken = generateOpaqueToken(24);
    const inviteUrl = `${config.appBaseUrl.replace(/\/+$/, "")}/invite/${rawToken}`;
    const delivery = await sendInviteEmail({
      config,
      store,
      toEmail: email,
      toName: name,
      roleName: role.name,
      inviteUrl,
    });

    const expiresAt = new Date(
      Date.now() + 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const invite = await store.createInvite({
      email,
      name,
      roleId: role.id,
      tokenHash: hashToken(rawToken),
      inviteUrlPreview: inviteUrl,
      deliveryStatus: delivery.deliveryStatus,
      invitedBy: admin.id,
      expiresAt,
    });

    return reply.code(201).send({
      invite: sanitizeInvite(invite),
      deliveryNote: delivery.note,
    });
  });

  app.delete<{ Params: { id: string } }>(
    "/api/admin/invites/:id",
    async (request, reply) => {
      if (!(await requireAdminUser(request, reply, store))) {
        return;
      }
      await store.revokeInvite(request.params.id);
      return { ok: true };
    },
  );

  app.get("/api/admin/budget-requests", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    return { items: await store.listBudgetRequests() };
  });

  app.post<{ Params: { id: string } }>(
    "/api/admin/budget-requests/:id/resolve",
    async (request, reply) => {
      const admin = await requireAdminUser(request, reply, store);
      if (!admin) {
        return;
      }
      const body = request.body as {
        decision?: "approved" | "denied";
        grantTokens?: number;
      } | null;
      if (body?.decision !== "approved" && body?.decision !== "denied") {
        return reply
          .code(400)
          .send({ error: "decision must be 'approved' or 'denied'" });
      }
      const resolved = await store.resolveBudgetRequest({
        id: request.params.id,
        status: body.decision,
        reviewedBy: admin.id,
        ...(body.grantTokens !== undefined
          ? { grantTokens: body.grantTokens }
          : {}),
      });
      if (!resolved) {
        return reply
          .code(404)
          .send({ error: "Pending budget request not found" });
      }
      return { request: resolved };
    },
  );

  app.get("/api/admin/analytics", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    deps.telemetry.flush();
    const summary = await store.getAnalyticsSummary();
    return {
      summary,
      circuits: circuitBreakers.snapshot(),
      telemetry: deps.telemetry.stats(),
    };
  });

  app.get("/api/admin/logs", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    deps.telemetry.flush();
    const query = request.query as {
      provider?: string;
      model?: string;
      statusGroup?: "2xx" | "4xx" | "5xx";
      search?: string;
      limit?: string;
      offset?: string;
    };
    return await store.queryLogs({
      ...(query.provider ? { provider: query.provider } : {}),
      ...(query.model ? { model: query.model } : {}),
      ...(query.statusGroup ? { statusGroup: query.statusGroup } : {}),
      ...(query.search ? { search: query.search } : {}),
      limit: query.limit ? Number(query.limit) : 50,
      offset: query.offset ? Number(query.offset) : 0,
    });
  });

  app.get("/api/admin/settings", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    const dbSmtp = await store.getSmtpSettings();
    const activeSmtp = dbSmtp ?? config.smtp;
    return {
      masterKeyAutoGenerated: config.masterKeyAutoGenerated,
      appBaseUrl: config.appBaseUrl,
      databasePath: config.databasePath,
      reliability: {
        requestTimeoutMs: config.requestTimeoutMs,
        maxConcurrentRequests: config.maxConcurrentRequests,
        maxRetries: config.maxRetries,
        circuitFailureThreshold: config.circuitFailureThreshold,
        responseCacheMaxEntries: config.responseCacheMaxEntries,
        responseCacheTtlMs: config.responseCacheTtlMs,
      },
      smtp: activeSmtp
        ? {
            host: activeSmtp.host,
            port: activeSmtp.port,
            secure: activeSmtp.secure,
            user: activeSmtp.user,
            from: activeSmtp.from,
            hasPassword: Boolean(
              dbSmtp ? dbSmtp.encryptedPass : config.smtp?.pass,
            ),
          }
        : null,
    };
  });

  app.put("/api/admin/settings/smtp", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    const body = request.body as {
      host?: string;
      port?: number;
      secure?: boolean;
      user?: string;
      pass?: string;
      from?: string;
    } | null;

    const existing = await store.getSmtpSettings();
    const host = body?.host?.trim() ?? "";
    const encryptedPass =
      body?.pass && body.pass.length > 0
        ? encryptSecret(body.pass, config.masterEncryptionKey)
        : (existing?.encryptedPass ?? null);

    await store.saveSmtpSettings({
      host,
      port: Number(body?.port ?? 587),
      secure: Boolean(body?.secure ?? false),
      user: body?.user?.trim() ?? "",
      encryptedPass,
      from: body?.from?.trim() || "TokenToll Gateway <noreply@tokentoll.local>",
    });

    return { ok: true };
  });

  app.get("/api/admin/settings/guardrails", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    const settings = (await store.getGuardrailsSettings()) ?? {
      piiRedactionEnabled: false,
      promptInjectionFilterEnabled: false,
      blockedKeywords: [],
    };
    return settings;
  });

  app.put("/api/admin/settings/guardrails", async (request, reply) => {
    if (!(await requireAdminUser(request, reply, store))) {
      return;
    }
    const body = request.body as {
      piiRedactionEnabled?: boolean;
      promptInjectionFilterEnabled?: boolean;
      blockedKeywords?: string[];
    } | null;

    const current = (await store.getGuardrailsSettings()) ?? {
      piiRedactionEnabled: false,
      promptInjectionFilterEnabled: false,
      blockedKeywords: [],
    };

    const updated: GuardrailsSettings = {
      piiRedactionEnabled:
        typeof body?.piiRedactionEnabled === "boolean"
          ? body.piiRedactionEnabled
          : current.piiRedactionEnabled,
      promptInjectionFilterEnabled:
        typeof body?.promptInjectionFilterEnabled === "boolean"
          ? body.promptInjectionFilterEnabled
          : current.promptInjectionFilterEnabled,
      blockedKeywords: Array.isArray(body?.blockedKeywords)
        ? body.blockedKeywords
            .filter((k) => typeof k === "string" && k.trim().length > 0)
            .map((k) => k.trim())
        : current.blockedKeywords,
    };

    await store.saveGuardrailsSettings(updated);
    return updated;
  });

  app.post("/api/admin/benchmark", async (request, reply) => {
    const admin = await requireAdminUser(request, reply, store);
    if (!admin) {
      return;
    }
    const body = request.body as {
      requests?: number;
      concurrency?: number;
      model?: string;
      useCache?: boolean;
    } | null;

    const totalRequests = Math.min(
      2_000,
      Math.max(1, Number(body?.requests ?? 200)),
    );
    const concurrency = Math.min(
      200,
      Math.max(1, Number(body?.concurrency ?? 25)),
    );
    const model = body?.model?.trim() || "mock/echo-fast";
    const useCache = Boolean(body?.useCache ?? false);

    const tempKey = generateVirtualKey();
    const createdKey = await store.createVirtualKey({
      userId: admin.id,
      name: "bench-ephemeral",
      keyPrefix: tempKey.prefix,
      keyHash: tempKey.hash,
      rateLimitRpm: 1_000_000,
    });

    const latencies: number[] = [];
    let okCount = 0;
    let errorCount = 0;
    let nextIdx = 0;
    const benchStart = performance.now();

    const worker = async () => {
      while (true) {
        const current = nextIdx;
        nextIdx += 1;
        if (current >= totalRequests) {
          break;
        }
        const t0 = performance.now();
        const res = await app.inject({
          method: "POST",
          url: "/v1/chat/completions",
          headers: { authorization: `Bearer ${tempKey.rawKey}` },
          payload: {
            model,
            temperature: useCache ? 0 : 0.7,
            messages: [
              {
                role: "user",
                content: useCache
                  ? "cached benchmark prompt"
                  : `benchmark request #${current}`,
              },
            ],
          },
        });
        latencies.push(performance.now() - t0);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          okCount += 1;
        } else {
          errorCount += 1;
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, totalRequests) }, () =>
          worker(),
        ),
      );
    } finally {
      await store.deleteVirtualKey(createdKey.id);
    }

    const durationMs = Math.max(1, performance.now() - benchStart);
    latencies.sort((a, b) => a - b);
    const mem = process.memoryUsage();

    return {
      model,
      totalRequests,
      okCount,
      errorCount,
      rps: Math.round((okCount / (durationMs / 1000)) * 100) / 100,
      successfulRequests: okCount,
      failedRequests: errorCount,
      durationMs: Math.round(durationMs * 100) / 100,
      requestsPerSecond:
        Math.round((okCount / (durationMs / 1000)) * 100) / 100,
      p50Ms:
        Math.round((latencies[Math.floor(latencies.length * 0.5)] ?? 0) * 100) /
        100,
      p95Ms:
        Math.round(
          (latencies[Math.floor(latencies.length * 0.95)] ?? 0) * 100,
        ) / 100,
      p99Ms:
        Math.round(
          (latencies[Math.floor(latencies.length * 0.99)] ?? 0) * 100,
        ) / 100,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100,
    };
  });
}
