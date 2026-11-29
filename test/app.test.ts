import { expect, test } from "bun:test";

import { createApp } from "../src/app.js";
import {
  loadTenantRegistry,
  TenantRegistryConfigError,
} from "../src/domain/tenant-identity.js";
import { createTokenAccountingRecord } from "../src/domain/token-accounting.js";
import {
  createUsageTelemetryPipeline,
  type UsageTelemetrySink,
} from "../src/domain/usage-telemetry.js";
import { createTestApp, TEST_TENANT_KEYS } from "./tenant-fixtures.js";

function tenantKeysWithBudget(budget: unknown): string {
  const document = JSON.parse(TEST_TENANT_KEYS) as {
    tenants: Array<Record<string, unknown>>;
  };
  document.tenants[0].budget = budget;
  return JSON.stringify(document);
}

test("GET /health returns the exact liveness response", async () => {
  const app = createTestApp();

  try {
    const response = await app.inject({
      method: "GET",
      url: "/health",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(
      /^application\/json(?:;|$)/,
    );
    expect(response.json()).toEqual({ status: "ok" });
  } finally {
    await app.close();
  }
});

test("GET /health reports liveness without dependency readiness", async () => {
  const app = createTestApp();

  try {
    const response = await app.inject({
      method: "GET",
      url: "/health",
    });
    const body: unknown = response.json();

    expect(body).toEqual({ status: "ok" });
    expect(Object.keys(body as Record<string, unknown>)).toEqual(["status"]);
  } finally {
    await app.close();
  }
});

test("a budget currency matching the catalog currency starts normally", async () => {
  const app = createApp({
    tenantRegistry: loadTenantRegistry(
      tenantKeysWithBudget({ currency: "USD", limitMicros: 5_000_000 }),
    ),
  });

  try {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
  } finally {
    await app.close();
  }
});

test("a budget currency differing from the catalog currency fails app creation with a value-free diagnostic", () => {
  const tenantRegistry = loadTenantRegistry(
    tenantKeysWithBudget({ currency: "EUR", limitMicros: 5_000_000 }),
  );

  try {
    createApp({ tenantRegistry });
    throw new Error("Expected startup to fail on the currency mismatch");
  } catch (error) {
    expect(error).toBeInstanceOf(TenantRegistryConfigError);
    const message = (error as TenantRegistryConfigError).message;
    expect(message).toBe(
      "Invalid runtime configuration: TENANT_KEYS (registry.tenants[0].budget.currency)",
    );
    expect(message).not.toContain("EUR");
    expect(message).not.toContain("USD");
    expect(message).not.toContain("5000000");
    expect(message).not.toContain("test-tenant");
  }
});

test("the reported currency mismatch source follows the registry source option", () => {
  const tenantRegistry = loadTenantRegistry(
    tenantKeysWithBudget({ currency: "EUR", limitMicros: 1 }),
  );

  expect(() =>
    createApp({
      tenantRegistry,
      tenantRegistrySource: "TENANT_KEYS_FILE",
    }),
  ).toThrow(
    "Invalid runtime configuration: TENANT_KEYS_FILE (registry.tenants[0].budget.currency)",
  );
});

test("a disabled app decorates a null pipeline and a frozen zero snapshot", async () => {
  const app = createTestApp();

  try {
    expect(app.usageTelemetry).toBeNull();
    const snapshot = app.usageTelemetrySnapshot();
    expect(snapshot).toEqual({
      enqueued: 0,
      delivered: 0,
      dropped: 0,
      failed: 0,
      queued: 0,
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
  } finally {
    await app.close();
  }
});

test("an enabled app exposes the pipeline and drains it from onClose", async () => {
  const batches: string[][] = [];
  const calls: string[] = [];
  const sink: UsageTelemetrySink = {
    async write(batch) {
      calls.push("write");
      batches.push([...batch]);
    },
    async close() {
      calls.push("close");
    },
  };
  const diagnostics: string[] = [];
  const pipeline = createUsageTelemetryPipeline({
    sink,
    diagnostic: (message) => diagnostics.push(message),
  });
  const app = createTestApp({ usageTelemetry: pipeline });

  expect(app.usageTelemetry).toBe(pipeline);
  app.usageTelemetry?.enqueue(
    createTokenAccountingRecord({
      tenantId: "test-tenant",
      keyId: "test-key",
      deploymentId: "mock-chat-deployment",
      stream: false,
    }),
  );
  expect(app.usageTelemetrySnapshot()).toEqual({
    enqueued: 1,
    delivered: 0,
    dropped: 0,
    failed: 0,
    queued: 1,
  });

  await app.close();

  expect(calls).toEqual(["write", "close"]);
  expect(batches).toHaveLength(1);
  expect(batches[0]).toHaveLength(1);
  expect(app.usageTelemetrySnapshot()).toEqual({
    enqueued: 1,
    delivered: 1,
    dropped: 0,
    failed: 0,
    queued: 0,
  });
  expect(diagnostics).toEqual([
    "Usage telemetry closed: enqueued=1 delivered=1 dropped=0 failed=0",
  ]);

  app.usageTelemetry?.enqueue(
    createTokenAccountingRecord({
      tenantId: "test-tenant",
      keyId: "test-key",
      deploymentId: "mock-chat-deployment",
      stream: false,
    }),
  );
  expect(app.usageTelemetrySnapshot()).toEqual({
    enqueued: 2,
    delivered: 1,
    dropped: 1,
    failed: 0,
    queued: 0,
  });
  expect(calls).toEqual(["write", "close"]);
});
