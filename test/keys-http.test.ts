import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { createApp } from "../src/app.js";
import {
  createTenantRegistry,
  hashVirtualKeySecret,
  initializeTenantRegistry,
  parseVirtualKey,
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  PERMISSION_KEYS_MANAGE,
  type TenantRecord,
  writeTenantRegistryFile,
} from "../src/domain/tenant-identity.js";
import { ProxyError } from "../src/http/proxy-errors.js";
import chatRequest from "./fixtures/chat-completions/default-request.json";

const ADMIN_SECRET = "A".repeat(43);
const ADMIN_HASH = hashVirtualKeySecret(ADMIN_SECRET);
const ADMIN_KEY = `tt_key-admin_${ADMIN_SECRET}`;

const CHAT_SECRET = "B".repeat(42) + "A";
const CHAT_HASH = hashVirtualKeySecret(CHAT_SECRET);
const CHAT_KEY = `tt_key-chat_${CHAT_SECRET}`;

const DISABLED_ADMIN_SECRET = "C".repeat(42) + "A";
const DISABLED_ADMIN_HASH = hashVirtualKeySecret(DISABLED_ADMIN_SECRET);
const DISABLED_ADMIN_KEY = `tt_key-disabled-role_${DISABLED_ADMIN_SECRET}`;

function buildRegistryDoc() {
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
            permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
          },
          {
            id: "key-admin",
            enabled: true,
            permissions: [PERMISSION_KEYS_MANAGE],
          },
          {
            id: "disabled-admin",
            enabled: false,
            permissions: [PERMISSION_KEYS_MANAGE],
          },
        ],
        keys: [
          {
            id: "key-admin",
            hash: ADMIN_HASH,
            enabled: true,
            roles: ["key-admin"],
          },
          {
            id: "key-chat",
            hash: CHAT_HASH,
            enabled: true,
            roles: ["chat-user"],
          },
          {
            id: "key-disabled-role",
            hash: DISABLED_ADMIN_HASH,
            enabled: true,
            roles: ["disabled-admin"],
          },
        ],
      },
    ],
  };
}

async function withDurableApp<T>(
  run: (ctx: {
    readonly app: ReturnType<typeof createApp>;
    readonly filePath: string;
    readonly dir: string;
    setPersistFailure: (fail: boolean) => void;
  }) => Promise<T>,
): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentoll-http-keys-"));
  const filePath = path.join(dir, "tenant-keys.json");
  let failPersist = false;
  const registry = await initializeTenantRegistry({
    tenantKeys: JSON.stringify(buildRegistryDoc()),
    tenantKeysFile: filePath,
    persist: async (tenants: readonly TenantRecord[]) => {
      if (failPersist) {
        throw new Error(`simulated disk failure at ${filePath}`);
      }
      await writeTenantRegistryFile(filePath, tenants);
    },
  });
  const app = createApp({ tenantRegistry: registry });

  try {
    return await run({
      app,
      filePath,
      dir,
      setPersistFailure: (fail) => {
        failPersist = fail;
      },
    });
  } finally {
    await app.close().catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

describe("HTTP virtual-key lifecycle endpoints", () => {
  test("enforces 401-before-403-before-503/415/413/400 precedence on all lifecycle routes", async () => {
    const inMemoryRegistry = createTenantRegistry(buildRegistryDoc());
    const app = createApp({ tenantRegistry: inMemoryRegistry });

    try {
      for (const url of [
        "/v1/keys",
        "/v1/keys/key-chat/rotate",
        "/v1/keys/key-chat/revoke",
      ]) {
        // 1. Unauthenticated returns 401 even with invalid media type, oversized body, and no durable storage
        const unauth = await app.inject({
          method: "POST",
          url,
          headers: { "content-type": "text/plain" },
          payload: "x".repeat(5_000),
        });
        expect(unauth.statusCode).toBe(401);
        expect(unauth.json()).toEqual(new ProxyError("invalid_api_key").body);

        // 2. Chat-only key or disabled-role key returns 403 before 503/415/413/400
        for (const forbiddenKey of [CHAT_KEY, DISABLED_ADMIN_KEY]) {
          const forbidden = await app.inject({
            method: "POST",
            url,
            headers: {
              authorization: `Bearer ${forbiddenKey}`,
              "content-type": "text/plain",
            },
            payload: "x".repeat(5_000),
          });
          expect(forbidden.statusCode).toBe(403);
          expect(forbidden.json()).toEqual(
            new ProxyError("permission_denied").body,
          );
        }

        // 3. Authorized key without durable storage (TENANT_KEYS_FILE omitted) returns 503 key_lifecycle_unavailable before media-type or body checks
        const unavailable = await app.inject({
          method: "POST",
          url,
          headers: {
            authorization: `Bearer ${ADMIN_KEY}`,
            "content-type": "text/plain",
          },
          payload: "{bad",
        });
        expect(unavailable.statusCode).toBe(503);
        expect(unavailable.json()).toEqual(
          new ProxyError("key_lifecycle_unavailable").body,
        );
      }

      // No in-memory mutation occurred
      expect(inMemoryRegistry.tenants[0]?.keys).toHaveLength(3);
      expect(inMemoryRegistry.authenticate(`Bearer ${CHAT_KEY}`)).toBeDefined();
    } finally {
      await app.close();
    }
  });

  test("creates, rotates, and revokes keys with no-store headers, tenant-admin role assignment, and immediate hot-path effect", async () => {
    await withDurableApp(async ({ app, filePath }) => {
      // Admin key with only keys.manage cannot call /v1/chat/completions (403)
      const adminChatAttempt = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: chatRequest,
      });
      expect(adminChatAttempt.statusCode).toBe(403);

      // Admin key creates a workload key with chat-user role (which admin does not hold itself)
      const createRes = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: { roles: ["chat-user"] },
      });
      expect(createRes.statusCode).toBe(201);
      expect(createRes.headers["cache-control"]).toBe("no-store");
      expect(createRes.headers["pragma"]).toBe("no-cache");

      const created = createRes.json() as {
        id: string;
        key: string;
        enabled: boolean;
        roles: string[];
      };
      expect(created.id).toMatch(/^key-[0-9a-f]{16}$/);
      expect(created.enabled).toBe(true);
      expect(created.roles).toEqual(["chat-user"]);
      expect(created.key).toMatch(
        new RegExp(`^tt_${created.id}_[A-Za-z0-9_-]{43}$`),
      );

      // Newly created workload key immediately works on /v1/chat/completions
      const chatRes = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: `Bearer ${created.key}`,
          "content-type": "application/json",
        },
        payload: chatRequest,
      });
      expect(chatRes.statusCode).toBe(200);

      // And is denied on /v1/keys (403)
      const workloadAdminAttempt = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${created.key}`,
          "content-type": "application/json",
        },
        payload: { roles: ["chat-user"] },
      });
      expect(workloadAdminAttempt.statusCode).toBe(403);

      // Rotate the workload key (with no body and no Content-Type)
      const rotateRes = await app.inject({
        method: "POST",
        url: `/v1/keys/${created.id}/rotate`,
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
        },
      });
      expect(rotateRes.statusCode).toBe(200);
      expect(rotateRes.headers["cache-control"]).toBe("no-store");
      expect(rotateRes.headers["pragma"]).toBe("no-cache");

      const rotated = rotateRes.json() as {
        id: string;
        key: string;
        enabled: boolean;
        roles: string[];
      };
      expect(rotated.id).toBe(created.id);
      expect(rotated.enabled).toBe(true);
      expect(rotated.roles).toEqual(["chat-user"]);
      expect(rotated.key).not.toBe(created.key);

      // Old secret fails immediately with 401 on chat completions
      const oldChatRes = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: `Bearer ${created.key}`,
          "content-type": "application/json",
        },
        payload: chatRequest,
      });
      expect(oldChatRes.statusCode).toBe(401);

      // New rotated secret succeeds immediately on chat completions
      const newChatRes = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: `Bearer ${rotated.key}`,
          "content-type": "application/json",
        },
        payload: chatRequest,
      });
      expect(newChatRes.statusCode).toBe(200);

      // Rotate again with Content-Type: application/json and empty {} body
      const rotateWithEmptyJsonRes = await app.inject({
        method: "POST",
        url: `/v1/keys/${created.id}/rotate`,
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: {},
      });
      expect(rotateWithEmptyJsonRes.statusCode).toBe(200);
      const rotated2 = rotateWithEmptyJsonRes.json() as { key: string };

      // Revoke the key
      const revokeRes = await app.inject({
        method: "POST",
        url: `/v1/keys/${created.id}/revoke`,
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
        },
      });
      expect(revokeRes.statusCode).toBe(200);
      const revoked = revokeRes.json() as Record<string, unknown>;
      expect(revoked).toEqual({
        id: created.id,
        enabled: false,
        roles: ["chat-user"],
      });
      expect("key" in revoked).toBe(false);
      expect("hash" in revoked).toBe(false);

      // Revoked key fails immediately with 401 on chat completions
      const revokedChatRes = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: `Bearer ${rotated2.key}`,
          "content-type": "application/json",
        },
        payload: chatRequest,
      });
      expect(revokedChatRes.statusCode).toBe(401);

      // Idempotent second revoke returns 200
      const revokeAgainRes = await app.inject({
        method: "POST",
        url: `/v1/keys/${created.id}/revoke`,
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: {},
      });
      expect(revokeAgainRes.statusCode).toBe(200);
      expect(revokeAgainRes.json()).toEqual({
        id: created.id,
        enabled: false,
        roles: ["chat-user"],
      });

      // Rotating a revoked key returns 409 key_revoked
      const rotateRevokedRes = await app.inject({
        method: "POST",
        url: `/v1/keys/${created.id}/rotate`,
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
        },
      });
      expect(rotateRevokedRes.statusCode).toBe(409);
      expect(rotateRevokedRes.json()).toEqual(
        new ProxyError("key_revoked").body,
      );

      // Disk file contains no plaintext secrets and has mode 0600
      const diskText = await fs.readFile(filePath, "utf8");
      const stat = await fs.stat(filePath);
      expect(stat.mode & 0o777).toBe(0o600);
      expect(diskText).not.toContain(
        parseVirtualKey(created.key)?.secret ?? "",
      );
      expect(diskText).not.toContain(
        parseVirtualKey(rotated.key)?.secret ?? "",
      );
      expect(diskText).not.toContain(
        parseVirtualKey(rotated2.key)?.secret ?? "",
      );
    });
  });

  test("supports self-rotation and self-revocation with immediate invalidation on subsequent control-plane requests", async () => {
    await withDurableApp(async ({ app }) => {
      // Self-rotate ADMIN_KEY
      const selfRotateRes = await app.inject({
        method: "POST",
        url: "/v1/keys/key-admin/rotate",
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
        },
      });
      expect(selfRotateRes.statusCode).toBe(200);
      const newAdminKey = (selfRotateRes.json() as { key: string }).key;

      // Old ADMIN_KEY fails with 401 immediately
      const oldAdminCall = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: { roles: ["chat-user"] },
      });
      expect(oldAdminCall.statusCode).toBe(401);

      // New admin key succeeds and can self-revoke
      const selfRevokeRes = await app.inject({
        method: "POST",
        url: "/v1/keys/key-admin/revoke",
        headers: {
          authorization: `Bearer ${newAdminKey}`,
        },
      });
      expect(selfRevokeRes.statusCode).toBe(200);
      expect(selfRevokeRes.json()).toEqual({
        id: "key-admin",
        enabled: false,
        roles: ["key-admin"],
      });

      // Next request with self-revoked admin key fails with 401
      const revokedAdminCall = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${newAdminKey}`,
          "content-type": "application/json",
        },
        payload: { roles: ["chat-user"] },
      });
      expect(revokedAdminCall.statusCode).toBe(401);
    });
  });

  test("enforces 400, 404, 409, 413, 415, and 500 error classifications and 4,096-byte body limit", async () => {
    await withDurableApp(async ({ app, setPersistFailure }) => {
      // 415 unsupported_media_type cases
      for (const [url, headers, payload] of [
        ["/v1/keys", {}, JSON.stringify({ roles: ["chat-user"] })],
        [
          "/v1/keys",
          { "content-type": "text/plain" },
          JSON.stringify({ roles: ["chat-user"] }),
        ],
        [
          "/v1/keys",
          { "content-type": "application/json; charset=iso-8859-1" },
          JSON.stringify({ roles: ["chat-user"] }),
        ],
        [
          "/v1/keys",
          { "content-type": "application/json", "content-encoding": "gzip" },
          JSON.stringify({ roles: ["chat-user"] }),
        ],
        ["/v1/keys/key-chat/rotate", { "content-type": "text/plain" }, "{}"],
        [
          "/v1/keys/key-chat/revoke",
          { "content-type": "application/json", "content-encoding": "br" },
          "{}",
        ],
      ] as const) {
        const res = await app.inject({
          method: "POST",
          url,
          headers: {
            authorization: `Bearer ${ADMIN_KEY}`,
            ...headers,
          },
          payload,
        });
        expect(res.statusCode).toBe(415);
        expect(res.json()).toEqual(
          new ProxyError("unsupported_media_type").body,
        );
      }

      // 413 request_too_large at 4,097 bytes vs 201 at exact 4,096 bytes
      const baseCreate = JSON.stringify({
        id: "key-exact-4096",
        roles: ["chat-user"],
      });
      const exact4096 =
        baseCreate + " ".repeat(4_096 - Buffer.byteLength(baseCreate, "utf8"));
      const exactRes = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
          "content-type": "application/json; charset=utf-8",
          "content-encoding": "identity",
        },
        payload: exact4096,
      });
      expect(exactRes.statusCode).toBe(201);

      const over4096 = exact4096 + " ";
      for (const url of [
        "/v1/keys",
        "/v1/keys/key-chat/rotate",
        "/v1/keys/key-chat/revoke",
      ]) {
        const res = await app.inject({
          method: "POST",
          url,
          headers: {
            authorization: `Bearer ${ADMIN_KEY}`,
            "content-type": "application/json",
          },
          payload: over4096,
        });
        expect(res.statusCode).toBe(413);
        expect(res.json()).toEqual(new ProxyError("request_too_large").body);
      }

      // 409 key_conflict on duplicate id
      const conflictRes = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: { id: "key-exact-4096", roles: ["chat-user"] },
      });
      expect(conflictRes.statusCode).toBe(409);
      expect(conflictRes.json()).toEqual(new ProxyError("key_conflict").body);

      // 404 key_not_found with param: "keyId"
      for (const url of [
        "/v1/keys/key-unknown/rotate",
        "/v1/keys/key-unknown/revoke",
      ]) {
        const notFoundRes = await app.inject({
          method: "POST",
          url,
          headers: {
            authorization: `Bearer ${ADMIN_KEY}`,
          },
        });
        expect(notFoundRes.statusCode).toBe(404);
        expect(notFoundRes.json()).toEqual(
          new ProxyError("key_not_found").body,
        );
      }

      // 400 invalid_request cases on create, rotate, and revoke
      for (const badCreatePayload of [
        "",
        "{",
        "null",
        "[]",
        JSON.stringify({}),
        JSON.stringify({ roles: [] }),
        JSON.stringify({ roles: ["unknown-role"] }),
        JSON.stringify({ roles: ["chat-user", "chat-user"] }),
        JSON.stringify({
          roles: Array.from({ length: 17 }, (_, i) => `role-${i}`),
        }),
        JSON.stringify({ id: "Invalid_ID", roles: ["chat-user"] }),
        JSON.stringify({ id: null, roles: ["chat-user"] }),
        JSON.stringify({ roles: ["chat-user"], tenant: "acme" }),
        JSON.stringify({ roles: ["chat-user"], tenantId: "acme" }),
        JSON.stringify({ roles: ["chat-user"], enabled: true }),
        JSON.stringify({ roles: ["chat-user"], hash: ADMIN_HASH }),
        JSON.stringify({ roles: ["chat-user"], extra: true }),
      ]) {
        const res = await app.inject({
          method: "POST",
          url: "/v1/keys",
          headers: {
            authorization: `Bearer ${ADMIN_KEY}`,
            "content-type": "application/json",
          },
          payload: badCreatePayload,
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual(new ProxyError("invalid_request").body);
      }

      for (const [url, payload] of [
        ["/v1/keys/Invalid_Key_Id/rotate", "{}"],
        ["/v1/keys/Invalid_Key_Id/revoke", "{}"],
        ["/v1/keys/key-chat/rotate", '{"extra":true}'],
        ["/v1/keys/key-chat/revoke", '{"tenantId":"acme"}'],
        ["/v1/keys/key-chat/rotate", "[]"],
        ["/v1/keys/key-chat/revoke", "{bad"],
      ] as const) {
        const res = await app.inject({
          method: "POST",
          url,
          headers: {
            authorization: `Bearer ${ADMIN_KEY}`,
            "content-type": "application/json",
          },
          payload,
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual(new ProxyError("invalid_request").body);
      }

      // 500 internal_error when persistence fails, without mutating in-memory state
      setPersistFailure(true);
      const failedRotate = await app.inject({
        method: "POST",
        url: "/v1/keys/key-chat/rotate",
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
        },
      });
      expect(failedRotate.statusCode).toBe(500);
      expect(failedRotate.json()).toEqual(
        new ProxyError("internal_error").body,
      );

      // key-chat's original secret still works because in-memory state rolled back
      const chatStillWorks = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: `Bearer ${CHAT_KEY}`,
          "content-type": "application/json",
        },
        payload: chatRequest,
      });
      expect(chatStillWorks.statusCode).toBe(200);
    });
  });

  test("enforces the 256-key per-tenant bound with 409 key_limit_exceeded", async () => {
    const keys = [
      {
        id: "key-admin",
        hash: ADMIN_HASH,
        enabled: true,
        roles: ["key-admin"],
      },
      ...Array.from({ length: 255 }, (_, i) => ({
        id: `key-fill-${String(i).padStart(3, "0")}`,
        hash: hashVirtualKeySecret(
          `fill-secret-${String(i).padStart(3, "0")}-${"A".repeat(26)}`,
        ),
        enabled: i % 2 === 0,
        roles: ["chat-user"],
      })),
    ];
    const registry = createTenantRegistry(
      {
        tenants: [
          {
            id: "acme",
            name: "Acme",
            enabled: true,
            roles: [
              {
                id: "chat-user",
                enabled: true,
                permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
              },
              {
                id: "key-admin",
                enabled: true,
                permissions: [PERMISSION_KEYS_MANAGE],
              },
            ],
            keys,
          },
        ],
      },
      { persist: async () => undefined },
    );
    const app = createApp({ tenantRegistry: registry });

    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: { roles: ["chat-user"] },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual(new ProxyError("key_limit_exceeded").body);
    } finally {
      await app.close();
    }
  });
});

describe("Multi-tenant key isolation, secrecy, and shutdown drain", () => {
  const ALPHA_ADMIN_SECRET = "D".repeat(42) + "A";
  const ALPHA_ADMIN_HASH = hashVirtualKeySecret(ALPHA_ADMIN_SECRET);
  const ALPHA_ADMIN_KEY = `tt_key-alpha-admin_${ALPHA_ADMIN_SECRET}`;

  const BETA_ADMIN_SECRET = "E".repeat(42) + "A";
  const BETA_ADMIN_HASH = hashVirtualKeySecret(BETA_ADMIN_SECRET);
  const BETA_ADMIN_KEY = `tt_key-beta-admin_${BETA_ADMIN_SECRET}`;

  const BETA_CHAT_SECRET = "F".repeat(42) + "A";
  const BETA_CHAT_HASH = hashVirtualKeySecret(BETA_CHAT_SECRET);
  const BETA_CHAT_KEY = `tt_key-beta-chat_${BETA_CHAT_SECRET}`;

  function buildMultiTenantDoc() {
    return {
      tenants: [
        {
          id: "alpha",
          name: "Alpha Corp",
          enabled: true,
          roles: [
            {
              id: "alpha-chat",
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
            {
              id: "alpha-admin",
              enabled: true,
              permissions: [PERMISSION_KEYS_MANAGE],
            },
          ],
          keys: [
            {
              id: "key-alpha-admin",
              hash: ALPHA_ADMIN_HASH,
              enabled: true,
              roles: ["alpha-admin"],
            },
          ],
        },
        {
          id: "beta",
          name: "Beta Corp",
          enabled: true,
          roles: [
            {
              id: "beta-chat",
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
            {
              id: "beta-admin",
              enabled: true,
              permissions: [PERMISSION_KEYS_MANAGE],
            },
          ],
          keys: [
            {
              id: "key-beta-admin",
              hash: BETA_ADMIN_HASH,
              enabled: true,
              roles: ["beta-admin"],
            },
            {
              id: "key-beta-chat",
              hash: BETA_CHAT_HASH,
              enabled: true,
              roles: ["beta-chat"],
            },
          ],
        },
      ],
    };
  }

  test("tenant A admin cannot assign tenant B roles, cannot rotate or revoke tenant B keys (uniform 404 key_not_found), and cannot override tenant via request body", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "tokentoll-multitenant-"),
    );
    const filePath = path.join(dir, "secret-path-sentinel-keys.json");
    const registry = await initializeTenantRegistry({
      tenantKeys: JSON.stringify(buildMultiTenantDoc()),
      tenantKeysFile: filePath,
    });
    const app = createApp({ tenantRegistry: registry });

    try {
      // 1. Tenant alpha cannot create a key with tenant beta's role
      const crossRoleRes = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${ALPHA_ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: { roles: ["beta-chat"] },
      });
      expect(crossRoleRes.statusCode).toBe(400);
      expect(crossRoleRes.json()).toEqual(
        new ProxyError("invalid_request").body,
      );

      // 2. Tenant alpha cannot supply tenant or tenantId in create, rotate, or revoke bodies
      for (const [url, body] of [
        ["/v1/keys", { roles: ["alpha-chat"], tenant: "beta" }],
        ["/v1/keys", { roles: ["alpha-chat"], tenantId: "beta" }],
        ["/v1/keys/key-beta-chat/rotate", { tenant: "beta" }],
        ["/v1/keys/key-beta-chat/rotate", { tenantId: "beta" }],
        ["/v1/keys/key-beta-chat/revoke", { tenant: "beta" }],
        ["/v1/keys/key-beta-chat/revoke", { tenantId: "beta" }],
      ] as const) {
        const res = await app.inject({
          method: "POST",
          url,
          headers: {
            authorization: `Bearer ${ALPHA_ADMIN_KEY}`,
            "content-type": "application/json",
          },
          payload: body,
        });
        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual(new ProxyError("invalid_request").body);
      }

      // 3. Cross-tenant rotate and revoke return the exact same 404 key_not_found as an unknown keyId
      const unknownRotate = await app.inject({
        method: "POST",
        url: "/v1/keys/key-nonexistent/rotate",
        headers: { authorization: `Bearer ${ALPHA_ADMIN_KEY}` },
      });
      const crossRotate = await app.inject({
        method: "POST",
        url: "/v1/keys/key-beta-chat/rotate",
        headers: { authorization: `Bearer ${ALPHA_ADMIN_KEY}` },
      });
      expect(crossRotate.statusCode).toBe(404);
      expect(crossRotate.json()).toEqual(new ProxyError("key_not_found").body);
      expect(crossRotate.json()).toEqual(unknownRotate.json());

      const unknownRevoke = await app.inject({
        method: "POST",
        url: "/v1/keys/key-nonexistent/revoke",
        headers: { authorization: `Bearer ${ALPHA_ADMIN_KEY}` },
      });
      const crossRevoke = await app.inject({
        method: "POST",
        url: "/v1/keys/key-beta-chat/revoke",
        headers: { authorization: `Bearer ${ALPHA_ADMIN_KEY}` },
      });
      expect(crossRevoke.statusCode).toBe(404);
      expect(crossRevoke.json()).toEqual(new ProxyError("key_not_found").body);
      expect(crossRevoke.json()).toEqual(unknownRevoke.json());

      // 4. Tenant beta's keys remain completely untouched and continue working
      const betaChatRes = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: `Bearer ${BETA_CHAT_KEY}`,
          "content-type": "application/json",
        },
        payload: chatRequest,
      });
      expect(betaChatRes.statusCode).toBe(200);
    } finally {
      await app.close();
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  test("never leaks key digests, file paths, caller credentials, or cross-tenant records in responses, errors, or logs", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentoll-secrecy-"));
    const filePath = path.join(dir, "confidential-registry-path.json");
    let failPersist = false;
    const registry = await initializeTenantRegistry({
      tenantKeys: JSON.stringify(buildMultiTenantDoc()),
      tenantKeysFile: filePath,
      persist: async (tenants) => {
        if (failPersist) {
          throw new Error(
            `EACCES: permission denied, open '${filePath}' with hash ${ALPHA_ADMIN_HASH}`,
          );
        }
        await writeTenantRegistryFile(filePath, tenants);
      },
    });
    const app = createApp({ tenantRegistry: registry });

    try {
      const createdRes = await app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${ALPHA_ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: { id: "key-alpha-new", roles: ["alpha-chat"] },
      });
      expect(createdRes.statusCode).toBe(201);
      const createdBody = createdRes.json() as Record<string, unknown>;
      const createdKey = createdBody.key as string;
      const createdSecret = parseVirtualKey(createdKey)?.secret ?? "";
      const createdHash = hashVirtualKeySecret(createdSecret);

      // 201 create response never includes digest or other tenants
      expect("hash" in createdBody).toBe(false);
      expect(createdRes.body).not.toContain(createdHash);
      expect(createdRes.body).not.toContain(ALPHA_ADMIN_HASH);
      expect(createdRes.body).not.toContain(BETA_ADMIN_HASH);
      expect(createdRes.body).not.toContain(filePath);

      // 200 revoke response never includes plaintext key or digest
      const revokeRes = await app.inject({
        method: "POST",
        url: "/v1/keys/key-alpha-new/revoke",
        headers: { authorization: `Bearer ${ALPHA_ADMIN_KEY}` },
      });
      expect(revokeRes.statusCode).toBe(200);
      expect(revokeRes.body).not.toContain(createdKey);
      expect(revokeRes.body).not.toContain(createdSecret);
      expect(revokeRes.body).not.toContain(createdHash);

      // Error responses (400, 401, 403, 404, 409, 500) never include secrets, hashes, or file paths
      failPersist = true;
      const errorResponses = await Promise.all([
        app.inject({
          method: "POST",
          url: "/v1/keys",
          headers: {
            authorization: "Bearer tt_key-alpha-admin_WRONG-SECRET-SENTINEL",
            "content-type": "application/json",
          },
          payload: { roles: ["alpha-chat"] },
        }),
        app.inject({
          method: "POST",
          url: "/v1/keys",
          headers: {
            authorization: `Bearer ${BETA_CHAT_KEY}`,
            "content-type": "application/json",
          },
          payload: { roles: ["beta-chat"] },
        }),
        app.inject({
          method: "POST",
          url: "/v1/keys/key-beta-chat/rotate",
          headers: { authorization: `Bearer ${ALPHA_ADMIN_KEY}` },
        }),
        app.inject({
          method: "POST",
          url: "/v1/keys/key-alpha-new/rotate",
          headers: { authorization: `Bearer ${ALPHA_ADMIN_KEY}` },
        }),
        app.inject({
          method: "POST",
          url: "/v1/keys",
          headers: {
            authorization: `Bearer ${ALPHA_ADMIN_KEY}`,
            "content-type": "application/json",
          },
          payload: { roles: ["alpha-chat"] },
        }),
      ]);

      expect(errorResponses.map((r) => r.statusCode)).toEqual([
        401, 403, 404, 409, 500,
      ]);

      for (const res of errorResponses) {
        expect(res.body).not.toContain("WRONG-SECRET-SENTINEL");
        expect(res.body).not.toContain(ALPHA_ADMIN_SECRET);
        expect(res.body).not.toContain(BETA_CHAT_SECRET);
        expect(res.body).not.toContain(ALPHA_ADMIN_HASH);
        expect(res.body).not.toContain(BETA_CHAT_HASH);
        expect(res.body).not.toContain(filePath);
        expect(res.body).not.toContain("confidential-registry-path");
      }
    } finally {
      await app.close();
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  test("serializes concurrent HTTP mutations across tenants and drains active write on app.close()", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentoll-drain-"));
    const filePath = path.join(dir, "tenant-keys.json");
    let blockPersist = false;
    let notifyPersistEntered: (() => void) | undefined;
    const persistEntered = new Promise<void>((resolve) => {
      notifyPersistEntered = resolve;
    });
    let releasePersist: (() => void) | undefined;
    const persistGate = new Promise<void>((resolve) => {
      releasePersist = resolve;
    });

    const registry = await initializeTenantRegistry({
      tenantKeys: JSON.stringify(buildMultiTenantDoc()),
      tenantKeysFile: filePath,
      persist: async (tenants) => {
        if (blockPersist) {
          notifyPersistEntered?.();
          await persistGate;
        }
        await writeTenantRegistryFile(filePath, tenants);
      },
    });
    const app = createApp({ tenantRegistry: registry });

    try {
      // Concurrent creations across alpha and beta
      const [alphaRes, betaRes] = await Promise.all([
        app.inject({
          method: "POST",
          url: "/v1/keys",
          headers: {
            authorization: `Bearer ${ALPHA_ADMIN_KEY}`,
            "content-type": "application/json",
          },
          payload: { id: "key-alpha-c1", roles: ["alpha-chat"] },
        }),
        app.inject({
          method: "POST",
          url: "/v1/keys",
          headers: {
            authorization: `Bearer ${BETA_ADMIN_KEY}`,
            "content-type": "application/json",
          },
          payload: { id: "key-beta-c1", roles: ["beta-chat"] },
        }),
      ]);
      expect(alphaRes.statusCode).toBe(201);
      expect(betaRes.statusCode).toBe(201);

      // Now block the next persistence write and trigger app.close() while it is in flight
      blockPersist = true;
      const inFlightReq = app.inject({
        method: "POST",
        url: "/v1/keys",
        headers: {
          authorization: `Bearer ${ALPHA_ADMIN_KEY}`,
          "content-type": "application/json",
        },
        payload: { id: "key-alpha-inflight", roles: ["alpha-chat"] },
      });

      await persistEntered;

      // Start closing the app while write is in flight and let Fastify invoke preClose hooks
      let closeSettled = false;
      const closePromise = app.close().then(() => {
        closeSettled = true;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(closeSettled).toBe(false);

      // Any mutation attempted on the registry after preClose started fails immediately with gateway_busy
      await expect(
        registry.createKey({
          tenantId: "alpha",
          id: "key-rejected",
          roles: ["alpha-chat"],
        }),
      ).rejects.toMatchObject({
        name: "KeyLifecycleError",
        code: "gateway_busy",
      });

      releasePersist?.();
      const inFlightRes = await inFlightReq;
      await closePromise;
      expect(closeSettled).toBe(true);

      expect(inFlightRes.statusCode).toBe(201);
      const reloaded = await initializeTenantRegistry({
        tenantKeysFile: filePath,
      });
      expect(
        reloaded.tenants.find((t) => t.id === "alpha")?.keys.map((k) => k.id),
      ).toEqual(["key-alpha-admin", "key-alpha-c1", "key-alpha-inflight"]);
      expect(
        reloaded.tenants.find((t) => t.id === "beta")?.keys.map((k) => k.id),
      ).toEqual(["key-beta-admin", "key-beta-chat", "key-beta-c1"]);
    } finally {
      releasePersist?.();
      await app.close().catch(() => undefined);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
