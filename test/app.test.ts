import { expect, test } from "bun:test";

import { createApp } from "../src/app.js";
import {
  loadTenantRegistry,
  TenantRegistryConfigError,
} from "../src/domain/tenant-identity.js";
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
