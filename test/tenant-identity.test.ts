import { describe, expect, test } from "bun:test";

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
  loadTenantRegistry,
  parseVirtualKey,
  PERMISSION_CATALOG,
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  TENANT_KEYS_VARIABLE,
  TenantRegistryConfigError,
  type Permission,
  type TenantRegistry,
  type TenantRole,
  verifyVirtualKeySecret,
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

  test("accepts disabled roles and multiple role assignments", () => {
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
              permissions: ["chat.completions.create"],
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
    expect(registry.tenants[0]?.keys[0]?.roles).toEqual([
      "disabled-role",
      "active-role",
    ]);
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
  test("exposes the closed permission catalog containing only chat.completions.create", () => {
    expect(PERMISSION_CATALOG).toEqual(["chat.completions.create"]);
    expect(Object.isFrozen(PERMISSION_CATALOG)).toBe(true);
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
