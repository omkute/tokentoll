import { expect, test } from "bun:test";

import { createApp } from "../src/app.js";
import { createModelDeployment } from "../src/domain/model-deployment.js";
import {
  createGenerationResponse,
  type NormalizedGenerationResponse,
} from "../src/domain/provider-contracts.js";
import {
  hashVirtualKeySecret,
  loadTenantRegistry,
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  TenantRegistryConfigError,
  type AuthorizationDecision,
  type TenantContext,
  type TenantRegistry,
} from "../src/domain/tenant-identity.js";
import { ProxyError } from "../src/http/proxy-errors.js";
import { createMockChat } from "../src/mock-chat.js";
import input from "./fixtures/chat-completions/default-request.json";
import {
  TEST_KEY_HASH,
  TEST_KEY_ID,
  TEST_ROLE_ID,
  TEST_SECRET,
  TEST_TENANT_ID,
  TEST_VIRTUAL_KEY,
  createTestTenantRegistry,
} from "./tenant-fixtures.js";

const success = createGenerationResponse({
  content: "ok",
  finishReason: "stop",
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
});

function registryWith(
  options: {
    readonly tenantEnabled?: boolean;
    readonly keyEnabled?: boolean;
    readonly roleEnabled?: boolean;
  } = {},
): TenantRegistry {
  return loadTenantRegistry(
    JSON.stringify({
      tenants: [
        {
          id: TEST_TENANT_ID,
          name: "Test Tenant",
          enabled: options.tenantEnabled ?? true,
          roles: [
            {
              id: TEST_ROLE_ID,
              enabled: options.roleEnabled ?? true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: TEST_KEY_ID,
              hash: hashVirtualKeySecret(TEST_SECRET),
              enabled: options.keyEnabled ?? true,
              roles: [TEST_ROLE_ID],
            },
          ],
        },
      ],
    }),
  );
}

function appWith(tenantRegistry: TenantRegistry, calls: { count: number }) {
  return createApp({
    tenantRegistry,
    adapter: {
      async generate(): Promise<NormalizedGenerationResponse> {
        calls.count++;
        return success;
      },
    },
  });
}

const expectedUnauthorized = new ProxyError("invalid_api_key").body;
const expectedForbidden = new ProxyError("permission_denied").body;

test("health remains public while chat requests require a valid key", async () => {
  const app = createApp({ tenantRegistry: createTestTenantRegistry() });
  try {
    expect((await app.inject("/health")).statusCode).toBe(200);
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: input,
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(expectedUnauthorized);
  } finally {
    await app.close();
  }
});

test("a valid bearer key authenticates the request", async () => {
  const calls = { count: 0 };
  const app = appWith(createTestTenantRegistry(), calls);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
      payload: input,
    });
    expect(response.statusCode).toBe(200);
    expect(calls.count).toBe(1);
  } finally {
    await app.close();
  }
});

test("downstream handling receives the tenant context for each key", async () => {
  const betaSecret = "C".repeat(42) + "A";
  const betaKey = `tt_key-beta_${betaSecret}`;
  const registry = loadTenantRegistry(
    JSON.stringify({
      tenants: [
        {
          id: "alpha",
          name: "Alpha",
          enabled: true,
          roles: [
            {
              id: TEST_ROLE_ID,
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: "key-alpha",
              hash: hashVirtualKeySecret(TEST_SECRET),
              enabled: true,
              roles: [TEST_ROLE_ID],
            },
          ],
        },
        {
          id: "beta",
          name: "Beta",
          enabled: true,
          roles: [
            {
              id: TEST_ROLE_ID,
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: "key-beta",
              hash: hashVirtualKeySecret(betaSecret),
              enabled: true,
              roles: [TEST_ROLE_ID],
            },
          ],
        },
      ],
    }),
  );
  const contexts: Array<TenantContext | null> = [];
  const app = createApp({ tenantRegistry: registry });
  app.addHook("preHandler", async (request) => {
    contexts.push(request.tenantContext);
  });

  try {
    for (const authorization of [
      `Bearer tt_key-alpha_${TEST_SECRET}`,
      `Bearer ${betaKey}`,
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization },
        payload: input,
      });
      expect(response.statusCode).toBe(200);
    }

    expect(contexts).toEqual([
      { tenantId: "alpha", keyId: "key-alpha" },
      { tenantId: "beta", keyId: "key-beta" },
    ]);
  } finally {
    await app.close();
  }
});

test.each([
  ["missing header", undefined],
  ["wrong scheme", `Basic ${TEST_VIRTUAL_KEY}`],
  ["missing prefix", TEST_SECRET],
  ["short secret", `Bearer tt_${TEST_KEY_ID}_short`],
  ["unknown key id", `Bearer tt_unknown_${TEST_SECRET}`],
  ["wrong secret", `Bearer tt_${TEST_KEY_ID}_${"B".repeat(42)}A`],
  ["empty bearer", "Bearer "],
  ["extra credentials", `Bearer ${TEST_VIRTUAL_KEY} extra`],
])("rejects %s without invoking the adapter", async (_name, authorization) => {
  const calls = { count: 0 };
  const app = appWith(createTestTenantRegistry(), calls);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: authorization === undefined ? {} : { authorization },
      payload: input,
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(expectedUnauthorized);
    expect(calls.count).toBe(0);
  } finally {
    await app.close();
  }
});

test.each([
  ["disabled key", registryWith({ keyEnabled: false })],
  ["disabled tenant", registryWith({ tenantEnabled: false })],
])("rejects a %s", async (_name, tenantRegistry) => {
  const calls = { count: 0 };
  const app = appWith(tenantRegistry, calls);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
      payload: input,
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(expectedUnauthorized);
    expect(calls.count).toBe(0);
  } finally {
    await app.close();
  }
});

test("authentication precedes body validation and media-type checks", async () => {
  const calls = { count: 0 };
  const app = appWith(createTestTenantRegistry(), calls);
  try {
    for (const request of [
      {
        headers: { "content-type": "text/plain" },
        payload: "{}",
      },
      {
        headers: { "content-type": "application/json" },
        payload: '{"SECRET":',
      },
      {
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ ...input, model: "other-model" }),
      },
      {
        headers: { "content-type": "application/json" },
        payload: JSON.stringify(input) + " ".repeat(65_536),
      },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        ...request,
      });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual(expectedUnauthorized);
    }
    expect(calls.count).toBe(0);
  } finally {
    await app.close();
  }
});

test("an unauthenticated streaming request never starts SSE", async () => {
  const calls = { count: 0 };
  const app = appWith(createTestTenantRegistry(), calls);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: { ...input, stream: true },
    });
    expect(response.statusCode).toBe(401);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.json()).toEqual(expectedUnauthorized);
    expect(calls.count).toBe(0);
  } finally {
    await app.close();
  }
});

test("authentication failure does not consume an admission permit", async () => {
  const held: Array<(value: NormalizedGenerationResponse) => void> = [];
  let markFull: () => void = () => {};
  const full = new Promise<void>((resolve) => {
    markFull = resolve;
  });
  const app = createApp({
    tenantRegistry: createTestTenantRegistry(),
    adapter: {
      generate() {
        return new Promise<NormalizedGenerationResponse>((resolve) => {
          held.push(resolve);
          if (held.length === 64) markFull();
        });
      },
    },
  });
  const authenticated = {
    method: "POST",
    url: "/v1/chat/completions",
    headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
    payload: input,
  } as const;
  const requests = Array.from({ length: 64 }, () =>
    Promise.resolve(app.inject(authenticated)),
  );

  try {
    await full;
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      payload: input,
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual(expectedUnauthorized);
  } finally {
    for (const resolve of held) resolve(success);
    await Promise.allSettled(requests);
    await app.close();
  }
});

test("a client-supplied tenant field cannot establish tenant scope", async () => {
  const calls = { count: 0 };
  const app = appWith(createTestTenantRegistry(), calls);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
      payload: { ...input, tenant: TEST_TENANT_ID },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual(new ProxyError("invalid_request").body);
    expect(calls.count).toBe(0);
  } finally {
    await app.close();
  }
});

test("responses never expose tenant context or key material", async () => {
  const calls = { count: 0 };
  const app = appWith(createTestTenantRegistry(), calls);
  try {
    const successResponse = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
      payload: input,
    });
    const deniedResponse = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${TEST_KEY_ID}` },
      payload: input,
    });

    for (const body of [successResponse.body, deniedResponse.body]) {
      expect(body).not.toContain(TEST_TENANT_ID);
      expect(body).not.toContain(TEST_KEY_HASH);
      expect(body).not.toContain(TEST_SECRET);
    }
  } finally {
    await app.close();
  }
});

function customAuthorizeRegistry(
  base: TenantRegistry,
  decision: AuthorizationDecision,
): TenantRegistry {
  return Object.freeze({
    tenants: base.tenants,
    authenticate: (auth) => base.authenticate(auth),
    authorize: () => decision,
  });
}

test("an authenticated key without enabled chat permission returns 403 permission_denied and health remains public", async () => {
  const calls = { count: 0 };
  const app = appWith(registryWith({ roleEnabled: false }), calls);
  try {
    expect((await app.inject("/health")).statusCode).toBe(200);
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
      payload: input,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual(expectedForbidden);
    expect(calls.count).toBe(0);
  } finally {
    await app.close();
  }
});

test("distinct authorization denial reasons return the identical 403 permission_denied envelope", async () => {
  const base = createTestTenantRegistry();
  for (const reason of [
    "permission_not_granted",
    "role_disabled",
    "role_not_found",
    "tenant_mismatch",
  ] as const) {
    const calls = { count: 0 };
    const decisions: Array<AuthorizationDecision | null> = [];
    const app = appWith(
      customAuthorizeRegistry(base, Object.freeze({ allowed: false, reason })),
      calls,
    );
    app.addHook("onError", async (request) => {
      decisions.push(request.authorizationDecision);
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
        payload: input,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual(expectedForbidden);
      expect(decisions).toEqual([{ allowed: false, reason }]);
      expect(calls.count).toBe(0);
    } finally {
      await app.close();
    }
  }
});

test("authentication failure takes 401 precedence over 403 even when the key's role is disabled", async () => {
  const calls = { count: 0 };
  const wrongSecret = "B".repeat(42) + "A";
  const disabledRoleRegistry = registryWith({ roleEnabled: false });
  const disabledKeyAndRoleRegistry = registryWith({
    keyEnabled: false,
    roleEnabled: false,
  });
  const disabledTenantAndRoleRegistry = registryWith({
    tenantEnabled: false,
    roleEnabled: false,
  });

  for (const [registry, authorization] of [
    [disabledRoleRegistry, `Bearer tt_${TEST_KEY_ID}_${wrongSecret}`],
    [disabledKeyAndRoleRegistry, `Bearer ${TEST_VIRTUAL_KEY}`],
    [disabledTenantAndRoleRegistry, `Bearer ${TEST_VIRTUAL_KEY}`],
  ] as const) {
    const app = appWith(registry, calls);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization },
        payload: input,
      });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual(expectedUnauthorized);
    } finally {
      await app.close();
    }
  }
  expect(calls.count).toBe(0);
});

test("authorization 403 precedes media-type 415, invalid body 400, unknown model 404, body overflow 413, and deployment eligibility 503", async () => {
  const calls = { count: 0 };
  const mock = createMockChat();
  const disabledDeployment = createModelDeployment({
    ...mock.deployment,
    enabled: false,
  });
  const app = createApp({
    tenantRegistry: registryWith({ roleEnabled: false }),
    deployments: [disabledDeployment],
    adapter: {
      async generate(): Promise<NormalizedGenerationResponse> {
        calls.count++;
        return success;
      },
    },
  });

  try {
    for (const request of [
      {
        headers: {
          authorization: `Bearer ${TEST_VIRTUAL_KEY}`,
          "content-type": "text/plain",
        },
        payload: "{}",
      },
      {
        headers: {
          authorization: `Bearer ${TEST_VIRTUAL_KEY}`,
          "content-type": "application/json",
        },
        payload: '{"SECRET":',
      },
      {
        headers: {
          authorization: `Bearer ${TEST_VIRTUAL_KEY}`,
          "content-type": "application/json",
        },
        payload: JSON.stringify({ ...input, model: "other-model" }),
      },
      {
        headers: {
          authorization: `Bearer ${TEST_VIRTUAL_KEY}`,
          "content-type": "application/json",
        },
        payload: JSON.stringify(input) + " ".repeat(65_536),
      },
      {
        headers: {
          authorization: `Bearer ${TEST_VIRTUAL_KEY}`,
          "content-type": "application/json",
        },
        payload: JSON.stringify(input),
      },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        ...request,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual(expectedForbidden);
    }
    expect(calls.count).toBe(0);
  } finally {
    await app.close();
  }
});

test("an unauthorized streaming request returns 403 JSON and never starts SSE", async () => {
  const calls = { count: 0 };
  const app = appWith(registryWith({ roleEnabled: false }), calls);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
      payload: { ...input, stream: true },
    });
    expect(response.statusCode).toBe(403);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.json()).toEqual(expectedForbidden);
    expect(calls.count).toBe(0);
  } finally {
    await app.close();
  }
});

test("authorization failure does not consume an admission permit and returns 403 over 503 gateway_busy", async () => {
  const deniedSecret = "D".repeat(42) + "A";
  const deniedKey = `tt_key-denied_${deniedSecret}`;
  const registry = loadTenantRegistry(
    JSON.stringify({
      tenants: [
        {
          id: TEST_TENANT_ID,
          name: "Test Tenant",
          enabled: true,
          roles: [
            {
              id: "allowed-role",
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
            {
              id: "denied-role",
              enabled: false,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: TEST_KEY_ID,
              hash: TEST_KEY_HASH,
              enabled: true,
              roles: ["allowed-role"],
            },
            {
              id: "key-denied",
              hash: hashVirtualKeySecret(deniedSecret),
              enabled: true,
              roles: ["denied-role"],
            },
          ],
        },
      ],
    }),
  );

  const held: Array<(value: NormalizedGenerationResponse) => void> = [];
  let markFull: () => void = () => {};
  const full = new Promise<void>((resolve) => {
    markFull = resolve;
  });
  const app = createApp({
    tenantRegistry: registry,
    adapter: {
      generate() {
        return new Promise<NormalizedGenerationResponse>((resolve) => {
          held.push(resolve);
          if (held.length === 64) markFull();
        });
      },
    },
  });
  const authorizedRequest = {
    method: "POST",
    url: "/v1/chat/completions",
    headers: { authorization: `Bearer ${TEST_VIRTUAL_KEY}` },
    payload: input,
  } as const;
  const requests = Array.from({ length: 64 }, () =>
    Promise.resolve(app.inject(authorizedRequest)),
  );

  try {
    await full;
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${deniedKey}` },
      payload: input,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual(expectedForbidden);
  } finally {
    for (const resolve of held) resolve(success);
    await Promise.allSettled(requests);
    await app.close();
  }
});

test("403 responses and captured output contain no role, permission, tenant, key, credential, request sentinel, or denial reason while the internal decision record exposes a stable reason", async () => {
  const tenantSentinel = "secret-tenant-sentinel";
  const roleSentinel = "secret-role-sentinel";
  const keySentinel = "key-secret-sentinel";
  const requestSentinel = "SECRET-PROMPT-CONTENT-SENTINEL";
  const secret = "E".repeat(42) + "A";
  const virtualKey = `tt_${keySentinel}_${secret}`;
  const hash = hashVirtualKeySecret(secret);

  const registry = loadTenantRegistry(
    JSON.stringify({
      tenants: [
        {
          id: tenantSentinel,
          name: "Secret Tenant Name",
          enabled: true,
          roles: [
            {
              id: roleSentinel,
              enabled: false,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: keySentinel,
              hash,
              enabled: true,
              roles: [roleSentinel],
            },
          ],
        },
      ],
    }),
  );

  const decisions: Array<AuthorizationDecision | null> = [];
  const capturedLogs: string[] = [];
  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    capturedLogs.push(
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
    );
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    capturedLogs.push(
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
    );
    return true;
  }) as typeof process.stderr.write;

  const calls = { count: 0 };
  const app = appWith(registry, calls);
  app.addHook("onError", async (request) => {
    decisions.push(request.authorizationDecision);
  });

  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${virtualKey}` },
      payload: {
        ...input,
        messages: [{ role: "user", content: requestSentinel }],
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual(expectedForbidden);
    expect(decisions).toEqual([{ allowed: false, reason: "role_disabled" }]);

    const combinedOutput = [response.body, ...capturedLogs].join("\n");
    for (const forbiddenValue of [
      tenantSentinel,
      "Secret Tenant Name",
      roleSentinel,
      PERMISSION_CHAT_COMPLETIONS_CREATE,
      keySentinel,
      secret,
      virtualKey,
      hash,
      requestSentinel,
      "role_disabled",
      "permission_not_granted",
      "role_not_found",
      "tenant_mismatch",
    ]) {
      expect(combinedOutput).not.toContain(forbiddenValue);
    }
  } finally {
    process.stdout.write = origStdoutWrite;
    process.stderr.write = origStderrWrite;
    await app.close();
  }
});

test("two-tenant matrix isolates colliding role identifiers, rejects client-supplied tenant and role fields without elevation, and rejects cross-tenant role references at startup", async () => {
  const alphaAllowedSecret = "A".repeat(43);
  const alphaDeniedSecret = "B".repeat(42) + "A";
  const betaAllowedSecret = "C".repeat(42) + "A";
  const betaDeniedSecret = "D".repeat(42) + "A";

  const alphaAllowedKey = `tt_alpha-allowed_${alphaAllowedSecret}`;
  const alphaDeniedKey = `tt_alpha-denied_${alphaDeniedSecret}`;
  const betaAllowedKey = `tt_beta-allowed_${betaAllowedSecret}`;
  const betaDeniedKey = `tt_beta-denied_${betaDeniedSecret}`;

  // Both tenants define colliding role identifiers ("shared-role" and "other-role")
  // with opposite enablement, so permissions differ between tenants for the same role id.
  const registry = loadTenantRegistry(
    JSON.stringify({
      tenants: [
        {
          id: "alpha",
          name: "Alpha",
          enabled: true,
          roles: [
            {
              id: "shared-role",
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
            {
              id: "other-role",
              enabled: false,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: "alpha-allowed",
              hash: hashVirtualKeySecret(alphaAllowedSecret),
              enabled: true,
              roles: ["shared-role"],
            },
            {
              id: "alpha-denied",
              hash: hashVirtualKeySecret(alphaDeniedSecret),
              enabled: true,
              roles: ["other-role"],
            },
          ],
        },
        {
          id: "beta",
          name: "Beta",
          enabled: true,
          roles: [
            {
              id: "shared-role",
              enabled: false,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
            {
              id: "other-role",
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: "beta-denied",
              hash: hashVirtualKeySecret(betaDeniedSecret),
              enabled: true,
              roles: ["shared-role"],
            },
            {
              id: "beta-allowed",
              hash: hashVirtualKeySecret(betaAllowedSecret),
              enabled: true,
              roles: ["other-role"],
            },
          ],
        },
      ],
    }),
  );

  const calls = { count: 0 };
  const observedContexts: Array<TenantContext | null> = [];
  const app = appWith(registry, calls);
  app.addHook("preHandler", async (request) => {
    observedContexts.push(request.tenantContext);
  });

  try {
    // 1. Allow/deny matrix across two tenants with colliding role IDs
    const alphaAllowedRes = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${alphaAllowedKey}` },
      payload: input,
    });
    expect(alphaAllowedRes.statusCode).toBe(200);

    const alphaDeniedRes = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${alphaDeniedKey}` },
      payload: input,
    });
    expect(alphaDeniedRes.statusCode).toBe(403);
    expect(alphaDeniedRes.json()).toEqual(expectedForbidden);

    const betaDeniedRes = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${betaDeniedKey}` },
      payload: input,
    });
    expect(betaDeniedRes.statusCode).toBe(403);
    expect(betaDeniedRes.json()).toEqual(expectedForbidden);

    const betaAllowedRes = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${betaAllowedKey}` },
      payload: input,
    });
    expect(betaAllowedRes.statusCode).toBe(200);

    expect(calls.count).toBe(2);
    expect(observedContexts).toEqual([
      { tenantId: "alpha", keyId: "alpha-allowed" },
      { tenantId: "beta", keyId: "beta-allowed" },
    ]);

    // 2. Authorized keys supplying client-supplied tenant or role fields receive 400 invalid_request
    for (const extra of [
      { tenant: "beta" },
      { role: "other-role" },
      { roles: ["other-role"] },
      { tenant: "beta", role: "other-role" },
    ]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${alphaAllowedKey}` },
        payload: { ...input, ...extra },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual(new ProxyError("invalid_request").body);
    }

    // 3. Denied keys supplying client-supplied tenant or role fields receive 403 permission_denied before body validation and no elevation occurs
    for (const extra of [
      { tenant: "alpha" },
      { role: "shared-role" },
      { roles: ["shared-role"] },
      { tenant: "alpha", role: "shared-role" },
    ]) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${betaDeniedKey}` },
        payload: { ...input, ...extra },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual(expectedForbidden);
    }

    expect(calls.count).toBe(2);
  } finally {
    await app.close();
  }

  // 4. Cross-tenant role reference is rejected at startup
  expect(() =>
    loadTenantRegistry(
      JSON.stringify({
        tenants: [
          {
            id: "alpha",
            name: "Alpha",
            enabled: true,
            roles: [
              {
                id: "alpha-only",
                enabled: true,
                permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
              },
            ],
            keys: [
              {
                id: "alpha-allowed",
                hash: hashVirtualKeySecret(alphaAllowedSecret),
                enabled: true,
                roles: ["beta-only"],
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
                id: "beta-allowed",
                hash: hashVirtualKeySecret(betaAllowedSecret),
                enabled: true,
                roles: ["beta-only"],
              },
            ],
          },
        ],
      }),
    ),
  ).toThrow(TenantRegistryConfigError);
});
