import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { createApp, type CreateAppOptions } from "../src/app.js";
import type {
  BudgetEntrySnapshot,
  BudgetLedger,
} from "../src/domain/budget-ledger.js";
import { estimateRequestTokens } from "../src/domain/deployment-eligibility.js";
import {
  calculateProjectedCost,
  calculateTokenCost,
} from "../src/domain/deployment-pricing.js";
import {
  createModelDeployment,
  type ModelDeployment,
  type TokenPrices,
} from "../src/domain/model-deployment.js";
import type { ProviderAdapter } from "../src/domain/provider-adapter.js";
import type { ProviderCredentialStore } from "../src/domain/provider-credentials.js";
import {
  createGenerationResponse,
  createStreamEvent,
  NormalizedProviderError,
  type NormalizedUsage,
} from "../src/domain/provider-contracts.js";
import {
  hashVirtualKeySecret,
  loadTenantRegistry,
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  PERMISSION_KEYS_MANAGE,
} from "../src/domain/tenant-identity.js";
import { parseChatRequest } from "../src/http/chat-completions.js";
import { ProxyError } from "../src/http/proxy-errors.js";

// ---------------------------------------------------------------------------
// Fixtures: one registry with a budgeted tenant, a second budgeted tenant, an
// unlimited tenant, and a team key, plus a priced deployment whose projection
// and settlement cost are computable by hand.
// ---------------------------------------------------------------------------

const SECRETS = {
  budget: "A".repeat(43),
  // A virtual-key secret must round-trip through base64url, so each of these
  // ends in a character whose value is a multiple of four.
  team: "B".repeat(42) + "A",
  other: "C".repeat(42) + "A",
  free: "D".repeat(42) + "A",
  viewer: "E".repeat(43),
} as const;

const PRICES: TokenPrices = Object.freeze({
  currency: "USD",
  unit: "micros_per_million_tokens",
  input: 1_000_000,
  output: 1_000_000,
  cacheRead: 0,
});

const USAGE: NormalizedUsage = Object.freeze({
  inputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 0,
});

const SUCCESS = createGenerationResponse({
  content: "ok",
  finishReason: "stop",
  usage: USAGE,
});

const CHAT_PAYLOAD = Object.freeze({
  model: "mock-chat",
  messages: [{ role: "user", content: "Hello" }],
});

/**
 * The endpoint reserves `inputTokens + outputTokens` micros at these rates:
 * "Hello" is 5 bytes plus 4 framing tokens, and an omitted output limit is
 * 8192 tokens — 8201 micros. Settling USAGE costs 15 micros.
 */
const PROJECTION = 8_201;
const ACTUAL_COST = 15;

function registryJson(
  options: {
    readonly budget?: number;
    readonly other?: number;
  } = {},
): string {
  const chatRole = {
    id: "chat-user",
    enabled: true,
    permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
  };
  const manageRole = {
    id: "viewer",
    enabled: true,
    permissions: [PERMISSION_KEYS_MANAGE],
  };
  const budgetTenant: Record<string, unknown> = {
    id: "budget-tenant",
    name: "Budget Tenant",
    enabled: true,
    roles: [chatRole, manageRole],
    keys: [
      {
        id: "budget-key",
        hash: hashVirtualKeySecret(SECRETS.budget),
        enabled: true,
        roles: ["chat-user"],
      },
      {
        id: "team-key",
        hash: hashVirtualKeySecret(SECRETS.team),
        enabled: true,
        roles: ["chat-user"],
        teamId: "team-a",
      },
      {
        id: "viewer-key",
        hash: hashVirtualKeySecret(SECRETS.viewer),
        enabled: true,
        roles: ["viewer"],
      },
    ],
    teams: [{ id: "team-a", name: "Team A", enabled: true }],
  };
  if (options.budget !== undefined) {
    budgetTenant.budget = { currency: "USD", limitMicros: options.budget };
  }
  return JSON.stringify({
    tenants: [
      budgetTenant,
      {
        id: "other-tenant",
        name: "Other Tenant",
        enabled: true,
        roles: [chatRole],
        keys: [
          {
            id: "other-key",
            hash: hashVirtualKeySecret(SECRETS.other),
            enabled: true,
            roles: ["chat-user"],
          },
        ],
        teams: [],
        budget: {
          currency: "USD",
          limitMicros: options.other ?? 10_000_000,
        },
      },
      {
        id: "free-tenant",
        name: "Free Tenant",
        enabled: true,
        roles: [chatRole],
        keys: [
          {
            id: "free-key",
            hash: hashVirtualKeySecret(SECRETS.free),
            enabled: true,
            roles: ["chat-user"],
          },
        ],
        teams: [],
      },
    ],
  });
}

interface BudgetAppOptions {
  readonly limitMicros?: number;
  readonly otherLimitMicros?: number;
  readonly adapter?: ProviderAdapter;
  readonly adapters?: ReadonlyMap<string, ProviderAdapter>;
  readonly deployments?: readonly ModelDeployment[];
  readonly credentialStore?: ProviderCredentialStore;
  readonly requestTimeoutMs?: number;
}

function createBudgetApp(options: BudgetAppOptions = {}) {
  return createApp({
    tenantRegistry: loadTenantRegistry(
      registryJson({
        ...(options.limitMicros !== undefined
          ? { budget: options.limitMicros }
          : {}),
        ...(options.otherLimitMicros !== undefined
          ? { other: options.otherLimitMicros }
          : {}),
      }),
    ),
    ...(options.adapter !== undefined ? { adapter: options.adapter } : {}),
    ...(options.adapters !== undefined ? { adapters: options.adapters } : {}),
    ...(options.deployments !== undefined
      ? { deployments: options.deployments }
      : {}),
    ...(options.credentialStore !== undefined
      ? { credentialStore: options.credentialStore }
      : {}),
    ...(options.requestTimeoutMs !== undefined
      ? { requestTimeoutMs: options.requestTimeoutMs }
      : {}),
  } satisfies CreateAppOptions);
}

function pricedDeployment(
  overrides: Partial<Parameters<typeof createModelDeployment>[0]> = {},
): ModelDeployment {
  return createModelDeployment({
    deploymentId: "budget-deployment",
    adapterId: "mock",
    providerModelId: "budget-model",
    capabilities: ["generation", "streaming"],
    contextWindowTokens: 131_072,
    prices: PRICES,
    enabled: true,
    ...overrides,
  });
}

function authFor(
  keyId: string,
  secret: string,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return {
    authorization: `Bearer tt_${keyId}_${secret}`,
    "content-type": "application/json",
    ...extra,
  };
}

const CHAT_OPTIONS = {
  method: "POST",
  url: "/v1/chat/completions",
  headers: authFor("budget-key", SECRETS.budget),
  payload: CHAT_PAYLOAD,
} as const;

function ledgerOf(app: { budgetLedger?: BudgetLedger }): BudgetLedger {
  expect(app.budgetLedger).toBeDefined();
  return app.budgetLedger as BudgetLedger;
}

function stateOf(
  app: { budgetLedger?: BudgetLedger },
  tenantId: string,
): BudgetEntrySnapshot {
  const snapshot = ledgerOf(app).inspect(tenantId);
  expect(snapshot).toBeDefined();
  return snapshot as BudgetEntrySnapshot;
}

/** Waits for the handler's terminal finalization to be observable. */
async function until(condition: () => boolean): Promise<void> {
  for (let turn = 0; turn < 500 && !condition(); turn++) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

function projectionFor(payload: unknown, prices: TokenPrices = PRICES): number {
  const { request } = parseChatRequest(payload);
  const projected = calculateProjectedCost(
    prices,
    estimateRequestTokens(request),
  );
  expect(projected).toBeDefined();
  return projected as number;
}

// ---------------------------------------------------------------------------
// Task 3.1 — reserve after eligibility and credentials, before admission
// ---------------------------------------------------------------------------

describe("pre-invocation reservation", () => {
  test("the fixture projection and settlement cost are the documented values", () => {
    expect(projectionFor(CHAT_PAYLOAD)).toBe(PROJECTION);
    expect(calculateTokenCost(PRICES, USAGE)?.totalMicros).toBe(ACTUAL_COST);
  });

  test("a denial returns the fixed envelope, reserves nothing, and invokes no adapter", async () => {
    let calls = 0;
    const app = createBudgetApp({
      limitMicros: PROJECTION - 1,
      adapter: {
        async generate() {
          calls++;
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const response = await app.inject(CHAT_OPTIONS);

      expect(response.statusCode).toBe(429);
      expect(response.json()).toEqual({
        error: {
          message: "Tenant budget exhausted.",
          type: "insufficient_quota",
          param: null,
          code: "budget_exhausted",
        },
      });
      expect(calls).toBe(0);
      await until(() => stateOf(app, "budget-tenant").reservedMicros === 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: BigInt(PROJECTION - 1),
        consumedMicros: 0n,
        reservedMicros: 0n,
      });

      // No amount, currency, tenant, key, team, or deployment detail leaks.
      const wire = response.body + JSON.stringify(response.headers);
      for (const secret of [
        "budget-tenant",
        "budget-key",
        "team-a",
        "USD",
        "micros",
        String(PROJECTION - 1),
        String(PROJECTION),
        "limitMicros",
        "consumed",
      ]) {
        expect(wire).not.toContain(secret);
      }
      expect(response.headers["retry-after"]).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  test("budget denial precedes gateway_busy and consumes no admission permit", async () => {
    const held: {
      resolve: (value: typeof SUCCESS) => void;
      reject: (error: unknown) => void;
    }[] = [];
    let markFull: () => void = () => {};
    const full = new Promise<void>((resolve) => {
      markFull = resolve;
    });
    let calls = 0;
    const adapter: ProviderAdapter = {
      async generate() {
        calls++;
        if (calls > 64) return SUCCESS;
        return new Promise<typeof SUCCESS>((resolve, reject) => {
          held.push({ resolve, reject });
          if (held.length === 64) markFull();
        });
      },
    };
    // Exactly 64 reservations fit, so the 65th is denied by the budget while
    // every admission permit is already taken.
    const app = createBudgetApp({
      limitMicros: 64 * PROJECTION,
      adapter,
      deployments: [pricedDeployment()],
    });
    const inflight = Array.from({ length: 64 }, () =>
      Promise.resolve(app.inject(CHAT_OPTIONS)),
    );
    try {
      await full;
      expect(stateOf(app, "budget-tenant").reservedMicros).toBe(
        BigInt(64 * PROJECTION),
      );

      const denied = await app.inject(CHAT_OPTIONS);
      expect(denied.statusCode).toBe(429);
      expect(denied.json()).toEqual(new ProxyError("budget_exhausted").body);
      expect(calls).toBe(64);

      // Permits are still full: an unbudgeted tenant sees gateway_busy.
      const busy = await app.inject({
        ...CHAT_OPTIONS,
        headers: authFor("free-key", SECRETS.free),
      });
      expect(busy.statusCode).toBe(503);
      expect(busy.json()).toEqual(new ProxyError("gateway_busy").body);

      // Freeing one permit must admit a fresh request: the earlier budget
      // denial held no permit of its own.
      held[0]?.resolve(SUCCESS);
      expect((await inflight[0]).statusCode).toBe(200);
      const admitted = await app.inject({
        ...CHAT_OPTIONS,
        headers: authFor("free-key", SECRETS.free),
      });
      expect(admitted.statusCode).toBe(200);
      expect(calls).toBe(65);
    } finally {
      for (const pending of held) pending.resolve(SUCCESS);
      await Promise.all(inflight);
      await app.close();
    }
  });

  test("authentication and authorization failures precede the budget", async () => {
    const app = createBudgetApp({
      limitMicros: 0,
      deployments: [pricedDeployment()],
    });
    try {
      const unauthorized = await app.inject({
        ...CHAT_OPTIONS,
        headers: authFor("budget-key", "Z".repeat(43)),
      });
      expect(unauthorized.statusCode).toBe(401);
      expect(unauthorized.json()).toEqual(
        new ProxyError("invalid_api_key").body,
      );

      const forbidden = await app.inject({
        ...CHAT_OPTIONS,
        headers: authFor("viewer-key", SECRETS.viewer),
      });
      expect(forbidden.statusCode).toBe(403);
      expect(forbidden.json()).toEqual(
        new ProxyError("permission_denied").body,
      );

      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 0n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("boundary validation failures precede the budget", async () => {
    const app = createBudgetApp({
      limitMicros: 0,
      deployments: [pricedDeployment()],
    });
    try {
      const unknownField = await app.inject({
        ...CHAT_OPTIONS,
        payload: { ...CHAT_PAYLOAD, tenantId: "other-tenant" },
      });
      expect(unknownField.statusCode).toBe(400);
      expect(unknownField.json()).toEqual(
        new ProxyError("invalid_request").body,
      );

      const unknownModel = await app.inject({
        ...CHAT_OPTIONS,
        payload: { ...CHAT_PAYLOAD, model: "other-model" },
      });
      expect(unknownModel.statusCode).toBe(404);
      expect(unknownModel.json()).toEqual(
        new ProxyError("model_not_found").body,
      );

      const wrongMedia = await app.inject({
        ...CHAT_OPTIONS,
        headers: authFor("budget-key", SECRETS.budget, {
          "content-type": "text/plain",
        }),
      });
      expect(wrongMedia.statusCode).toBe(415);
      expect(wrongMedia.json()).toEqual(
        new ProxyError("unsupported_media_type").body,
      );

      const oversized = await app.inject({
        ...CHAT_OPTIONS,
        payload: JSON.stringify({ ...CHAT_PAYLOAD, pad: "x".repeat(70_000) }),
      });
      expect(oversized.statusCode).toBe(413);
      expect(oversized.json()).toEqual(
        new ProxyError("request_too_large").body,
      );

      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 0n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("deployment and credential failures precede the budget", async () => {
    const disabled = createBudgetApp({
      limitMicros: 0,
      deployments: [pricedDeployment({ enabled: false })],
    });
    try {
      const response = await disabled.inject(CHAT_OPTIONS);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual(
        new ProxyError("deployment_unavailable").body,
      );
      expect(stateOf(disabled, "budget-tenant")).toEqual({
        limitMicros: 0n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      await disabled.close();
    }

    const failingStore = {
      size: 1,
      has: () => true,
      resolve() {
        throw new Error("unavailable");
      },
    } as unknown as ProviderCredentialStore;
    const credentialed = createBudgetApp({
      limitMicros: 0,
      deployments: [pricedDeployment({ credentialId: "cred-1" })],
      credentialStore: failingStore,
    });
    try {
      const response = await credentialed.inject(CHAT_OPTIONS);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual(
        new ProxyError("credential_unavailable").body,
      );
      expect(stateOf(credentialed, "budget-tenant")).toEqual({
        limitMicros: 0n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      await credentialed.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 3.2 — non-streaming finalization
// ---------------------------------------------------------------------------

describe("non-streaming finalization", () => {
  test("a successful generation settles its accounting cost", async () => {
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter: {
        async generate() {
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const response = await app.inject(CHAT_OPTIONS);
      expect(response.statusCode).toBe(200);
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000n,
        consumedMicros: BigInt(ACTUAL_COST),
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("an adapter failure releases the reservation in full", async () => {
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter: {
        async generate() {
          throw NormalizedProviderError.create({
            category: "provider_error",
            retryable: false,
            message: "boom",
          });
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const response = await app.inject(CHAT_OPTIONS);
      expect(response.statusCode).toBe(502);
      await until(() => stateOf(app, "budget-tenant").reservedMicros === 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("invalid output releases the reservation and fabricates no cost", async () => {
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter: {
        async generate() {
          return {
            ...SUCCESS,
            usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 2 },
          };
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const response = await app.inject(CHAT_OPTIONS);
      expect(response.statusCode).toBe(502);
      await until(() => stateOf(app, "budget-tenant").reservedMicros === 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("a completed record with unknown cost consumes the full reservation", async () => {
    // The projection still fits the limit, but the settlement total would
    // exceed Number.MAX_SAFE_INTEGER, so the record carries no cost.
    const hugePrices: TokenPrices = Object.freeze({
      currency: "USD",
      unit: "micros_per_million_tokens",
      input: 1_000_000,
      output: Number.MAX_SAFE_INTEGER,
      cacheRead: 0,
    });
    const projected = projectionFor(CHAT_PAYLOAD, hugePrices);
    const app = createBudgetApp({
      limitMicros: 100_000_000_000_000,
      adapter: {
        async generate() {
          return createGenerationResponse({
            content: "ok",
            finishReason: "stop",
            usage: {
              inputTokens: 10,
              outputTokens: 2_000_000,
              cacheReadTokens: 0,
            },
          });
        },
      },
      deployments: [pricedDeployment({ prices: hugePrices })],
    });
    const captured: Array<{ cost?: unknown } | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      const response = await app.inject(CHAT_OPTIONS);
      expect(response.statusCode).toBe(200);
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);
      expect(captured[0]?.cost).toBeUndefined();
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000_000_000_000n,
        consumedMicros: BigInt(projected),
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 3.3 — streaming finalization
// ---------------------------------------------------------------------------

function streamingAdapter(withUsage: boolean): ProviderAdapter {
  return {
    async generate() {
      return SUCCESS;
    },
    async *stream() {
      yield createStreamEvent({ type: "content_delta", delta: "Hi" });
      if (withUsage) yield createStreamEvent({ type: "usage", usage: USAGE });
      yield createStreamEvent({ type: "completed", finishReason: "stop" });
    },
  };
}

describe("streaming finalization", () => {
  test("a completed stream settles its accounting cost", async () => {
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter: streamingAdapter(true),
      deployments: [pricedDeployment()],
    });
    try {
      const response = await app.inject({
        ...CHAT_OPTIONS,
        payload: { ...CHAT_PAYLOAD, stream: true },
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("data: [DONE]");
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000n,
        consumedMicros: BigInt(ACTUAL_COST),
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("a completed stream without usage consumes the full reservation", async () => {
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter: streamingAdapter(false),
      deployments: [pricedDeployment()],
    });
    try {
      const response = await app.inject({
        ...CHAT_OPTIONS,
        payload: { ...CHAT_PAYLOAD, stream: true },
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("data: [DONE]");
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000n,
        consumedMicros: BigInt(PROJECTION),
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("a client disconnect releases the reservation", async () => {
    let markEntered: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const adapter: ProviderAdapter = {
      async generate() {
        return SUCCESS;
      },
      async *stream(invocation) {
        yield createStreamEvent({ type: "content_delta", delta: "Partial" });
        markEntered();
        await new Promise<void>((resolve) => {
          const signal = invocation.signal;
          if (signal === undefined || signal.aborted) {
            resolve();
            return;
          }
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter,
      deployments: [pricedDeployment()],
    });
    let raw: { emit(event: string): unknown } | undefined;
    app.addHook("preHandler", async (request, reply) => {
      if (request.url.startsWith("/v1/chat/completions")) raw = reply.raw;
    });
    try {
      const inflight = app.inject({
        ...CHAT_OPTIONS,
        payload: { ...CHAT_PAYLOAD, stream: true },
      });
      await entered;
      expect(stateOf(app, "budget-tenant").reservedMicros).toBe(
        BigInt(PROJECTION),
      );

      // Node delivers `close` on the hijacked response when the client
      // disconnects; emit the same event so the stream ends quietly.
      raw?.emit("close");
      await inflight.catch(() => undefined);
      await until(() => stateOf(app, "budget-tenant").reservedMicros === 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("a deadline releases the reservation", async () => {
    const adapter: ProviderAdapter = {
      async generate() {
        return SUCCESS;
      },
      async *stream(invocation) {
        yield createStreamEvent({ type: "content_delta", delta: "Partial" });
        await new Promise<void>((resolve) => {
          const signal = invocation.signal;
          if (signal === undefined || signal.aborted) {
            resolve();
            return;
          }
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter,
      deployments: [pricedDeployment()],
      requestTimeoutMs: 20,
    });
    try {
      const response = await app.inject({
        ...CHAT_OPTIONS,
        payload: { ...CHAT_PAYLOAD, stream: true },
      });
      expect(response.statusCode).toBe(200);
      await until(() => stateOf(app, "budget-tenant").reservedMicros === 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("shutdown releases the reservation", async () => {
    let markEntered: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const adapter: ProviderAdapter = {
      async generate() {
        return SUCCESS;
      },
      async *stream(invocation) {
        yield createStreamEvent({ type: "content_delta", delta: "Partial" });
        markEntered();
        await new Promise<void>((resolve) => {
          const signal = invocation.signal;
          if (signal === undefined || signal.aborted) {
            resolve();
            return;
          }
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter,
      deployments: [pricedDeployment()],
    });
    let closed = false;
    const url = new URL(await app.listen({ host: "127.0.0.1", port: 0 }));
    const payload = JSON.stringify({ ...CHAT_PAYLOAD, stream: true });
    try {
      await new Promise<void>((resolve) => {
        const request = httpRequest(
          {
            hostname: url.hostname,
            port: url.port,
            path: "/v1/chat/completions",
            method: "POST",
            headers: {
              authorization: `Bearer tt_budget-key_${SECRETS.budget}`,
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            },
          },
          () => {
            resolve();
          },
        );
        request.on("error", () => resolve());
        request.write(payload);
        request.end();
      });
      await entered;
      expect(stateOf(app, "budget-tenant").reservedMicros).toBe(
        BigInt(PROJECTION),
      );

      await app.close();
      closed = true;
      await until(() => stateOf(app, "budget-tenant").reservedMicros === 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: 100_000n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
    } finally {
      if (!closed) await app.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 3.4 — one reservation per request
// ---------------------------------------------------------------------------

describe("retries and fallback", () => {
  test("retries share one reservation and settle once", async () => {
    let calls = 0;
    const app = createBudgetApp({
      // Exactly one reservation fits: a per-attempt reservation would deny.
      limitMicros: PROJECTION,
      adapter: {
        async generate() {
          calls++;
          if (calls < 3) {
            throw NormalizedProviderError.create({
              category: "provider_error",
              retryable: true,
              message: "transient",
            });
          }
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const response = await app.inject(CHAT_OPTIONS);
      expect(response.statusCode).toBe(200);
      expect(calls).toBe(3);
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: BigInt(PROJECTION),
        consumedMicros: BigInt(ACTUAL_COST),
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });

  test("fallback reuses the initial selection's single reservation", async () => {
    const calls: string[] = [];
    let secondaryFailures = 0;
    const success = () =>
      createGenerationResponse({
        content: "ok",
        finishReason: "stop",
        usage: { inputTokens: 0, outputTokens: 100, cacheReadTokens: 0 },
      });
    const app = createBudgetApp({
      limitMicros: PROJECTION,
      deployments: [
        pricedDeployment({ deploymentId: "primary", adapterId: "primary" }),
        pricedDeployment({
          deploymentId: "secondary",
          adapterId: "secondary",
          prices: Object.freeze({
            currency: "USD",
            unit: "micros_per_million_tokens",
            input: 0,
            output: 1_000_000,
            cacheRead: 0,
          }),
        }),
      ],
      adapters: new Map([
        [
          "primary",
          {
            async generate() {
              calls.push("primary");
              return success();
            },
          } satisfies ProviderAdapter,
        ],
        [
          "secondary",
          {
            async generate() {
              calls.push("secondary");
              // The router selects the cheaper projection first and only
              // excludes a deployment after its second failure, so the
              // secondary must fail twice before the fallback lands.
              if (secondaryFailures++ < 2) {
                throw NormalizedProviderError.create({
                  category: "provider_error",
                  retryable: true,
                  message: "secondary down",
                });
              }
              return success();
            },
          } satisfies ProviderAdapter,
        ],
      ]),
    });
    try {
      const response = await app.inject(CHAT_OPTIONS);
      expect(response.statusCode).toBe(200);
      expect(calls).toEqual(["secondary", "secondary", "primary"]);
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);
      // One reservation against the initial selection, settled at the
      // fallback's actual cost of 100 micros.
      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: BigInt(PROJECTION),
        consumedMicros: 100n,
        reservedMicros: 0n,
      });
    } finally {
      await app.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 4.1 — trusted scope only
// ---------------------------------------------------------------------------

describe("trusted budget scope", () => {
  test("body, header, query, and path identifiers cannot select another counter", async () => {
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter: {
        async generate() {
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const spoofedBody = await app.inject({
        ...CHAT_OPTIONS,
        payload: {
          ...CHAT_PAYLOAD,
          tenantId: "other-tenant",
          keyId: "other-key",
          teamId: "team-a",
          budget: { currency: "USD", limitMicros: 1 },
        },
      });
      expect(spoofedBody.statusCode).toBe(400);
      expect(spoofedBody.json()).toEqual(
        new ProxyError("invalid_request").body,
      );

      const spoofedHeaders = await app.inject({
        ...CHAT_OPTIONS,
        url: "/v1/chat/completions?tenantId=other-tenant&teamId=team-a",
        headers: authFor("budget-key", SECRETS.budget, {
          "x-tenant-id": "other-tenant",
          "x-team-id": "team-a",
          "x-budget-limit": "1",
        }),
      });
      expect(spoofedHeaders.statusCode).toBe(200);
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);

      const unknownPath = await app.inject({
        ...CHAT_OPTIONS,
        url: "/v1/other-tenant/chat/completions",
      });
      expect(unknownPath.statusCode).toBe(404);

      expect(stateOf(app, "budget-tenant").consumedMicros).toBe(
        BigInt(ACTUAL_COST),
      );
      expect(stateOf(app, "other-tenant")).toEqual({
        limitMicros: 10_000_000n,
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
      expect(ledgerOf(app).inspect("team-a")).toBeUndefined();
      expect(ledgerOf(app).size).toBe(2);
    } finally {
      await app.close();
    }
  });

  test("a team key consumes its tenant's budget", async () => {
    const app = createBudgetApp({
      limitMicros: PROJECTION,
      adapter: {
        async generate() {
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const withTeam = await app.inject({
        ...CHAT_OPTIONS,
        headers: authFor("team-key", SECRETS.team),
      });
      expect(withTeam.statusCode).toBe(200);
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);
      expect(stateOf(app, "budget-tenant").consumedMicros).toBe(
        BigInt(ACTUAL_COST),
      );

      // The same counter is now exhausted for every key of the tenant.
      const withBudgetKey = await app.inject(CHAT_OPTIONS);
      expect(withBudgetKey.statusCode).toBe(429);
      expect(withBudgetKey.json()).toEqual(
        new ProxyError("budget_exhausted").body,
      );
      expect(ledgerOf(app).size).toBe(2);
    } finally {
      await app.close();
    }
  });

  test("one tenant's exhaustion leaves other tenants unaffected", async () => {
    const app = createBudgetApp({
      limitMicros: PROJECTION - 1,
      adapter: {
        async generate() {
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const denied = await app.inject(CHAT_OPTIONS);
      expect(denied.statusCode).toBe(429);

      for (const headers of [
        authFor("other-key", SECRETS.other),
        authFor("free-key", SECRETS.free),
      ]) {
        const allowed = await app.inject({ ...CHAT_OPTIONS, headers });
        expect(allowed.statusCode).toBe(200);
      }
      await until(() => stateOf(app, "other-tenant").consumedMicros > 0n);

      expect(stateOf(app, "budget-tenant")).toEqual({
        limitMicros: BigInt(PROJECTION - 1),
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
      expect(stateOf(app, "other-tenant").consumedMicros).toBe(
        BigInt(ACTUAL_COST),
      );
      expect(ledgerOf(app).inspect("free-tenant")).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 4.2 — response parity
// ---------------------------------------------------------------------------

function normalizeJsonBody(body: string): Record<string, unknown> {
  const parsed = JSON.parse(body) as Record<string, unknown>;
  delete parsed.id;
  delete parsed.created;
  return parsed;
}

function normalizeSseBody(
  body: string,
): Array<Record<string, unknown> | string> {
  return body
    .split("\n\n")
    .filter((frame) => frame.length > 0)
    .map((frame) => {
      if (frame === "data: [DONE]") return frame;
      const parsed = JSON.parse(frame.slice("data: ".length)) as Record<
        string,
        unknown
      >;
      delete parsed.id;
      delete parsed.created;
      return parsed;
    });
}

describe("response parity", () => {
  test("JSON responses are byte-identical with and without a budget", async () => {
    const unlimited = createBudgetApp({
      adapter: {
        async generate() {
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    const budgeted = createBudgetApp({
      limitMicros: 100_000,
      adapter: {
        async generate() {
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const before = await unlimited.inject(CHAT_OPTIONS);
      const after = await budgeted.inject(CHAT_OPTIONS);

      expect(before.statusCode).toBe(200);
      expect(after.statusCode).toBe(before.statusCode);
      expect(normalizeJsonBody(after.body)).toEqual(
        normalizeJsonBody(before.body),
      );
      expect(Object.keys(after.headers).sort()).toEqual(
        Object.keys(before.headers).sort(),
      );
      expect(after.headers["content-type"]).toBe(
        before.headers["content-type"],
      );
      await until(() => stateOf(budgeted, "budget-tenant").consumedMicros > 0n);
      expect(stateOf(budgeted, "budget-tenant").consumedMicros).toBe(
        BigInt(ACTUAL_COST),
      );
    } finally {
      await unlimited.close();
      await budgeted.close();
    }
  });

  test("SSE frames are byte-identical with and without a budget", async () => {
    const payload = {
      ...CHAT_PAYLOAD,
      stream: true,
      stream_options: { include_usage: true },
    };
    const unlimited = createBudgetApp({
      adapter: streamingAdapter(true),
      deployments: [pricedDeployment()],
    });
    const budgeted = createBudgetApp({
      limitMicros: 100_000,
      adapter: streamingAdapter(true),
      deployments: [pricedDeployment()],
    });
    try {
      const before = await unlimited.inject({
        ...CHAT_OPTIONS,
        payload,
      });
      const after = await budgeted.inject({
        ...CHAT_OPTIONS,
        payload,
      });

      expect(before.statusCode).toBe(200);
      expect(after.statusCode).toBe(before.statusCode);
      expect(normalizeSseBody(after.body)).toEqual(
        normalizeSseBody(before.body),
      );
      expect(normalizeSseBody(after.body).at(-1)).toBe("data: [DONE]");
      expect(Object.keys(after.headers).sort()).toEqual(
        Object.keys(before.headers).sort(),
      );
      await until(() => stateOf(budgeted, "budget-tenant").consumedMicros > 0n);
    } finally {
      await unlimited.close();
      await budgeted.close();
    }
  });

  test("no budget state appears on the wire", async () => {
    const app = createBudgetApp({
      limitMicros: PROJECTION - 1,
      adapter: streamingAdapter(true),
      deployments: [pricedDeployment()],
    });
    try {
      for (const payload of [CHAT_PAYLOAD, { ...CHAT_PAYLOAD, stream: true }]) {
        const response = await app.inject({ ...CHAT_OPTIONS, payload });
        const wire = response.body + JSON.stringify(response.headers);
        for (const secret of [
          "limitMicros",
          "consumedMicros",
          "reservedMicros",
          "budget-tenant",
          "USD",
          "micros",
          String(PROJECTION - 1),
        ]) {
          expect(wire).not.toContain(secret);
        }
        expect(response.statusCode).toBe(429);
      }
    } finally {
      await app.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Tasks 4.3 and 4.4 — in-memory bounds, shutdown, and restart
// ---------------------------------------------------------------------------

describe("in-memory bounds and lifecycle", () => {
  test("reservation and settlement perform no I/O, timer, worker, queue, or handle operation", async () => {
    const app = createBudgetApp({
      limitMicros: 1_000_000,
      deployments: [pricedDeployment()],
    });
    const ledger = ledgerOf(app);
    const globals = globalThis as unknown as Record<string, unknown>;
    const names = [
      "fetch",
      "setTimeout",
      "setInterval",
      "setImmediate",
      "queueMicrotask",
    ] as const;
    const originals = new Map<string, unknown>();
    const calls: string[] = [];
    for (const name of names) {
      originals.set(name, globals[name]);
      globals[name] = () => {
        calls.push(name);
        throw new Error(`budget attempted ${name}`);
      };
    }
    const globalKeysBefore = Reflect.ownKeys(globalThis).length;
    try {
      for (let attempt = 0; attempt < 1_000; attempt++) {
        const reservation = ledger.reserve("budget-tenant", PROJECTION);
        expect(reservation).toBeDefined();
        if (reservation !== undefined) {
          if (attempt % 2 === 0) ledger.settle(reservation, ACTUAL_COST);
          else ledger.release(reservation);
        }
        expect(ledger.reserve("free-tenant", PROJECTION)).toBeDefined();
      }
    } finally {
      for (const name of names) globals[name] = originals.get(name);
      await app.close();
    }
    expect(calls).toEqual([]);
    expect(Reflect.ownKeys(globalThis).length).toBe(globalKeysBefore);
  });

  test("the ledger source has no I/O, timer, worker, queue, telemetry, or global collection", () => {
    const source = readFileSync(
      new URL("../src/domain/budget-ledger.ts", import.meta.url),
      "utf8",
    );
    const forbidden = [
      /\bfrom\s+["']node:/,
      /\brequire\s*\(/,
      /\bfetch\s*\(/,
      /\bsetTimeout\s*\(/,
      /\bsetInterval\s*\(/,
      /\bsetImmediate\s*\(/,
      /\bqueueMicrotask\s*\(/,
      /\bnew\s+Worker\b/,
      /\bMath\.random\b/,
      /\bDate\b/,
      /\bconsole\./,
      /\bprocess\./,
      /\bBun\b/,
      /\bDeno\b/,
    ];
    for (const pattern of forbidden) expect(source).not.toMatch(pattern);
  });

  test("the ledger never grows at request time", async () => {
    const app = createBudgetApp({
      limitMicros: 100_000,
      adapter: {
        async generate() {
          return SUCCESS;
        },
      },
      deployments: [pricedDeployment()],
    });
    try {
      const ledger = ledgerOf(app);
      expect(ledger.size).toBe(2);
      for (let attempt = 0; attempt < 25; attempt++) {
        await app.inject(CHAT_OPTIONS);
        await app.inject({
          ...CHAT_OPTIONS,
          headers: authFor("free-key", SECRETS.free),
        });
        await app.inject({
          ...CHAT_OPTIONS,
          headers: authFor("other-key", SECRETS.other),
        });
      }
      await until(() => stateOf(app, "budget-tenant").consumedMicros > 0n);
      expect(ledger.size).toBe(2);
      expect(ledger.inspect("unknown-tenant")).toBeUndefined();
      expect(stateOf(app, "budget-tenant").limitMicros).toBe(100_000n);
    } finally {
      await app.close();
    }
  });

  test("shutdown does not drain or wait on the ledger", async () => {
    const app = createBudgetApp({
      limitMicros: 100_000,
      deployments: [pricedDeployment()],
    });
    const ledger = ledgerOf(app);
    const outstanding = ledger.reserve("budget-tenant", PROJECTION);
    expect(outstanding).toBeDefined();

    await app.close();

    // Closing neither waited for nor cleared the outstanding reservation.
    expect(ledger.inspect("budget-tenant")).toEqual({
      limitMicros: 100_000n,
      consumedMicros: 0n,
      reservedMicros: BigInt(PROJECTION),
    });
  });

  test("restart resets consumption and reloads the same limit", async () => {
    const keys = registryJson({ budget: PROJECTION });
    const adapter: ProviderAdapter = {
      async generate() {
        return SUCCESS;
      },
    };
    const options = {
      tenantRegistry: loadTenantRegistry(keys),
      adapter,
      deployments: [pricedDeployment()],
    } as const;

    const first = createApp(options);
    try {
      const admitted = await first.inject(CHAT_OPTIONS);
      expect(admitted.statusCode).toBe(200);
      await until(() => stateOf(first, "budget-tenant").consumedMicros > 0n);
      expect(stateOf(first, "budget-tenant")).toEqual({
        limitMicros: BigInt(PROJECTION),
        consumedMicros: BigInt(ACTUAL_COST),
        reservedMicros: 0n,
      });

      // The same registry now fits one reservation per restart only.
      const denied = await first.inject(CHAT_OPTIONS);
      expect(denied.statusCode).toBe(429);
    } finally {
      await first.close();
    }

    const second = createApp(options);
    try {
      expect(stateOf(second, "budget-tenant")).toEqual({
        limitMicros: BigInt(PROJECTION),
        consumedMicros: 0n,
        reservedMicros: 0n,
      });
      const admitted = await second.inject(CHAT_OPTIONS);
      expect(admitted.statusCode).toBe(200);
    } finally {
      await second.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 4.5 — the documented error matches the emitted envelope
// ---------------------------------------------------------------------------

test("the documented error table row matches the emitted envelope", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const row = readme
    .split("\n")
    .find(
      (line) => line.startsWith("|") && line.includes("`budget_exhausted`"),
    );
  expect(row).toBeDefined();

  const emitted = new ProxyError("budget_exhausted");
  expect(row).toContain(String(emitted.statusCode));
  expect(row).toContain("`insufficient_quota`");
  expect(row).toContain("`budget_exhausted`");
  expect(emitted.statusCode).toBe(429);
  expect(emitted.body).toEqual({
    error: {
      message: "Tenant budget exhausted.",
      type: "insufficient_quota",
      param: null,
      code: "budget_exhausted",
    },
  });
});
