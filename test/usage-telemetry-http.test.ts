import { expect, spyOn, test } from "bun:test";
import { request as httpRequest } from "node:http";

import { createApp } from "../src/app.js";
import { createModelDeployment } from "../src/domain/model-deployment.js";
import {
  createGenerationResponse,
  createStreamEvent,
  NormalizedProviderError,
  type NormalizedUsage,
} from "../src/domain/provider-contracts.js";
import type { ProviderAdapter } from "../src/domain/provider-adapter.js";
import { createTokenAccountingRecord } from "../src/domain/token-accounting.js";
import type { TokenAccountingRecord } from "../src/domain/token-accounting.js";
import {
  createUsageTelemetryPipeline,
  USAGE_TELEMETRY_FLUSH_INTERVAL_MS,
  USAGE_TELEMETRY_QUEUE_CAPACITY,
  type UsageTelemetrySink,
} from "../src/domain/usage-telemetry.js";
import {
  loadTenantRegistry,
  PERMISSION_CHAT_COMPLETIONS_CREATE,
} from "../src/domain/tenant-identity.js";
import {
  TEST_AUTHORIZATION,
  TEST_KEY_HASH,
  TEST_KEY_ID,
  TEST_ROLE_ID,
  TEST_TENANT_ID,
  TEST_TENANT_KEYS,
} from "./tenant-fixtures.js";

const usage: NormalizedUsage = {
  inputTokens: 4,
  outputTokens: 2,
  cacheReadTokens: 1,
};

const pricedDeployment = createModelDeployment({
  deploymentId: "priced-deployment",
  adapterId: "mock",
  providerModelId: "mock-chat-model",
  capabilities: ["generation", "streaming"],
  contextWindowTokens: 131_072,
  prices: {
    currency: "USD",
    unit: "micros_per_million_tokens",
    input: 1_000_000,
    output: 2_000_000,
    cacheRead: 500_000,
  },
  enabled: true,
});

function nonStreamingAdapter(): ProviderAdapter {
  return {
    async generate() {
      return createGenerationResponse({
        content: "Mock response.",
        finishReason: "stop",
        usage,
      });
    },
  };
}

function streamingAdapter(withUsage: boolean): ProviderAdapter {
  return {
    async generate() {
      return createGenerationResponse({
        content: "Mock response.",
        finishReason: "stop",
        usage,
      });
    },
    async *stream() {
      yield createStreamEvent({ type: "content_delta", delta: "Hi" });
      if (withUsage) yield createStreamEvent({ type: "usage", usage });
      yield createStreamEvent({ type: "completed", finishReason: "stop" });
    },
  };
}

interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly pipeline: ReturnType<typeof createUsageTelemetryPipeline>;
  readonly batches: string[][];
  readonly diagnostics: string[];
  readonly closes: () => number;
}

function harness(
  options: {
    readonly adapter?: ProviderAdapter;
    readonly requestTimeoutMs?: number;
    readonly registry?: string;
    readonly sink?: UsageTelemetrySink;
  } = {},
): Harness {
  const batches: string[][] = [];
  let closeCount = 0;
  const sink: UsageTelemetrySink = options.sink ?? {
    async write(batch) {
      batches.push([...batch]);
    },
    async close() {
      closeCount++;
    },
  };
  const diagnostics: string[] = [];
  const pipeline = createUsageTelemetryPipeline({
    sink,
    diagnostic: (message) => diagnostics.push(message),
  });
  const app = createApp({
    tenantRegistry: loadTenantRegistry(options.registry ?? TEST_TENANT_KEYS),
    ...(options.adapter !== undefined ? { adapter: options.adapter } : {}),
    ...(options.requestTimeoutMs !== undefined
      ? { requestTimeoutMs: options.requestTimeoutMs }
      : {}),
    deployments: [pricedDeployment],
    usageTelemetry: pipeline,
  });
  return {
    app,
    pipeline,
    batches,
    diagnostics,
    closes: () => closeCount,
  };
}

function completionRequest(stream = false) {
  return {
    method: "POST" as const,
    url: "/v1/chat/completions",
    headers: {
      authorization: TEST_AUTHORIZATION,
      "content-type": "application/json",
    },
    payload: {
      model: "mock-chat",
      messages: [{ role: "user", content: "Hello" }],
      ...(stream
        ? { stream: true, stream_options: { include_usage: true } }
        : {}),
    },
  };
}

function parseEvents(
  batches: readonly string[][],
): Array<Record<string, unknown>> {
  return batches
    .flat()
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function normalizeWire(body: string): string {
  return body
    .replace(/chatcmpl-[0-9a-f-]{36}/g, "chatcmpl-<id>")
    .replace(/"created":\d+/g, '"created":0');
}

function teamRegistry(): string {
  return JSON.stringify({
    tenants: [
      {
        id: TEST_TENANT_ID,
        name: "Test Tenant",
        enabled: true,
        roles: [
          {
            id: TEST_ROLE_ID,
            enabled: true,
            permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
          },
        ],
        teams: [{ id: "team-a", name: "Team A", enabled: true }],
        keys: [
          {
            id: TEST_KEY_ID,
            hash: TEST_KEY_HASH,
            enabled: true,
            roles: [TEST_ROLE_ID],
            teamId: "team-a",
          },
        ],
      },
    ],
  });
}

function budgetRegistry(): string {
  return JSON.stringify({
    tenants: [
      {
        id: TEST_TENANT_ID,
        name: "Test Tenant",
        enabled: true,
        budget: { currency: "USD", limitMicros: 10_000_000 },
        roles: [
          {
            id: TEST_ROLE_ID,
            enabled: true,
            permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
          },
        ],
        keys: [
          {
            id: TEST_KEY_ID,
            hash: TEST_KEY_HASH,
            enabled: true,
            roles: [TEST_ROLE_ID],
          },
        ],
      },
    ],
  });
}

async function closeHarness(target: Harness): Promise<void> {
  await target.app.close();
}

test("a non-streaming completion enqueues exactly one event copied from its record", async () => {
  const target = harness({ adapter: nonStreamingAdapter() });
  const records: Array<TokenAccountingRecord | null> = [];
  target.app.addHook("onResponse", async (request) => {
    records.push(request.tokenAccounting);
  });

  try {
    const response = await target.app.inject(completionRequest());
    expect(response.statusCode).toBe(200);

    await closeHarness(target);

    expect(records).toHaveLength(1);
    const record = records[0] as TokenAccountingRecord;
    const events = parseEvents(target.batches);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      version: 1,
      type: "usage",
      tenantId: record.tenantId,
      keyId: record.keyId,
      deploymentId: record.deploymentId,
      stream: false,
      usage: {
        inputTokens: record.usage?.inputTokens,
        outputTokens: record.usage?.outputTokens,
        cacheReadTokens: record.usage?.cacheReadTokens,
      },
      cost: {
        currency: record.cost?.currency,
        unit: record.cost?.unit,
        totalMicros: record.cost?.totalMicros,
      },
    });
  } finally {
    if (target.app.server.listening) await target.app.close();
  }
});

test("a streaming completion with usage enqueues exactly one stream:true event", async () => {
  const target = harness({ adapter: streamingAdapter(true) });

  try {
    const response = await target.app.inject(completionRequest(true));
    expect(response.statusCode).toBe(200);
    await closeHarness(target);

    const events = parseEvents(target.batches);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      version: 1,
      type: "usage",
      tenantId: TEST_TENANT_ID,
      keyId: TEST_KEY_ID,
      deploymentId: "priced-deployment",
      stream: true,
    });
    expect(events[0]?.usage).toEqual(usage);
    expect(events[0]?.cost).toBeDefined();
  } finally {
    if (target.app.server.listening) await target.app.close();
  }
});

test("a completed stream without a usage event leaves usage and cost absent", async () => {
  const target = harness({ adapter: streamingAdapter(false) });

  try {
    const response = await target.app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: {
        authorization: TEST_AUTHORIZATION,
        "content-type": "application/json",
      },
      payload: {
        model: "mock-chat",
        messages: [{ role: "user", content: "Hello" }],
        stream: true,
      },
    });
    expect(response.statusCode).toBe(200);
    await closeHarness(target);

    const [event] = parseEvents(target.batches);
    expect(event).toBeDefined();
    expect(event).toMatchObject({ stream: true });
    expect("usage" in (event as object)).toBe(false);
    expect("cost" in (event as object)).toBe(false);
    expect(Object.keys(event as object)).toEqual([
      "version",
      "type",
      "tenantId",
      "keyId",
      "deploymentId",
      "stream",
    ]);
  } finally {
    if (target.app.server.listening) await target.app.close();
  }
});

test("an adapter failure, invalid output, and unauthenticated request enqueue nothing", async () => {
  const failing: ProviderAdapter = {
    async generate() {
      throw new Error("SECRET-PROVIDER-FAILURE");
    },
  };
  const invalid: ProviderAdapter = {
    async generate() {
      return {
        content: "Hi",
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 2 },
      } as unknown as ReturnType<typeof createGenerationResponse>;
    },
  };

  for (const adapter of [failing, invalid]) {
    const target = harness({ adapter });
    try {
      const response = await target.app.inject(completionRequest());
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      await closeHarness(target);
      expect(target.pipeline.snapshot().enqueued).toBe(0);
      expect(target.batches).toHaveLength(0);
    } finally {
      if (target.app.server.listening) await target.app.close();
    }
  }

  const target = harness({ adapter: nonStreamingAdapter() });
  try {
    const response = await target.app.inject({
      ...completionRequest(),
      headers: { "content-type": "application/json" },
    });
    expect(response.statusCode).toBe(401);
    await closeHarness(target);
    expect(target.pipeline.snapshot().enqueued).toBe(0);
  } finally {
    if (target.app.server.listening) await target.app.close();
  }
});

test("a deadline enqueues nothing", async () => {
  const hanging: ProviderAdapter = {
    async generate(invocation) {
      await new Promise<void>((resolve) => {
        const signal = invocation.signal;
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      throw NormalizedProviderError.create({
        category: "timeout",
        retryable: false,
        message: "deadline",
      });
    },
  };
  const target = harness({ adapter: hanging, requestTimeoutMs: 20 });

  try {
    const response = await target.app.inject(completionRequest());
    expect(response.statusCode).toBe(504);
    await closeHarness(target);
    expect(target.pipeline.snapshot().enqueued).toBe(0);
    expect(target.batches).toHaveLength(0);
  } finally {
    if (target.app.server.listening) await target.app.close();
  }
});

test("a client-disconnected stream enqueues nothing", async () => {
  const adapter: ProviderAdapter = {
    async generate() {
      return createGenerationResponse({
        content: "Mock response.",
        finishReason: "stop",
        usage,
      });
    },
    async *stream(invocation) {
      yield createStreamEvent({ type: "content_delta", delta: "Hi" });
      await new Promise<void>((resolve) => {
        const signal = invocation.signal;
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  };
  const target = harness({ adapter });

  try {
    const url = new URL(
      await target.app.listen({ host: "127.0.0.1", port: 0 }),
    );
    const payload = JSON.stringify({
      model: "mock-chat",
      messages: [{ role: "user", content: "Hello" }],
      stream: true,
    });
    await new Promise<void>((resolve) => {
      const request = httpRequest(
        {
          hostname: url.hostname,
          port: url.port,
          path: "/v1/chat/completions",
          method: "POST",
          headers: {
            authorization: TEST_AUTHORIZATION,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(payload),
          },
        },
        (response) => {
          response.once("data", () => {
            request.destroy();
            resolve();
          });
          response.on("end", () => resolve());
          response.on("error", () => resolve());
        },
      );
      request.on("error", () => resolve());
      request.write(payload);
      request.end();
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    await closeHarness(target);

    expect(target.pipeline.snapshot().enqueued).toBe(0);
    expect(target.batches).toHaveLength(0);
  } finally {
    if (target.app.server.listening) await target.app.close();
  }
});

test("a stream aborted by shutdown enqueues nothing", async () => {
  const adapter: ProviderAdapter = {
    async generate() {
      return createGenerationResponse({
        content: "Mock response.",
        finishReason: "stop",
        usage,
      });
    },
    async *stream(invocation) {
      yield createStreamEvent({ type: "content_delta", delta: "Partial" });
      await new Promise<void>((resolve) => {
        const signal = invocation.signal;
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  };
  const target = harness({ adapter });

  const url = new URL(await target.app.listen({ host: "127.0.0.1", port: 0 }));
  const payload = JSON.stringify({
    model: "mock-chat",
    messages: [{ role: "user", content: "Hello" }],
    stream: true,
  });
  await new Promise<void>((resolve) => {
    const request = httpRequest(
      {
        hostname: url.hostname,
        port: url.port,
        path: "/v1/chat/completions",
        method: "POST",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
      },
      (response) => {
        response.on("data", () => {
          void target.app.close();
        });
        response.on("end", () => resolve());
        response.on("error", () => resolve());
        response.on("close", () => resolve());
      },
    );
    request.on("error", () => resolve());
    request.write(payload);
    request.end();
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (target.app.server.listening) await target.app.close();

  expect(target.pipeline.snapshot().enqueued).toBe(0);
  expect(target.batches).toHaveLength(0);
});

test("a sink that never settles does not delay or alter JSON or SSE responses", async () => {
  const pending = new Promise<void>(() => undefined);
  const hangingSink: UsageTelemetrySink = {
    async write() {
      await pending;
    },
    async close() {
      await pending;
    },
  };

  for (const stream of [false, true]) {
    const adapter = stream ? streamingAdapter(true) : nonStreamingAdapter();
    const baseline = createApp({
      tenantRegistry: loadTenantRegistry(TEST_TENANT_KEYS),
      adapter,
      deployments: [pricedDeployment],
    });
    const enabled = harness({ adapter, sink: hangingSink });

    try {
      const expected = await baseline.inject(completionRequest(stream));
      const actual = await enabled.app.inject(completionRequest(stream));

      expect(actual.statusCode).toBe(expected.statusCode);
      expect(actual.headers["content-type"]).toBe(
        expected.headers["content-type"],
      );
      expect(normalizeWire(actual.body)).toBe(normalizeWire(expected.body));
      expect(actual.body).not.toContain("usage-telemetry");
      expect(actual.body).not.toContain("enqueued");
    } finally {
      await baseline.close();
      // The hanging sink is deliberately abandoned: the queued write must
      // never be needed to finish the response.
    }
  }
});

test("a full queue and a failing sink leave responses byte-identical", async () => {
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sink: UsageTelemetrySink = {
    async write() {
      await held;
    },
    async close() {
      await held;
    },
  };
  const enabled = harness({ adapter: nonStreamingAdapter(), sink });

  // Fill the bounded queue through the same pipeline the request path uses:
  // one flush moves a batch in flight, then the queue is refilled to capacity.
  for (let index = 0; index <= USAGE_TELEMETRY_QUEUE_CAPACITY; index++) {
    enabled.pipeline.enqueue(
      createTokenAccountingRecord({
        tenantId: "tenant",
        keyId: "key",
        deploymentId: "deployment",
        stream: false,
      }),
    );
  }
  expect(enabled.pipeline.snapshot().dropped).toBe(1);
  for (let index = 0; index < 20; index++) await Promise.resolve();
  for (let index = 0; index < 64; index++) {
    enabled.pipeline.enqueue(
      createTokenAccountingRecord({
        tenantId: "tenant",
        keyId: "key",
        deploymentId: "deployment",
        stream: false,
      }),
    );
  }
  expect(enabled.pipeline.snapshot().queued).toBe(
    USAGE_TELEMETRY_QUEUE_CAPACITY,
  );

  const baseline = createApp({
    tenantRegistry: loadTenantRegistry(TEST_TENANT_KEYS),
    adapter: nonStreamingAdapter(),
    deployments: [pricedDeployment],
  });

  try {
    const expected = await baseline.inject(completionRequest());
    const actual = await enabled.app.inject(completionRequest());
    expect(actual.statusCode).toBe(expected.statusCode);
    expect(normalizeWire(actual.body)).toBe(normalizeWire(expected.body));
    expect(enabled.pipeline.snapshot().enqueued).toBe(
      USAGE_TELEMETRY_QUEUE_CAPACITY + 66,
    );
    expect(enabled.pipeline.snapshot().dropped).toBe(2);
  } finally {
    await baseline.close();
    release?.();
  }

  const failingSink: UsageTelemetrySink = {
    async write() {
      throw new Error("SECRET-SINK-FAILURE");
    },
    async close() {},
  };
  const failing = harness({
    adapter: nonStreamingAdapter(),
    sink: failingSink,
  });
  const failingBaseline = createApp({
    tenantRegistry: loadTenantRegistry(TEST_TENANT_KEYS),
    adapter: nonStreamingAdapter(),
    deployments: [pricedDeployment],
  });
  try {
    const expected = await failingBaseline.inject(completionRequest());
    const actual = await failing.app.inject(completionRequest());
    expect(actual.statusCode).toBe(expected.statusCode);
    expect(normalizeWire(actual.body)).toBe(normalizeWire(expected.body));
    await closeHarness(failing);
    expect(failing.pipeline.snapshot().failed).toBe(1);
    expect(failing.diagnostics.join("\n")).not.toContain("SECRET");
  } finally {
    await failingBaseline.close();
    if (failing.app.server.listening) await failing.app.close();
  }
});

test("events attribute only the trusted tenant, key, team, and selected deployment", async () => {
  const target = harness({
    adapter: nonStreamingAdapter(),
    registry: teamRegistry(),
  });

  try {
    const response = await target.app.inject({
      ...completionRequest(),
      url: "/v1/chat/completions?tenantId=attacker-tenant&teamId=attacker-team",
      headers: {
        ...completionRequest().headers,
        "x-tenant-id": "attacker-tenant",
        "x-team-id": "attacker-team",
        "x-key-id": "attacker-key",
      },
      payload: {
        ...completionRequest().payload,
        tenantId: "attacker-tenant",
        teamId: "attacker-team",
      },
    });
    // Unknown body fields are rejected by the boundary; the trusted event is
    // only produced for the accepted request.
    expect(response.statusCode).toBe(400);
    expect(target.pipeline.snapshot().enqueued).toBe(0);

    const accepted = await target.app.inject({
      ...completionRequest(),
      url: "/v1/chat/completions?tenantId=attacker-tenant&teamId=attacker-team",
      headers: {
        ...completionRequest().headers,
        "x-tenant-id": "attacker-tenant",
        "x-team-id": "attacker-team",
        "x-key-id": "attacker-key",
      },
    });
    expect(accepted.statusCode).toBe(200);
    await closeHarness(target);

    const [event] = parseEvents(target.batches);
    expect(event).toMatchObject({
      tenantId: TEST_TENANT_ID,
      keyId: TEST_KEY_ID,
      teamId: "team-a",
      deploymentId: "priced-deployment",
    });
    expect(JSON.stringify(event)).not.toContain("attacker");
  } finally {
    if (target.app.server.listening) await target.app.close();
  }
});

test("budget settlement is unchanged when the telemetry sink fails", async () => {
  const failingSink: UsageTelemetrySink = {
    async write() {
      throw new Error("sink failure");
    },
    async close() {},
  };
  const enabled = harness({
    adapter: nonStreamingAdapter(),
    registry: budgetRegistry(),
    sink: failingSink,
  });
  const baseline = createApp({
    tenantRegistry: loadTenantRegistry(budgetRegistry()),
    adapter: nonStreamingAdapter(),
    deployments: [pricedDeployment],
  });

  try {
    const enabledResponse = await enabled.app.inject(completionRequest());
    const baselineResponse = await baseline.inject(completionRequest());
    expect(enabledResponse.statusCode).toBe(200);
    expect(baselineResponse.statusCode).toBe(200);

    await closeHarness(enabled);
    expect(enabled.pipeline.snapshot().failed).toBe(1);
    expect(enabled.app.budgetLedger.inspect(TEST_TENANT_ID)).toEqual(
      baseline.budgetLedger.inspect(TEST_TENANT_ID),
    );
    const entry = enabled.app.budgetLedger.inspect(TEST_TENANT_ID);
    expect(entry?.consumedMicros).toBeGreaterThan(0n);
    expect(entry?.reservedMicros).toBe(0n);
  } finally {
    await baseline.close();
    if (enabled.app.server.listening) await enabled.app.close();
  }
});

test("written events and diagnostics expose no prompts, credentials, or identifiers beyond accounting", async () => {
  const prompt = "PROMPT-SECRET-SENTINEL";
  const adapter: ProviderAdapter = {
    async generate() {
      return createGenerationResponse({
        content: "COMPLETION-SECRET-SENTINEL",
        finishReason: "stop",
        usage,
      });
    },
  };
  const diagnostics: string[] = [];
  const batches: string[][] = [];
  const pipeline = createUsageTelemetryPipeline({
    sink: {
      async write(batch) {
        batches.push([...batch]);
      },
      async close() {},
    },
    diagnostic: (message) => diagnostics.push(message),
  });
  const app = createApp({
    tenantRegistry: loadTenantRegistry(TEST_TENANT_KEYS),
    adapter,
    deployments: [pricedDeployment],
    usageTelemetry: pipeline,
  });

  try {
    const response = await app.inject({
      ...completionRequest(),
      headers: {
        ...completionRequest().headers,
        "x-api-key": "HEADER-SECRET-SENTINEL",
      },
      payload: {
        model: "mock-chat",
        messages: [{ role: "user", content: prompt }],
      },
    });
    expect(response.statusCode).toBe(200);
    await app.close();

    const written = batches.flat().join("\n");
    expect(written).not.toContain(prompt);
    expect(written).not.toContain("COMPLETION-SECRET-SENTINEL");
    expect(written).not.toContain("HEADER-SECRET-SENTINEL");
    expect(written).not.toContain("Authorization");
    expect(written).not.toContain("authorization");
    expect(written).not.toContain("messages");

    const snapshot = pipeline.snapshot();
    expect(
      Object.values(snapshot).every((value) => typeof value === "number"),
    ).toBe(true);
    const exposed = JSON.stringify({ diagnostics, snapshot });
    expect(exposed).not.toContain(TEST_TENANT_ID);
    expect(exposed).not.toContain(TEST_KEY_ID);
    expect(exposed).not.toContain(prompt);
    expect(exposed).not.toContain("HEADER-SECRET-SENTINEL");
    expect(diagnostics).toEqual([
      "Usage telemetry closed: enqueued=1 delivered=1 dropped=0 failed=0",
    ]);
  } finally {
    if (app.server.listening) await app.close();
  }
});

test("enabled telemetry arms at most one flush timer across concurrent requests", async () => {
  const schedule = spyOn(globalThis, "setTimeout");
  const target = harness({ adapter: nonStreamingAdapter() });

  try {
    for (let index = 0; index < 3; index++) {
      const response = await target.app.inject(completionRequest());
      expect(response.statusCode).toBe(200);
    }

    const telemetryTimers = schedule.mock.calls.filter(
      (call) => call[1] === USAGE_TELEMETRY_FLUSH_INTERVAL_MS,
    );
    expect(telemetryTimers).toHaveLength(1);
    expect(target.pipeline.snapshot().queued).toBe(3);
    expect(target.pipeline.snapshot().enqueued).toBe(3);

    await closeHarness(target);

    const afterClose = schedule.mock.calls.filter(
      (call) => call[1] === USAGE_TELEMETRY_FLUSH_INTERVAL_MS,
    );
    expect(afterClose).toHaveLength(1);
  } finally {
    schedule.mockRestore();
    if (target.app.server.listening) await target.app.close();
  }
});

test("disabled telemetry arms no flush timer and holds no pipeline", async () => {
  const schedule = spyOn(globalThis, "setTimeout");
  const app = createApp({
    tenantRegistry: loadTenantRegistry(TEST_TENANT_KEYS),
    adapter: nonStreamingAdapter(),
    deployments: [pricedDeployment],
  });

  try {
    for (let index = 0; index < 3; index++) {
      const response = await app.inject(completionRequest());
      expect(response.statusCode).toBe(200);
    }

    expect(app.usageTelemetry).toBeNull();
    expect(
      schedule.mock.calls.filter(
        (call) => call[1] === USAGE_TELEMETRY_FLUSH_INTERVAL_MS,
      ),
    ).toHaveLength(0);
  } finally {
    schedule.mockRestore();
    await app.close();
  }
});
