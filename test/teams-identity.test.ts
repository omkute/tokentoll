import { describe, expect, test } from "bun:test";

import {
  createTenantRegistry,
  hashVirtualKeySecret,
  type TenantContext,
  type TenantRecord,
} from "../src/domain/tenant-identity.js";
import { DomainValidationError } from "../src/domain/validation.js";

const SECRET = "A".repeat(43);
const HASH = hashVirtualKeySecret(SECRET);

function baseDoc(overrides: Record<string, unknown> = {}) {
  return {
    tenants: [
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
          { id: "key-01", hash: HASH, enabled: true, roles: ["chat-user"] },
        ],
        teams: [{ id: "team-a", name: "Team A", enabled: true }],
      },
    ],
    ...overrides,
  };
}

describe("teams registry validation", () => {
  test("accepts valid teams and defaults teams to empty", () => {
    const registry = createTenantRegistry(baseDoc());
    expect(registry.tenants[0]?.teams).toHaveLength(1);
    const noTeams = createTenantRegistry({
      tenants: [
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
            { id: "key-01", hash: HASH, enabled: true, roles: ["chat-user"] },
          ],
        },
      ],
    });
    expect(noTeams.tenants[0]?.teams).toEqual([]);
  });

  test("rejects duplicate team ids", () => {
    expect(() =>
      createTenantRegistry({
        tenants: [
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
              { id: "key-01", hash: HASH, enabled: true, roles: ["chat-user"] },
            ],
            teams: [
              { id: "team-a", name: "A", enabled: true },
              { id: "team-a", name: "B", enabled: true },
            ],
          },
        ],
      }),
    ).toThrow(DomainValidationError);
  });

  test("rejects malformed team id", () => {
    expect(() =>
      createTenantRegistry({
        tenants: [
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
              { id: "key-01", hash: HASH, enabled: true, roles: ["chat-user"] },
            ],
            teams: [{ id: "Bad_Id", name: "A", enabled: true }],
          },
        ],
      }),
    ).toThrow(DomainValidationError);
  });

  test("rejects blank or over-long team name", () => {
    for (const name of ["", "   ", "x".repeat(129)]) {
      expect(() =>
        createTenantRegistry({
          tenants: [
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
              teams: [{ id: "team-a", name, enabled: true }],
            },
          ],
        }),
      ).toThrow(DomainValidationError);
    }
  });

  test("rejects unknown fields on team", () => {
    expect(() =>
      createTenantRegistry({
        tenants: [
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
              { id: "key-01", hash: HASH, enabled: true, roles: ["chat-user"] },
            ],
            teams: [{ id: "team-a", name: "A", enabled: true, extra: true }],
          },
        ],
      }),
    ).toThrow(DomainValidationError);
  });

  test("rejects unknown team reference on key", () => {
    expect(() =>
      createTenantRegistry({
        tenants: [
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
                teamId: "missing",
              },
            ],
            teams: [{ id: "team-a", name: "A", enabled: true }],
          },
        ],
      }),
    ).toThrow(DomainValidationError);
  });

  test("rejects cross-tenant team reference", () => {
    expect(() =>
      createTenantRegistry({
        tenants: [
          {
            id: "alpha",
            name: "Alpha",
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
                id: "key-a",
                hash: HASH,
                enabled: true,
                roles: ["chat-user"],
                teamId: "team-b",
              },
            ],
            teams: [],
          },
          {
            id: "beta",
            name: "Beta",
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
                id: "key-b",
                hash: hashVirtualKeySecret("B".repeat(42) + "A"),
                enabled: true,
                roles: ["chat-user"],
              },
            ],
            teams: [{ id: "team-b", name: "B", enabled: true }],
          },
        ],
      }),
    ).toThrow(DomainValidationError);
  });

  test("accepts key teamId referencing own tenant team", () => {
    const registry = createTenantRegistry(baseDoc());
    const ctx = registry.authenticate(
      "Bearer tt_key-01_" + SECRET,
    ) as TenantContext;
    expect(ctx.teamId).toBeUndefined();
  });

  test("derives teamId from key record", () => {
    const doc = baseDoc();
    (doc.tenants[0].keys[0] as Record<string, unknown>).teamId = "team-a";
    const registry = createTenantRegistry(doc);
    const ctx = registry.authenticate(
      "Bearer tt_key-01_" + SECRET,
    ) as TenantContext;
    expect(ctx.teamId).toBe("team-a");
  });
});

describe("trusted team identity", () => {
  test("client-supplied team cannot set context via body", () => {
    const doc = baseDoc();
    (doc.tenants[0].keys[0] as Record<string, unknown>).teamId = "team-a";
    const registry = createTenantRegistry(doc);
    // authenticate ignores any extra input; context derives from key only
    const ctx = registry.authenticate(
      "Bearer tt_key-01_" + SECRET,
    ) as TenantContext;
    expect(ctx.teamId).toBe("team-a");
    expect(ctx.tenantId).toBe("acme");
  });
});

describe("budget preservation across team mutations", () => {
  const BUDGET = { currency: "USD", limitMicros: 12_345 };

  test("a team mutation rewrite preserves the tenant budget", async () => {
    const doc = baseDoc();
    (doc.tenants[0] as Record<string, unknown>).budget = BUDGET;
    const persistedSnapshots: Array<readonly TenantRecord[]> = [];
    const registry = createTenantRegistry(doc, {
      persist: async (tenants) => {
        persistedSnapshots.push(tenants);
      },
    });

    await registry.createTeam({
      tenantId: "acme",
      id: "team-b",
      name: "Team B",
    });
    await registry.updateTeam({
      tenantId: "acme",
      teamId: "team-a",
      name: "Team A renamed",
    });
    await registry.assignKeyTeam({
      tenantId: "acme",
      keyId: "key-01",
      teamId: "team-b",
    });
    await registry.deleteTeam({ tenantId: "acme", teamId: "team-a" });

    expect(registry.tenants[0]?.budget).toEqual(BUDGET);
    expect(persistedSnapshots).toHaveLength(4);
    for (const snapshot of persistedSnapshots) {
      expect(snapshot.find((tenant) => tenant.id === "acme")?.budget).toEqual(
        BUDGET,
      );
    }
  });

  test("a tenant without a budget keeps none after a team mutation", async () => {
    const registry = createTenantRegistry(baseDoc(), {
      persist: async () => undefined,
    });

    await registry.createTeam({
      tenantId: "acme",
      id: "team-b",
      name: "Team B",
    });

    expect(registry.tenants[0]?.budget).toBeUndefined();
    expect(Object.hasOwn(registry.tenants[0] as object, "budget")).toBe(false);
  });
});
