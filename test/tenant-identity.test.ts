import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  buildGeneratedKeyRecord,
  formatKeyGenerateOutput,
  parseKeyGenerateRoles,
} from "../src/cli/generate-key.js";
import {
  createTenantRegistry,
  evaluatePermission,
  generateVirtualKey,
  hashVirtualKeySecret,
  initializeTenantRegistry,
  KeyLifecycleError,
  loadTenantRegistry,
  parseVirtualKey,
  PERMISSION_CATALOG,
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  PERMISSION_KEYS_MANAGE,
  TENANT_KEYS_FILE_VARIABLE,
  TENANT_KEYS_VARIABLE,
  TenantRegistryConfigError,
  type Permission,
  type TenantRecord,
  type TenantRegistry,
  type TenantRole,
  verifyVirtualKeySecret,
  writeTenantRegistryFile,
} from "../src/domain/tenant-identity.js";
import { DomainValidationError } from "../src/domain/validation.js";

const SECRET = "A".repeat(43);
const OTHER_SECRET = "B".repeat(42) + "A";
const HASH = hashVirtualKeySecret(SECRET);
const OTHER_HASH = hashVirtualKeySecret(OTHER_SECRET);
const DEFAULT_ROLE = Object.freeze({
  id: "chat-user",
  enabled: true,
  permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
});

function tenantDocument(overrides: Record<string, unknown> = {}) {
  return {
    tenants: [
      {
        id: "acme",
        name: "Acme",
        enabled: true,
        roles: [DEFAULT_ROLE],
        keys: [
          {
            id: "key-01",
            hash: HASH,
            enabled: true,
            roles: ["chat-user"],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function expectInvalid(
  input: unknown,
  expectedPaths?: readonly string[],
): void {
  try {
    createTenantRegistry(input);
    throw new Error("Expected registry to be rejected");
  } catch (error) {
    expect(error).toBeInstanceOf(DomainValidationError);
    if (expectedPaths !== undefined) {
      expect((error as DomainValidationError).invalidPaths).toEqual(
        expectedPaths,
      );
    }
  }
}

function registryWith(
  tenantOverrides: Record<string, unknown> = {},
  keyOverrides: Record<string, unknown> = {},
): TenantRegistry {
  const document = tenantDocument();
  const tenant = document.tenants[0] as Record<string, unknown>;
  const keys = tenant.keys as Array<Record<string, unknown>>;
  return createTenantRegistry({
    tenants: [
      {
        ...tenant,
        ...tenantOverrides,
        keys: [{ ...keys[0], ...keyOverrides }],
      },
    ],
  });
}

describe("createTenantRegistry", () => {
  test("accepts a valid registry and freezes its records", () => {
    const registry = createTenantRegistry(tenantDocument());

    expect(registry.tenants).toEqual([
      {
        id: "acme",
        name: "Acme",
        enabled: true,
        roles: [
          {
            id: "chat-user",
            enabled: true,
            permissions: ["chat.completions.create"],
          },
        ],
        keys: [
          {
            id: "key-01",
            hash: HASH,
            enabled: true,
            roles: ["chat-user"],
          },
        ],
        teams: [],
      },
    ]);
    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry.tenants)).toBe(true);
    expect(Object.isFrozen(registry.tenants[0])).toBe(true);
    expect(Object.isFrozen(registry.tenants[0]?.roles)).toBe(true);
    expect(Object.isFrozen(registry.tenants[0]?.roles[0])).toBe(true);
    expect(Object.isFrozen(registry.tenants[0]?.roles[0]?.permissions)).toBe(
      true,
    );
    expect(Object.isFrozen(registry.tenants[0]?.keys)).toBe(true);
    expect(Object.isFrozen(registry.tenants[0]?.keys[0])).toBe(true);
    expect(Object.isFrozen(registry.tenants[0]?.keys[0]?.roles)).toBe(true);
  });

  test("keeps only configured hashes, never a plaintext key", () => {
    const registry = createTenantRegistry(tenantDocument());
    const serialized = JSON.stringify(registry.tenants);

    expect(serialized).toContain(HASH);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain(`tt_key-01_${SECRET}`);
  });

  test("accepts disabled roles, keys.manage permission, and multiple role assignments", () => {
    const registry = createTenantRegistry({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [
            {
              id: "disabled-role",
              enabled: false,
              permissions: ["chat.completions.create"],
            },
            {
              id: "active-role",
              enabled: true,
              permissions: ["chat.completions.create", "keys.manage"],
            },
          ],
          keys: [
            {
              id: "key-01",
              hash: HASH,
              enabled: true,
              roles: ["disabled-role", "active-role"],
            },
          ],
        },
      ],
    });

    expect(registry.tenants[0]?.roles).toHaveLength(2);
    expect(registry.tenants[0]?.roles[1]?.permissions).toEqual([
      "chat.completions.create",
      "keys.manage",
    ]);
    expect(registry.tenants[0]?.keys[0]?.roles).toEqual([
      "disabled-role",
      "active-role",
    ]);
  });

  test("enforces a maximum of 256 keys per tenant", () => {
    const makeKeys = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `key-${String(index).padStart(3, "0")}`,
        hash: hashVirtualKeySecret(
          `secret-${String(index).padStart(3, "0")}-${"A".repeat(32)}`,
        ),
        enabled: true,
        roles: ["chat-user"],
      }));

    const atBound = createTenantRegistry({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: makeKeys(256),
        },
      ],
    });
    expect(atBound.tenants[0]?.keys).toHaveLength(256);

    expectInvalid(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles: [DEFAULT_ROLE],
            keys: makeKeys(257),
          },
        ],
      },
      ["registry.tenants[0].keys"],
    );
  });

  test("enforces a maximum of 16 roles assigned per key", () => {
    const roles = Array.from({ length: 17 }, (_, index) => ({
      id: `role-${String(index).padStart(2, "0")}`,
      enabled: true,
      permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
    }));

    const atBound = createTenantRegistry({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles,
          keys: [
            {
              id: "key-01",
              hash: HASH,
              enabled: true,
              roles: roles.slice(0, 16).map((role) => role.id),
            },
          ],
        },
      ],
    });
    expect(atBound.tenants[0]?.keys[0]?.roles).toHaveLength(16);

    expectInvalid(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles,
            keys: [
              {
                id: "key-01",
                hash: HASH,
                enabled: true,
                roles: roles.map((role) => role.id),
              },
            ],
          },
        ],
      },
      ["registry.tenants[0].keys[0].roles"],
    );
  });

  test.each([
    ["non-object registry", null],
    ["array registry", []],
    ["empty tenants", { tenants: [] }],
    ["non-array tenants", { tenants: {} }],
    ["unknown top-level field", { tenants: [{}], extra: true }],
  ])("rejects %s", (_name, input) => {
    expectInvalid(input);
  });

  test.each([
    ["blank tenant id", { id: " " }],
    ["blank tenant name", { name: "\t" }],
    ["missing tenant enabled", { enabled: undefined }],
    ["non-boolean tenant enabled", { enabled: "true" }],
    ["unknown tenant field", { extra: true }],
  ])("rejects %s", (_name, overrides) => {
    expectInvalid({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "key-01",
              hash: HASH,
              enabled: true,
              roles: ["chat-user"],
            },
          ],
          ...overrides,
        },
      ],
    });
  });

  test.each([
    ["missing keys", { keys: undefined }, ["registry.tenants[0].keys"]],
    ["empty keys", { keys: [] }, ["registry.tenants[0].keys"]],
    ["non-array keys", { keys: {} }, ["registry.tenants[0].keys"]],
    ["missing roles", { roles: undefined }, ["registry.tenants[0].roles"]],
    ["empty roles", { roles: [] }, ["registry.tenants[0].roles"]],
    ["non-array roles", { roles: {} }, ["registry.tenants[0].roles"]],
  ])("rejects %s", (_name, overrides, expectedPaths) => {
    expectInvalid(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles: [DEFAULT_ROLE],
            keys: [
              {
                id: "key-01",
                hash: HASH,
                enabled: true,
                roles: ["chat-user"],
              },
            ],
            ...overrides,
          },
        ],
      },
      expectedPaths,
    );
  });

  test.each([
    ["non-object role", null, ["registry.tenants[0].roles[0]"]],
    [
      "blank role id",
      { ...DEFAULT_ROLE, id: " " },
      ["registry.tenants[0].roles[0].id"],
    ],
    [
      "uppercase role id",
      { ...DEFAULT_ROLE, id: "Chat-User" },
      ["registry.tenants[0].roles[0].id"],
    ],
    [
      "underscore role id",
      { ...DEFAULT_ROLE, id: "chat_user" },
      ["registry.tenants[0].roles[0].id"],
    ],
    [
      "overlong role id",
      { ...DEFAULT_ROLE, id: "r".repeat(33) },
      ["registry.tenants[0].roles[0].id"],
    ],
    [
      "missing role enabled",
      { ...DEFAULT_ROLE, enabled: undefined },
      ["registry.tenants[0].roles[0].enabled"],
    ],
    [
      "non-boolean role enabled",
      { ...DEFAULT_ROLE, enabled: "true" },
      ["registry.tenants[0].roles[0].enabled"],
    ],
    [
      "missing role permissions",
      { ...DEFAULT_ROLE, permissions: undefined },
      ["registry.tenants[0].roles[0].permissions"],
    ],
    [
      "empty role permissions",
      { ...DEFAULT_ROLE, permissions: [] },
      ["registry.tenants[0].roles[0].permissions"],
    ],
    [
      "non-array role permissions",
      { ...DEFAULT_ROLE, permissions: {} },
      ["registry.tenants[0].roles[0].permissions"],
    ],
    [
      "unknown permission",
      { ...DEFAULT_ROLE, permissions: ["keys.create"] },
      ["registry.tenants[0].roles[0].permissions[0]"],
    ],
    [
      "wildcard permission",
      { ...DEFAULT_ROLE, permissions: ["*"] },
      ["registry.tenants[0].roles[0].permissions[0]"],
    ],
    [
      "non-string permission",
      { ...DEFAULT_ROLE, permissions: [123] },
      ["registry.tenants[0].roles[0].permissions[0]"],
    ],
    [
      "duplicate permission",
      {
        ...DEFAULT_ROLE,
        permissions: [
          PERMISSION_CHAT_COMPLETIONS_CREATE,
          PERMISSION_CHAT_COMPLETIONS_CREATE,
        ],
      },
      ["registry.tenants[0].roles[0].permissions[1]"],
    ],
    [
      "unknown role field",
      { ...DEFAULT_ROLE, extra: true },
      ["registry.tenants[0].roles[0].extra"],
    ],
  ])("rejects %s", (_name, roleOverride, expectedPaths) => {
    expectInvalid(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles: [roleOverride],
            keys: [
              {
                id: "key-01",
                hash: HASH,
                enabled: true,
                roles: ["chat-user"],
              },
            ],
          },
        ],
      },
      expectedPaths,
    );
  });

  test("rejects duplicate role identifiers within a tenant", () => {
    expectInvalid(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles: [DEFAULT_ROLE, DEFAULT_ROLE],
            keys: [
              {
                id: "key-01",
                hash: HASH,
                enabled: true,
                roles: ["chat-user"],
              },
            ],
          },
        ],
      },
      ["registry.tenants[0].roles[1].id"],
    );
  });

  test.each([
    ["blank key id", { id: " " }, ["registry.tenants[0].keys[0].id"]],
    ["uppercase key id", { id: "Key-01" }, ["registry.tenants[0].keys[0].id"]],
    ["underscore key id", { id: "key_01" }, ["registry.tenants[0].keys[0].id"]],
    [
      "overlong key id",
      { id: "a".repeat(33) },
      ["registry.tenants[0].keys[0].id"],
    ],
    [
      "missing key enabled",
      { enabled: undefined },
      ["registry.tenants[0].keys[0].enabled"],
    ],
    [
      "non-boolean key enabled",
      { enabled: 1 },
      ["registry.tenants[0].keys[0].enabled"],
    ],
    [
      "unknown key field",
      { extra: true },
      ["registry.tenants[0].keys[0].extra"],
    ],
    [
      "uppercase hash",
      { hash: HASH.toUpperCase() },
      ["registry.tenants[0].keys[0].hash"],
    ],
    [
      "short hash",
      { hash: HASH.slice(1) },
      ["registry.tenants[0].keys[0].hash"],
    ],
    [
      "non-hex hash",
      { hash: "g".repeat(64) },
      ["registry.tenants[0].keys[0].hash"],
    ],
    [
      "missing key roles",
      { roles: undefined },
      ["registry.tenants[0].keys[0].roles"],
    ],
    ["empty key roles", { roles: [] }, ["registry.tenants[0].keys[0].roles"]],
    [
      "non-array key roles",
      { roles: "chat-user" },
      ["registry.tenants[0].keys[0].roles"],
    ],
    [
      "unknown role assignment",
      { roles: ["missing-role"] },
      ["registry.tenants[0].keys[0].roles[0]"],
    ],
    [
      "non-string role assignment",
      { roles: [123] },
      ["registry.tenants[0].keys[0].roles[0]"],
    ],
    [
      "duplicate role assignment",
      { roles: ["chat-user", "chat-user"] },
      ["registry.tenants[0].keys[0].roles[1]"],
    ],
  ])("rejects %s", (_name, overrides, expectedPaths) => {
    expectInvalid(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles: [DEFAULT_ROLE],
            keys: [
              {
                id: "key-01",
                hash: HASH,
                enabled: true,
                roles: ["chat-user"],
                ...overrides,
              },
            ],
          },
        ],
      },
      expectedPaths,
    );
  });

  test("rejects a cross-tenant role reference", () => {
    expectInvalid(
      {
        tenants: [
          {
            id: "alpha",
            name: "Alpha",
            enabled: true,
            roles: [
              {
                id: "alpha-role",
                enabled: true,
                permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
              },
            ],
            keys: [
              {
                id: "key-alpha",
                hash: HASH,
                enabled: true,
                roles: ["beta-role"],
              },
            ],
          },
          {
            id: "beta",
            name: "Beta",
            enabled: true,
            roles: [
              {
                id: "beta-role",
                enabled: true,
                permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
              },
            ],
            keys: [
              {
                id: "key-beta",
                hash: OTHER_HASH,
                enabled: true,
                roles: ["beta-role"],
              },
            ],
          },
        ],
      },
      ["registry.tenants[0].keys[0].roles[0]"],
    );
  });

  test("rejects duplicate tenant identifiers", () => {
    expectInvalid({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "key-01",
              hash: HASH,
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
        {
          id: "acme",
          name: "Other",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "key-02",
              hash: OTHER_HASH,
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
      ],
    });
  });

  test("rejects a duplicate key identifier across tenants", () => {
    expectInvalid({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "shared",
              hash: HASH,
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
        {
          id: "other",
          name: "Other",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "shared",
              hash: OTHER_HASH,
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
      ],
    });
  });

  test("rejects a duplicate key digest", () => {
    expectInvalid({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            { id: "key-01", hash: HASH, enabled: true, roles: ["chat-user"] },
            { id: "key-02", hash: HASH, enabled: true, roles: ["chat-user"] },
          ],
        },
      ],
    });
  });

  test("rejects duplicate key identifiers within one tenant", () => {
    expectInvalid({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            { id: "key-01", hash: HASH, enabled: true, roles: ["chat-user"] },
            {
              id: "key-01",
              hash: OTHER_HASH,
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
      ],
    });
  });
});

describe("tenant budget registry validation", () => {
  function documentWithBudget(budgetValue: unknown): unknown {
    const document = tenantDocument() as {
      tenants: Array<Record<string, unknown>>;
    };
    const tenant = document.tenants[0];
    tenant.budget = budgetValue;
    return document;
  }

  test("accepts a valid budget, freezes it, and leaves it absent when omitted", () => {
    const budgeted = createTenantRegistry(
      documentWithBudget({ currency: "USD", limitMicros: 5_000_000 }),
    );

    expect(budgeted.tenants[0]?.budget).toEqual({
      currency: "USD",
      limitMicros: 5_000_000,
    });
    expect(Object.isFrozen(budgeted.tenants[0]?.budget)).toBe(true);

    const plain = createTenantRegistry(tenantDocument());
    expect(plain.tenants[0]?.budget).toBeUndefined();
    expect(Object.hasOwn(plain.tenants[0] as object, "budget")).toBe(false);
  });

  test.each([
    ["a non-object budget", "5000000", ["registry.tenants[0].budget"]],
    ["a null budget", null, ["registry.tenants[0].budget"]],
    [
      "an array budget",
      [{ currency: "USD", limitMicros: 1 }],
      ["registry.tenants[0].budget"],
    ],
    [
      "an unsupported currency",
      { currency: "usd", limitMicros: 1 },
      ["registry.tenants[0].budget.currency"],
    ],
    [
      "a non-string currency",
      { currency: 42, limitMicros: 1 },
      ["registry.tenants[0].budget.currency"],
    ],
    [
      "a missing currency",
      { limitMicros: 1 },
      ["registry.tenants[0].budget.currency"],
    ],
    [
      "a negative limit",
      { currency: "USD", limitMicros: -1 },
      ["registry.tenants[0].budget.limitMicros"],
    ],
    [
      "a fractional limit",
      { currency: "USD", limitMicros: 1.5 },
      ["registry.tenants[0].budget.limitMicros"],
    ],
    [
      "an unsafe limit",
      { currency: "USD", limitMicros: 9_007_199_254_740_992 },
      ["registry.tenants[0].budget.limitMicros"],
    ],
    [
      "a missing limit",
      { currency: "USD" },
      ["registry.tenants[0].budget.limitMicros"],
    ],
    [
      "a non-numeric limit",
      { currency: "USD", limitMicros: "100" },
      ["registry.tenants[0].budget.limitMicros"],
    ],
    [
      "an unknown budget field",
      { currency: "USD", limitMicros: 1, reset: "daily" },
      ["registry.tenants[0].budget.reset"],
    ],
  ])("rejects %s with its value-free field path", (_name, budget, paths) => {
    expectInvalid(documentWithBudget(budget), paths);
  });

  test("budget diagnostics omit the amount and the tenant identifier", () => {
    try {
      loadTenantRegistry(
        JSON.stringify(
          documentWithBudget({ currency: "USD", limitMicros: -1 }),
        ),
      );
      throw new Error("Expected the registry to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(TenantRegistryConfigError);
      const message = (error as TenantRegistryConfigError).message;
      expect(message).toBe(
        "Invalid runtime configuration: TENANT_KEYS (registry.tenants[0].budget.limitMicros)",
      );
      expect(message).not.toContain("acme");
      expect(message).not.toContain("-1");
    }
  });

  test("a budget with a zero limit is accepted", () => {
    const registry = createTenantRegistry(
      documentWithBudget({ currency: "EUR", limitMicros: 0 }),
    );

    expect(registry.tenants[0]?.budget).toEqual({
      currency: "EUR",
      limitMicros: 0,
    });
  });

  test("the documented budget registry example loads", () => {
    const readme = readFileSync(
      new URL("../README.md", import.meta.url),
      "utf8",
    );
    const section = readme.slice(readme.indexOf("#### Tenant budgets"));
    const start = section.indexOf("```json");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = section.indexOf("```", start + "```json".length);
    expect(end).toBeGreaterThan(start);

    const registry = loadTenantRegistry(section.slice(start + 7, end));

    expect(registry.tenants[0]?.budget).toEqual({
      currency: "USD",
      limitMicros: 5_000_000,
    });
    expect(registry.tenants[0]?.id).toBe("local");
    expect(registry.tenants[0]?.keys).toHaveLength(1);
    expect(
      registry.authorize(
        { tenantId: "local", keyId: "key-0123456789abcdef" },
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: true, reason: "allowed" });
  });

  test("preserves the budget across key lifecycle rewrites", async () => {
    const document = tenantDocument() as {
      tenants: Array<Record<string, unknown>>;
    };
    const tenant = document.tenants[0];
    tenant.budget = { currency: "USD", limitMicros: 7_000 };
    const persistedSnapshots: Array<readonly TenantRecord[]> = [];
    const registry = createTenantRegistry(document, {
      persist: async (tenants) => {
        persistedSnapshots.push(tenants);
      },
    });

    const created = await registry.createKey({
      tenantId: "acme",
      roles: ["chat-user"],
    });
    await registry.rotateKey({ tenantId: "acme", keyId: created.id });
    await registry.revokeKey({ tenantId: "acme", keyId: created.id });

    expect(registry.tenants[0]?.budget).toEqual({
      currency: "USD",
      limitMicros: 7_000,
    });
    expect(persistedSnapshots).toHaveLength(3);
    for (const snapshot of persistedSnapshots) {
      expect(snapshot.find((tenant) => tenant.id === "acme")?.budget).toEqual({
        currency: "USD",
        limitMicros: 7_000,
      });
    }

    // A rewrite round-trips through the persisted JSON unchanged.
    const reloaded = createTenantRegistry(
      JSON.parse(
        JSON.stringify({ tenants: persistedSnapshots.at(-1) }),
      ) as unknown,
    );
    expect(reloaded.tenants[0]?.budget).toEqual({
      currency: "USD",
      limitMicros: 7_000,
    });
  });
});

describe("authenticate", () => {
  test("accepts a valid bearer key and returns a frozen context", () => {
    const context = registryWith().authenticate(`Bearer tt_key-01_${SECRET}`);

    expect(context).toEqual({ tenantId: "acme", keyId: "key-01" });
    expect(Object.isFrozen(context)).toBe(true);
  });

  test("accepts a case-insensitive bearer scheme", () => {
    expect(registryWith().authenticate(`bearer tt_key-01_${SECRET}`)).toEqual({
      tenantId: "acme",
      keyId: "key-01",
    });
  });

  test("maps each key to its own tenant", () => {
    const betaSecret = "C".repeat(42) + "A";
    const registry = createTenantRegistry({
      tenants: [
        {
          id: "alpha",
          name: "Alpha",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "key-alpha",
              hash: hashVirtualKeySecret(SECRET),
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
        {
          id: "beta",
          name: "Beta",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "key-beta",
              hash: hashVirtualKeySecret(betaSecret),
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
      ],
    });

    expect(registry.authenticate(`Bearer tt_key-alpha_${SECRET}`)).toEqual({
      tenantId: "alpha",
      keyId: "key-alpha",
    });
    expect(registry.authenticate(`Bearer tt_key-beta_${betaSecret}`)).toEqual({
      tenantId: "beta",
      keyId: "key-beta",
    });
  });

  test.each([
    ["missing header", undefined],
    ["empty header", ""],
    ["wrong scheme", `Basic tt_key-01_${SECRET}`],
    ["missing credential", "Bearer"],
    ["extra bearer text", `Bearer tt_key-01_${SECRET} extra`],
    ["missing prefix", `key-01_${SECRET}`],
    ["missing separator", `tt_key-01${SECRET}`],
    ["empty key id", `tt__${SECRET}`],
    ["invalid key id", `tt_Key-01_${SECRET}`],
    ["short secret", "tt_key-01_short"],
    ["unknown key id", `tt_key-99_${SECRET}`],
    ["wrong secret", `tt_key-01_${OTHER_SECRET}`],
  ])("rejects %s", (_name, authorization) => {
    expect(registryWith().authenticate(authorization)).toBeUndefined();
  });

  test("rejects a disabled key", () => {
    const registry = registryWith({}, { enabled: false });

    expect(registry.authenticate(`Bearer tt_key-01_${SECRET}`)).toBeUndefined();
  });

  test("rejects a key whose tenant is disabled", () => {
    const registry = registryWith({ enabled: false });

    expect(registry.authenticate(`Bearer tt_key-01_${SECRET}`)).toBeUndefined();
  });

  test("a disabled tenant cannot authenticate through another enabled key", () => {
    const registry = registryWith({ enabled: false });

    expect(registry.authenticate(`Bearer tt_key-01_${SECRET}`)).toBeUndefined();
  });

  test("a disabled role still authenticates and defers denial to authorization", () => {
    const registry = registryWith({
      roles: [
        {
          id: "chat-user",
          enabled: false,
          permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
        },
      ],
    });

    expect(registry.authenticate(`Bearer tt_key-01_${SECRET}`)).toEqual({
      tenantId: "acme",
      keyId: "key-01",
    });
  });
});

describe("authorize and permission evaluation", () => {
  test("exposes the closed permission catalog containing chat.completions.create and keys.manage", () => {
    expect(PERMISSION_CATALOG).toEqual([
      "chat.completions.create",
      "keys.manage",
      "teams.manage",
    ]);
    expect(Object.isFrozen(PERMISSION_CATALOG)).toBe(true);
  });

  test("allows keys.manage when an enabled assigned role grants keys.manage and denies when only chat.completions.create is granted", () => {
    const registry = createTenantRegistry({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [
            DEFAULT_ROLE,
            {
              id: "key-admin",
              enabled: true,
              permissions: [PERMISSION_KEYS_MANAGE],
            },
          ],
          keys: [
            {
              id: "chat-only",
              hash: HASH,
              enabled: true,
              roles: ["chat-user"],
            },
            {
              id: "admin-only",
              hash: OTHER_HASH,
              enabled: true,
              roles: ["key-admin"],
            },
          ],
        },
      ],
    });

    expect(
      registry.authorize(
        { tenantId: "acme", keyId: "admin-only" },
        PERMISSION_KEYS_MANAGE,
      ),
    ).toEqual({ allowed: true, reason: "allowed" });
    expect(
      registry.authorize(
        { tenantId: "acme", keyId: "admin-only" },
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: false, reason: "permission_not_granted" });
    expect(
      registry.authorize(
        { tenantId: "acme", keyId: "chat-only" },
        PERMISSION_KEYS_MANAGE,
      ),
    ).toEqual({ allowed: false, reason: "permission_not_granted" });
  });

  test("allows when an enabled assigned role grants chat.completions.create", () => {
    const registry = registryWith();
    const decision = registry.authorize(
      { tenantId: "acme", keyId: "key-01" },
      PERMISSION_CHAT_COMPLETIONS_CREATE,
    );

    expect(decision).toEqual({ allowed: true, reason: "allowed" });
    expect(Object.isFrozen(decision)).toBe(true);
  });

  test("denies with role_disabled when the only role granting permission is disabled", () => {
    const registry = registryWith({
      roles: [
        {
          id: "chat-user",
          enabled: false,
          permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
        },
      ],
    });
    const decision = registry.authorize(
      { tenantId: "acme", keyId: "key-01" },
      PERMISSION_CHAT_COMPLETIONS_CREATE,
    );

    expect(decision).toEqual({ allowed: false, reason: "role_disabled" });
    expect(Object.isFrozen(decision)).toBe(true);
  });

  test("allows when a key has mixed disabled and enabled roles and an enabled role grants permission", () => {
    const registry = createTenantRegistry({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [
            {
              id: "disabled-chat",
              enabled: false,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
            {
              id: "active-chat",
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: "key-01",
              hash: HASH,
              enabled: true,
              roles: ["disabled-chat", "active-chat"],
            },
          ],
        },
      ],
    });

    expect(
      registry.authorize(
        { tenantId: "acme", keyId: "key-01" },
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: true, reason: "allowed" });
  });

  test("evaluates permissions across multiple roles and enforces denial-reason precedence", () => {
    const roles = new Map<string, TenantRole>([
      [
        "enabled-without-target",
        {
          id: "enabled-without-target",
          enabled: true,
          permissions: [] as unknown as readonly Permission[],
        },
      ],
      [
        "disabled-with-target",
        {
          id: "disabled-with-target",
          enabled: false,
          permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
        },
      ],
      [
        "enabled-with-target",
        {
          id: "enabled-with-target",
          enabled: true,
          permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
        },
      ],
    ]);

    expect(
      evaluatePermission(
        roles,
        ["enabled-without-target"],
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: false, reason: "permission_not_granted" });

    expect(
      evaluatePermission(
        roles,
        ["enabled-without-target", "disabled-with-target"],
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: false, reason: "role_disabled" });

    expect(
      evaluatePermission(
        roles,
        ["disabled-with-target", "missing-role"],
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: false, reason: "role_disabled" });

    expect(
      evaluatePermission(
        roles,
        ["enabled-without-target", "missing-role"],
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: false, reason: "role_not_found" });

    expect(
      evaluatePermission(
        roles,
        [
          "enabled-without-target",
          "disabled-with-target",
          "missing-role",
          "enabled-with-target",
        ],
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: true, reason: "allowed" });
  });

  test("returns tenant_mismatch for unknown or cross-tenant contexts", () => {
    const registry = createTenantRegistry({
      tenants: [
        {
          id: "alpha",
          name: "Alpha",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "key-alpha",
              hash: HASH,
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
        {
          id: "beta",
          name: "Beta",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "key-beta",
              hash: OTHER_HASH,
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
      ],
    });

    expect(
      registry.authorize(
        { tenantId: "beta", keyId: "key-alpha" },
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: false, reason: "tenant_mismatch" });
    expect(
      registry.authorize(
        { tenantId: "alpha", keyId: "unknown-key" },
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: false, reason: "tenant_mismatch" });
    expect(
      registry.authorize(
        { tenantId: "unknown-tenant", keyId: "key-alpha" },
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: false, reason: "tenant_mismatch" });
  });
});

describe("loadTenantRegistry", () => {
  test("parses a valid JSON registry", () => {
    const registry = loadTenantRegistry(JSON.stringify(tenantDocument()));

    expect(registry.tenants).toHaveLength(1);
    expect(registry.authenticate(`Bearer tt_key-01_${SECRET}`)).toEqual({
      tenantId: "acme",
      keyId: "key-01",
    });
  });

  test.each([
    ["absent", undefined, []],
    ["empty", "", []],
    ["whitespace", " \n\t", []],
    ["malformed JSON", "{", ["json"]],
    [
      "invalid structure",
      JSON.stringify({ tenants: [] }),
      ["registry.tenants"],
    ],
  ])("rejects %s with a fixed diagnostic", (_name, raw, expectedPaths) => {
    try {
      loadTenantRegistry(raw);
      throw new Error("Expected registry to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(TenantRegistryConfigError);
      const configError = error as TenantRegistryConfigError;
      expect(configError.message).toContain(TENANT_KEYS_VARIABLE);
      expect(configError.invalidPaths).toEqual(expectedPaths);
      expect(configError.message).not.toContain("acme");
      expect(configError.message).not.toContain(HASH);
      expect(configError.message).not.toContain(SECRET);
    }
  });

  test("reports a value-free field path for an invalid registry record", () => {
    const raw = JSON.stringify({
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [DEFAULT_ROLE],
          keys: [
            {
              id: "key-01",
              hash: "too-short",
              enabled: true,
              roles: ["chat-user"],
            },
          ],
        },
      ],
    });

    try {
      loadTenantRegistry(raw);
      throw new Error("Expected registry to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(TenantRegistryConfigError);
      const configError = error as TenantRegistryConfigError;
      expect(configError.invalidPaths).toEqual([
        "registry.tenants[0].keys[0].hash",
      ]);
      expect(configError.message).toContain("registry.tenants[0].keys[0].hash");
      expect(configError.message).not.toContain("acme");
      expect(configError.message).not.toContain("too-short");
      expect(configError.message).not.toContain(HASH);
    }
  });

  test("reports value-free diagnostics for invalid role and assignment records", () => {
    const roleSentinel = "SECRET-ROLE-SENTINEL";
    const permissionSentinel = "SECRET-PERMISSION-SENTINEL";
    for (const [raw, expectedPaths] of [
      [
        JSON.stringify({
          tenants: [
            {
              id: "acme",
              name: "Acme",
              enabled: true,
              roles: [
                {
                  id: roleSentinel,
                  enabled: true,
                  permissions: [permissionSentinel],
                },
              ],
              keys: [
                {
                  id: "key-01",
                  hash: HASH,
                  enabled: true,
                  roles: [roleSentinel],
                },
              ],
            },
          ],
        }),
        ["registry.tenants[0].roles[0].id"],
      ],
      [
        JSON.stringify({
          tenants: [
            {
              id: "acme",
              name: "Acme",
              enabled: true,
              roles: [
                {
                  id: "chat-user",
                  enabled: true,
                  permissions: [permissionSentinel],
                },
              ],
              keys: [
                {
                  id: "key-01",
                  hash: HASH,
                  enabled: true,
                  roles: ["chat-user"],
                },
              ],
            },
          ],
        }),
        ["registry.tenants[0].roles[0].permissions[0]"],
      ],
      [
        JSON.stringify({
          tenants: [
            {
              id: "acme",
              name: "Acme",
              enabled: true,
              roles: [DEFAULT_ROLE],
              keys: [
                {
                  id: "key-01",
                  hash: HASH,
                  enabled: true,
                  roles: [roleSentinel],
                },
              ],
            },
          ],
        }),
        ["registry.tenants[0].keys[0].roles[0]"],
      ],
    ] as const) {
      try {
        loadTenantRegistry(raw);
        throw new Error("Expected registry to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(TenantRegistryConfigError);
        const configError = error as TenantRegistryConfigError;
        expect(configError.invalidPaths).toEqual(expectedPaths);
        expect(configError.message).not.toContain(roleSentinel);
        expect(configError.message).not.toContain(permissionSentinel);
        expect(configError.message).not.toContain("acme");
        expect(configError.message).not.toContain(HASH);
      }
    }
  });
});

describe("virtual key helpers", () => {
  test("parses a well-formed virtual key", () => {
    expect(parseVirtualKey(`tt_key-01_${SECRET}`)).toEqual({
      keyId: "key-01",
      secret: SECRET,
    });
  });

  test.each([
    `key-01_${SECRET}`,
    `tt__${SECRET}`,
    `tt_key-01_`,
    `tt_key-01_${SECRET}x`,
    `tt_key-01_${"!".repeat(43)}`,
    `tt_key-01_${"A".repeat(42)}B`,
  ])("rejects malformed key %s", (value) => {
    expect(parseVirtualKey(value)).toBeUndefined();
  });

  test("generates a key whose digest verifies the secret", () => {
    const generated = generateVirtualKey((size) => Buffer.alloc(size, 7));

    expect(generated.key).toMatch(/^tt_[a-z0-9-]{1,32}_[A-Za-z0-9_-]{43}$/);
    expect(generated.keyId).toMatch(/^[a-z0-9-]{1,32}$/);
    const parsed = parseVirtualKey(generated.key);
    expect(parsed?.keyId).toBe(generated.keyId);
    expect(parsed?.secret).toBeDefined();
    expect(verifyVirtualKeySecret(parsed?.secret ?? "", generated.hash)).toBe(
      true,
    );
    expect(verifyVirtualKeySecret(OTHER_SECRET, generated.hash)).toBe(false);
  });

  test("generates distinct secrets from distinct random input", () => {
    const first = generateVirtualKey((size) => Buffer.alloc(size, 1));
    const second = generateVirtualKey((size) => Buffer.alloc(size, 2));

    expect(first.key).not.toBe(second.key);
    expect(first.hash).not.toBe(second.hash);
  });

  test("key:generate parses role arguments and emits a record that passes strict registry validation", () => {
    const roles = parseKeyGenerateRoles(["--role", "chat-user"]);
    expect(roles).toEqual(["chat-user"]);

    const multiRoles = parseKeyGenerateRoles([
      "--role",
      "chat-user",
      "--role=secondary-role",
    ]);
    expect(multiRoles).toEqual(["chat-user", "secondary-role"]);

    const generated = generateVirtualKey((size) => Buffer.alloc(size, 9));
    const record = buildGeneratedKeyRecord(generated, roles);
    expect(record).toEqual({
      id: generated.keyId,
      hash: generated.hash,
      enabled: true,
      roles: ["chat-user"],
    });

    const output = formatKeyGenerateOutput(generated, roles);
    expect(output).toContain(generated.key);
    expect(output).toContain(JSON.stringify(record, null, 2));

    const registry = loadTenantRegistry(
      JSON.stringify({
        tenants: [
          {
            id: "local",
            name: "Local",
            enabled: true,
            roles: [DEFAULT_ROLE],
            keys: [record],
          },
        ],
      }),
    );

    const context = registry.authenticate(`Bearer ${generated.key}`);
    expect(context).toEqual({ tenantId: "local", keyId: generated.keyId });
    expect(
      registry.authorize(
        { tenantId: "local", keyId: generated.keyId },
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({
      allowed: true,
      reason: "allowed",
    });
  });

  test.each([
    ["missing arguments", []],
    ["missing role value", ["--role"]],
    ["invalid role id", ["--role", "Invalid_Role"]],
    ["duplicate role id", ["--role", "chat-user", "--role", "chat-user"]],
    ["unknown flag", ["--other", "chat-user"]],
  ])("key:generate rejects %s", (_name, argv) => {
    expect(() => parseKeyGenerateRoles(argv)).toThrow(/Usage:/);
  });
});

function createDurableRegistryFixture() {
  const persistedSnapshots: Array<readonly TenantRecord[]> = [];
  const registry = createTenantRegistry(
    {
      tenants: [
        {
          id: "acme",
          name: "Acme",
          enabled: true,
          roles: [
            DEFAULT_ROLE,
            {
              id: "key-admin",
              enabled: true,
              permissions: [PERMISSION_KEYS_MANAGE],
            },
          ],
          keys: [
            {
              id: "key-admin-01",
              hash: HASH,
              enabled: true,
              roles: ["key-admin"],
            },
          ],
        },
        {
          id: "beta",
          name: "Beta",
          enabled: true,
          roles: [
            {
              id: "beta-only",
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: "key-beta-01",
              hash: OTHER_HASH,
              enabled: true,
              roles: ["beta-only"],
            },
          ],
        },
      ],
    },
    {
      persist: async (tenants) => {
        persistedSnapshots.push(tenants);
      },
    },
  );
  return { registry, persistedSnapshots };
}

describe("TenantRegistry lifecycle mutations", () => {
  test("rejects create, rotate, and revoke in in-memory mode with key_lifecycle_unavailable and performs no mutation", async () => {
    const registry = createTenantRegistry(tenantDocument());
    expect(registry.durable).toBe(false);
    const before = registry.tenants;

    for (const action of [
      () => registry.createKey({ tenantId: "acme", roles: ["chat-user"] }),
      () => registry.rotateKey({ tenantId: "acme", keyId: "key-01" }),
      () => registry.revokeKey({ tenantId: "acme", keyId: "key-01" }),
    ]) {
      try {
        await action();
        throw new Error("Expected key_lifecycle_unavailable");
      } catch (error) {
        expect(error).toBeInstanceOf(KeyLifecycleError);
        expect((error as KeyLifecycleError).code).toBe(
          "key_lifecycle_unavailable",
        );
      }
    }

    expect(registry.tenants).toBe(before);
    expect(registry.authenticate(`Bearer tt_key-01_${SECRET}`)).toEqual({
      tenantId: "acme",
      keyId: "key-01",
    });
  });

  test("creates a key with tenant-admin role assignment (including roles unheld by the admin), returns plaintext once, and stores only the digest", async () => {
    const { registry, persistedSnapshots } = createDurableRegistryFixture();
    expect(registry.durable).toBe(true);

    const created = await registry.createKey({
      tenantId: "acme",
      roles: ["chat-user"],
    });

    expect(created.id).toMatch(/^key-[0-9a-f]{16}$/);
    expect(created.enabled).toBe(true);
    expect(created.roles).toEqual(["chat-user"]);
    expect(created.key).toMatch(
      new RegExp(`^tt_${created.id}_[A-Za-z0-9_-]{43}$`),
    );

    const parsed = parseVirtualKey(created.key);
    expect(parsed).toBeDefined();
    const expectedHash = hashVirtualKeySecret(parsed?.secret ?? "");

    const storedKey = registry.tenants[0]?.keys.find(
      (key) => key.id === created.id,
    );
    expect(storedKey).toEqual({
      id: created.id,
      hash: expectedHash,
      enabled: true,
      roles: ["chat-user"],
    });
    expect(JSON.stringify(registry.tenants)).not.toContain(
      parsed?.secret ?? "",
    );
    expect(JSON.stringify(persistedSnapshots)).not.toContain(
      parsed?.secret ?? "",
    );
    expect(persistedSnapshots).toHaveLength(1);

    // Created key authenticates immediately and holds chat.completions.create
    const context = registry.authenticate(`Bearer ${created.key}`);
    expect(context).toEqual({ tenantId: "acme", keyId: created.id });
    expect(
      registry.authorize(
        { tenantId: "acme", keyId: created.id },
        PERMISSION_CHAT_COMPLETIONS_CREATE,
      ),
    ).toEqual({ allowed: true, reason: "allowed" });
    expect(
      registry.authorize(
        { tenantId: "acme", keyId: created.id },
        PERMISSION_KEYS_MANAGE,
      ),
    ).toEqual({ allowed: false, reason: "permission_not_granted" });
  });

  test("creates a key with an explicit custom identifier and rejects duplicate key identifiers across tenants and tombstones", async () => {
    const { registry } = createDurableRegistryFixture();

    const created = await registry.createKey({
      tenantId: "acme",
      id: "key-custom-01",
      roles: ["chat-user"],
    });
    expect(created.id).toBe("key-custom-01");
    expect(registry.authenticate(`Bearer ${created.key}`)).toEqual({
      tenantId: "acme",
      keyId: "key-custom-01",
    });

    // Duplicate in same tenant
    await expect(
      registry.createKey({
        tenantId: "acme",
        id: "key-custom-01",
        roles: ["chat-user"],
      }),
    ).rejects.toMatchObject({
      name: "KeyLifecycleError",
      code: "key_conflict",
    });

    // Duplicate across tenant (beta owns key-beta-01)
    await expect(
      registry.createKey({
        tenantId: "acme",
        id: "key-beta-01",
        roles: ["chat-user"],
      }),
    ).rejects.toMatchObject({
      name: "KeyLifecycleError",
      code: "key_conflict",
    });

    // Revoke key-custom-01 and verify its tombstone id still conflicts
    await registry.revokeKey({ tenantId: "acme", keyId: "key-custom-01" });
    await expect(
      registry.createKey({
        tenantId: "acme",
        id: "key-custom-01",
        roles: ["chat-user"],
      }),
    ).rejects.toMatchObject({
      name: "KeyLifecycleError",
      code: "key_conflict",
    });
  });

  test("rejects invalid role assignments, cross-tenant roles, invalid custom ids, and exceeding 256 keys per tenant", async () => {
    const { registry } = createDurableRegistryFixture();

    for (const invalidInput of [
      { tenantId: "acme", roles: [] },
      { tenantId: "acme", roles: ["unknown-role"] },
      { tenantId: "acme", roles: ["beta-only"] },
      { tenantId: "acme", roles: ["chat-user", "chat-user"] },
      {
        tenantId: "acme",
        roles: Array.from({ length: 17 }, (_, i) => `role-${i}`),
      },
      { tenantId: "acme", id: "Invalid_Key_Id", roles: ["chat-user"] },
      { tenantId: "unknown", roles: ["chat-user"] },
    ]) {
      await expect(registry.createKey(invalidInput)).rejects.toMatchObject({
        name: "KeyLifecycleError",
        code: "invalid_request",
      });
    }

    // Build a registry already at 256 keys for tenant acme
    const keysAtLimit = Array.from({ length: 256 }, (_, index) => ({
      id: `key-${String(index).padStart(3, "0")}`,
      hash: hashVirtualKeySecret(
        `limit-secret-${String(index).padStart(3, "0")}-${"A".repeat(25)}`,
      ),
      enabled: index % 2 === 0, // includes revoked tombstones
      roles: ["chat-user"],
    }));
    const fullRegistry = createTenantRegistry(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles: [DEFAULT_ROLE],
            keys: keysAtLimit,
          },
        ],
      },
      { persist: async () => undefined },
    );

    await expect(
      fullRegistry.createKey({ tenantId: "acme", roles: ["chat-user"] }),
    ).rejects.toMatchObject({
      name: "KeyLifecycleError",
      code: "key_limit_exceeded",
    });
  });

  test("rotates an enabled key, invalidates the old secret immediately, supports self-rotation, and rejects rotating a revoked or cross-tenant key", async () => {
    const { registry } = createDurableRegistryFixture();

    const created = await registry.createKey({
      tenantId: "acme",
      id: "key-workload-01",
      roles: ["chat-user"],
    });
    const oldKey = created.key;

    const rotated = await registry.rotateKey({
      tenantId: "acme",
      keyId: "key-workload-01",
    });
    expect(rotated.id).toBe("key-workload-01");
    expect(rotated.enabled).toBe(true);
    expect(rotated.roles).toEqual(["chat-user"]);
    expect(rotated.key).not.toBe(oldKey);

    // Old secret is immediately rejected; new secret authenticates immediately
    expect(registry.authenticate(`Bearer ${oldKey}`)).toBeUndefined();
    expect(registry.authenticate(`Bearer ${rotated.key}`)).toEqual({
      tenantId: "acme",
      keyId: "key-workload-01",
    });

    // Self-rotation of key-admin-01 invalidates its initial SECRET
    const adminRotated = await registry.rotateKey({
      tenantId: "acme",
      keyId: "key-admin-01",
    });
    expect(
      registry.authenticate(`Bearer tt_key-admin-01_${SECRET}`),
    ).toBeUndefined();
    expect(registry.authenticate(`Bearer ${adminRotated.key}`)).toEqual({
      tenantId: "acme",
      keyId: "key-admin-01",
    });

    // Cross-tenant and unknown keys both fail with key_not_found
    await expect(
      registry.rotateKey({ tenantId: "acme", keyId: "key-beta-01" }),
    ).rejects.toMatchObject({
      name: "KeyLifecycleError",
      code: "key_not_found",
    });
    await expect(
      registry.rotateKey({ tenantId: "acme", keyId: "key-missing" }),
    ).rejects.toMatchObject({
      name: "KeyLifecycleError",
      code: "key_not_found",
    });

    // Rotating a revoked key fails with key_revoked
    await registry.revokeKey({ tenantId: "acme", keyId: "key-workload-01" });
    await expect(
      registry.rotateKey({ tenantId: "acme", keyId: "key-workload-01" }),
    ).rejects.toMatchObject({
      name: "KeyLifecycleError",
      code: "key_revoked",
    });
  });

  test("revokes an active key immediately, is idempotent on already-revoked keys, supports self-revocation, and retains the tombstone", async () => {
    const { registry, persistedSnapshots } = createDurableRegistryFixture();

    const created = await registry.createKey({
      tenantId: "acme",
      id: "key-to-revoke",
      roles: ["chat-user"],
    });
    const writesAfterCreate = persistedSnapshots.length;

    const revoked = await registry.revokeKey({
      tenantId: "acme",
      keyId: "key-to-revoke",
    });
    expect(revoked).toEqual({
      id: "key-to-revoke",
      enabled: false,
      roles: ["chat-user"],
    });
    expect("key" in revoked).toBe(false);
    expect("hash" in revoked).toBe(false);
    expect(persistedSnapshots).toHaveLength(writesAfterCreate + 1);
    expect(registry.authenticate(`Bearer ${created.key}`)).toBeUndefined();

    // Tombstone remains in tenant keys array
    expect(
      registry.tenants[0]?.keys.find((key) => key.id === "key-to-revoke")
        ?.enabled,
    ).toBe(false);

    // Idempotent second revoke performs no extra persistence write
    const revokedAgain = await registry.revokeKey({
      tenantId: "acme",
      keyId: "key-to-revoke",
    });
    expect(revokedAgain).toEqual({
      id: "key-to-revoke",
      enabled: false,
      roles: ["chat-user"],
    });
    expect(persistedSnapshots).toHaveLength(writesAfterCreate + 1);

    // Self-revocation of key-admin-01
    const selfRevoked = await registry.revokeKey({
      tenantId: "acme",
      keyId: "key-admin-01",
    });
    expect(selfRevoked).toEqual({
      id: "key-admin-01",
      enabled: false,
      roles: ["key-admin"],
    });
    expect(
      registry.authenticate(`Bearer tt_key-admin-01_${SECRET}`),
    ).toBeUndefined();
  });

  test("serializes concurrent mutations without lost updates and drains or rejects on close", async () => {
    const order: string[] = [];
    let releaseFirstWrite: (() => void) | undefined;
    const firstWriteBlocked = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let writeCount = 0;

    const registry = createTenantRegistry(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles: [DEFAULT_ROLE],
            keys: [
              {
                id: "key-01",
                hash: HASH,
                enabled: true,
                roles: ["chat-user"],
              },
            ],
          },
        ],
      },
      {
        persist: async (tenants) => {
          writeCount++;
          const currentWrite = writeCount;
          order.push(`start-${currentWrite}:${tenants[0]?.keys.length}`);
          if (currentWrite === 1) {
            await firstWriteBlocked;
          }
          order.push(`end-${currentWrite}:${tenants[0]?.keys.length}`);
        },
      },
    );

    const firstCreate = registry.createKey({
      tenantId: "acme",
      id: "key-concurrent-1",
      roles: ["chat-user"],
    });
    const secondCreate = registry.createKey({
      tenantId: "acme",
      id: "key-concurrent-2",
      roles: ["chat-user"],
    });

    // Wait a microtask so the first write enters persist()
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(["start-1:2"]);

    releaseFirstWrite?.();
    const [firstResult, secondResult] = await Promise.all([
      firstCreate,
      secondCreate,
    ]);

    expect(firstResult.id).toBe("key-concurrent-1");
    expect(secondResult.id).toBe("key-concurrent-2");
    expect(order).toEqual(["start-1:2", "end-1:2", "start-2:3", "end-2:3"]);
    expect(registry.tenants[0]?.keys.map((key) => key.id)).toEqual([
      "key-01",
      "key-concurrent-1",
      "key-concurrent-2",
    ]);

    await registry.close();
    await expect(
      registry.createKey({ tenantId: "acme", roles: ["chat-user"] }),
    ).rejects.toMatchObject({
      name: "KeyLifecycleError",
      code: "gateway_busy",
    });
  });
});

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentoll-keys-test-"));
  try {
    return await run(dir);
  } finally {
    await fs.chmod(dir, 0o700).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

describe("TENANT_KEYS_FILE atomic persistence and bootstrap", () => {
  test("bootstraps TENANT_KEYS_FILE from TENANT_KEYS with mode 0600 and no plaintext secrets on disk, and persists create/rotate/revoke mutations atomically", async () => {
    await withTempDir(async (dir) => {
      const filePath = path.join(dir, "tenant-keys.json");
      const rawBootstrap = JSON.stringify(
        tenantDocument({
          tenants: [
            {
              id: "acme",
              name: "Acme",
              enabled: true,
              roles: [
                DEFAULT_ROLE,
                {
                  id: "key-admin",
                  enabled: true,
                  permissions: [PERMISSION_KEYS_MANAGE],
                },
              ],
              keys: [
                {
                  id: "key-01",
                  hash: HASH,
                  enabled: true,
                  roles: ["chat-user", "key-admin"],
                },
              ],
            },
          ],
        }),
      );

      const registry = await initializeTenantRegistry({
        tenantKeys: rawBootstrap,
        tenantKeysFile: filePath,
      });
      expect(registry.durable).toBe(true);

      const bootStat = await fs.stat(filePath);
      expect(bootStat.mode & 0o777).toBe(0o600);
      const bootDiskContent = await fs.readFile(filePath, "utf8");
      expect(bootDiskContent).toContain(HASH);
      expect(bootDiskContent).not.toContain(SECRET);
      expect(bootDiskContent).not.toContain(`tt_key-01_${SECRET}`);

      // Create key and verify mode 0600 + hash-only storage on disk
      const created = await registry.createKey({
        tenantId: "acme",
        id: "key-created",
        roles: ["chat-user"],
      });
      const parsedCreated = parseVirtualKey(created.key);
      expect(parsedCreated).toBeDefined();

      // Rotate key and verify mode 0600 + hash-only storage on disk
      const rotated = await registry.rotateKey({
        tenantId: "acme",
        keyId: "key-created",
      });
      const parsedRotated = parseVirtualKey(rotated.key);
      expect(parsedRotated).toBeDefined();

      // Revoke key and verify tombstone persisted on disk
      await registry.revokeKey({
        tenantId: "acme",
        keyId: "key-created",
      });

      const afterStat = await fs.stat(filePath);
      expect(afterStat.mode & 0o777).toBe(0o600);
      const afterDiskContent = await fs.readFile(filePath, "utf8");
      expect(afterDiskContent).not.toContain(parsedCreated?.secret ?? "");
      expect(afterDiskContent).not.toContain(parsedRotated?.secret ?? "");
      expect(afterDiskContent).not.toContain(created.key);
      expect(afterDiskContent).not.toContain(rotated.key);

      // No leftover temporary files
      const entries = await fs.readdir(dir);
      expect(entries).toEqual(["tenant-keys.json"]);

      // Reload from TENANT_KEYS_FILE without TENANT_KEYS
      const reloaded = await initializeTenantRegistry({
        tenantKeysFile: filePath,
      });
      expect(
        reloaded.tenants[0]?.keys.find((k) => k.id === "key-created")?.enabled,
      ).toBe(false);
      expect(reloaded.authenticate(`Bearer ${rotated.key}`)).toBeUndefined();
      expect(reloaded.authenticate(`Bearer tt_key-01_${SECRET}`)).toEqual({
        tenantId: "acme",
        keyId: "key-01",
      });
    });
  });

  test("existing TENANT_KEYS_FILE takes precedence over differing or absent TENANT_KEYS", async () => {
    await withTempDir(async (dir) => {
      const filePath = path.join(dir, "tenant-keys.json");
      const fileRegistry = createTenantRegistry({
        tenants: [
          {
            id: "from-file",
            name: "From File",
            enabled: true,
            roles: [DEFAULT_ROLE],
            keys: [
              {
                id: "key-file",
                hash: HASH,
                enabled: true,
                roles: ["chat-user"],
              },
            ],
          },
        ],
      });
      await writeTenantRegistryFile(filePath, fileRegistry.tenants);

      const loaded = await initializeTenantRegistry({
        tenantKeysFile: filePath,
        tenantKeys: "{ malformed json that should be ignored",
      });
      expect(loaded.tenants[0]?.id).toBe("from-file");
      expect(loaded.authenticate(`Bearer tt_key-file_${SECRET}`)).toEqual({
        tenantId: "from-file",
        keyId: "key-file",
      });
    });
  });

  test("missing TENANT_KEYS_FILE without valid TENANT_KEYS fails startup and leaves no partial file behind", async () => {
    await withTempDir(async (dir) => {
      const filePath = path.join(dir, "missing-keys.json");

      for (const badTenantKeys of [undefined, "", "{", '{"tenants":[]}']) {
        try {
          await initializeTenantRegistry({
            tenantKeysFile: filePath,
            tenantKeys: badTenantKeys,
          });
          throw new Error("Expected bootstrap to fail");
        } catch (error) {
          expect(error).toBeInstanceOf(TenantRegistryConfigError);
          const configError = error as TenantRegistryConfigError;
          expect(configError.variable).toBe(TENANT_KEYS_VARIABLE);
          expect(configError.message).not.toContain(filePath);
        }
      }

      const entries = await fs.readdir(dir);
      expect(entries).toEqual([]);
    });
  });

  test("corrupted or unreadable TENANT_KEYS_FILE fails with value-free diagnostics", async () => {
    await withTempDir(async (dir) => {
      const filePath = path.join(dir, "corrupted-sentinel.json");
      const secretSentinel = "FILE-SECRET-SENTINEL";

      await fs.writeFile(filePath, `{ "${secretSentinel}": `, "utf8");
      try {
        await initializeTenantRegistry({
          tenantKeysFile: filePath,
          tenantKeys: JSON.stringify(tenantDocument()),
        });
        throw new Error("Expected corrupted file to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(TenantRegistryConfigError);
        const configError = error as TenantRegistryConfigError;
        expect(configError.variable).toBe(TENANT_KEYS_FILE_VARIABLE);
        expect(configError.invalidPaths).toEqual(["json"]);
        expect(configError.message).toBe(
          "Invalid runtime configuration: TENANT_KEYS_FILE (json)",
        );
        expect(configError.message).not.toContain(filePath);
        expect(configError.message).not.toContain(secretSentinel);
      }

      await fs.writeFile(
        filePath,
        JSON.stringify({
          tenants: [
            {
              id: secretSentinel,
              name: "Corrupt",
              enabled: true,
              roles: [DEFAULT_ROLE],
              keys: [],
            },
          ],
        }),
        "utf8",
      );
      try {
        await initializeTenantRegistry({
          tenantKeysFile: filePath,
        });
        throw new Error("Expected invalid registry file to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(TenantRegistryConfigError);
        const configError = error as TenantRegistryConfigError;
        expect(configError.variable).toBe(TENANT_KEYS_FILE_VARIABLE);
        expect(configError.invalidPaths).toEqual(["registry.tenants[0].keys"]);
        expect(configError.message).toBe(
          "Invalid runtime configuration: TENANT_KEYS_FILE (registry.tenants[0].keys)",
        );
        expect(configError.message).not.toContain(filePath);
        expect(configError.message).not.toContain(secretSentinel);
      }

      // Directory passed instead of file
      try {
        await initializeTenantRegistry({
          tenantKeysFile: dir,
        });
        throw new Error("Expected directory path to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(TenantRegistryConfigError);
        const configError = error as TenantRegistryConfigError;
        expect(configError.variable).toBe(TENANT_KEYS_FILE_VARIABLE);
        expect(configError.message).toBe(
          "Invalid runtime configuration: TENANT_KEYS_FILE",
        );
        expect(configError.message).not.toContain(dir);
      }
    });
  });

  test("persistence failure rolls back in-memory state and leaves no temp file behind", async () => {
    await withTempDir(async (dir) => {
      const filePath = path.join(dir, "tenant-keys.json");
      let shouldFailPersist = false;

      const registry = await initializeTenantRegistry({
        tenantKeys: JSON.stringify(tenantDocument()),
        tenantKeysFile: filePath,
        persist: async (tenants) => {
          if (shouldFailPersist) {
            throw new Error(`disk failure at ${filePath}`);
          }
          await writeTenantRegistryFile(filePath, tenants);
        },
      });

      const snapshotBefore = registry.tenants;
      shouldFailPersist = true;

      for (const action of [
        () =>
          registry.createKey({
            tenantId: "acme",
            id: "key-uncommitted",
            roles: ["chat-user"],
          }),
        () => registry.rotateKey({ tenantId: "acme", keyId: "key-01" }),
        () => registry.revokeKey({ tenantId: "acme", keyId: "key-01" }),
      ]) {
        try {
          await action();
          throw new Error("Expected persistence failure");
        } catch (error) {
          expect(error).toBeInstanceOf(KeyLifecycleError);
          const lifecycleError = error as KeyLifecycleError;
          expect(lifecycleError.code).toBe("internal_error");
          expect(lifecycleError.message).not.toContain(filePath);
        }
      }

      expect(registry.tenants).toBe(snapshotBefore);
      expect(registry.tenants[0]?.keys).toHaveLength(1);
      expect(registry.authenticate(`Bearer tt_key-01_${SECRET}`)).toEqual({
        tenantId: "acme",
        keyId: "key-01",
      });
    });
  });

  test("close() waits for an active persistence write to complete and refuses new mutations during shutdown", async () => {
    await withTempDir(async (dir) => {
      const filePath = path.join(dir, "tenant-keys.json");
      let notifyWriteEntered: (() => void) | undefined;
      const writeEntered = new Promise<void>((resolve) => {
        notifyWriteEntered = resolve;
      });
      let releaseWrite: (() => void) | undefined;
      const writeGate = new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });

      const registry = await initializeTenantRegistry({
        tenantKeys: JSON.stringify(tenantDocument()),
        tenantKeysFile: filePath,
        persist: async (tenants) => {
          notifyWriteEntered?.();
          await writeGate;
          await writeTenantRegistryFile(filePath, tenants);
        },
      });

      const inFlightCreate = registry.createKey({
        tenantId: "acme",
        id: "key-inflight",
        roles: ["chat-user"],
      });

      await writeEntered;

      let closeFinished = false;
      const closePromise = registry.close().then(() => {
        closeFinished = true;
      });

      // While close is waiting on the active write, any new mutation is rejected with gateway_busy
      await expect(
        registry.createKey({
          tenantId: "acme",
          id: "key-after-close",
          roles: ["chat-user"],
        }),
      ).rejects.toMatchObject({
        name: "KeyLifecycleError",
        code: "gateway_busy",
      });
      expect(closeFinished).toBe(false);

      releaseWrite?.();
      const created = await inFlightCreate;
      await closePromise;

      expect(closeFinished).toBe(true);
      expect(created.id).toBe("key-inflight");
      expect(registry.authenticate(`Bearer ${created.key}`)).toEqual({
        tenantId: "acme",
        keyId: "key-inflight",
      });

      const entries = await fs.readdir(dir);
      expect(entries).toEqual(["tenant-keys.json"]);
    });
  });
});
