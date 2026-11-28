import { expect, test } from "bun:test";

import type {
  ProviderAdapter,
  ProviderInvocation,
} from "../src/domain/provider-adapter.js";
import {
  createProviderCredentialStore,
  CredentialResolutionError,
  encryptProviderCredential,
  parseMasterKeyRing,
  parseProviderCredentialDocument,
  ResolvedProviderCredential,
  type ProviderCredentialRecord,
  type ProviderCredentialStore,
} from "../src/domain/provider-credentials.js";
import { createModelDeployment } from "../src/domain/model-deployment.js";
import {
  createGenerationResponse,
  createStreamEvent,
  type NormalizedUsage,
} from "../src/domain/provider-contracts.js";
import { ProxyError } from "../src/http/proxy-errors.js";
import input from "./fixtures/chat-completions/default-request.json";
import { authHeaders, createTestApp } from "./tenant-fixtures.js";

const KEY = Buffer.alloc(32, 0x5a);
const SECRET = "CHAT-CREDENTIAL-SENTINEL";
const ring = parseMasterKeyRing(
  JSON.stringify({ "mk-test": KEY.toString("base64url") }),
  "mk-test",
);
const usage: NormalizedUsage = {
  inputTokens: 1,
  outputTokens: 1,
  cacheReadTokens: 0,
};

function record(credentialId = "cred-primary"): ProviderCredentialRecord {
  return encryptProviderCredential({
    credentialId,
    keyId: "mk-test",
    key: KEY,
    secret: SECRET,
    randomBytes: (size) => Buffer.alloc(size, 3),
  });
}

function storeFor(
  records: readonly ProviderCredentialRecord[],
): ProviderCredentialStore {
  return createProviderCredentialStore(
    parseProviderCredentialDocument({ version: 1, credentials: records }, ring),
    ring,
  );
}

function deployment(credentialId?: string) {
  return createModelDeployment({
    deploymentId: "credential-deployment",
    adapterId: "probe",
    providerModelId: "credential-model",
    capabilities: ["generation", "streaming"],
    contextWindowTokens: 131_072,
    prices: {
      currency: "USD",
      unit: "micros_per_million_tokens",
      input: 0,
      output: 0,
      cacheRead: 0,
    },
    enabled: true,
    ...(credentialId !== undefined ? { credentialId } : {}),
  });
}

function createProbe() {
  const invocations: ProviderInvocation[] = [];
  const streamInvocations: ProviderInvocation[] = [];
  const adapter: ProviderAdapter = {
    async generate(invocation) {
      invocations.push(invocation);
      return createGenerationResponse({
        content: "Credentialed response.",
        finishReason: "stop",
        usage,
      });
    },
    async *stream(invocation) {
      streamInvocations.push(invocation);
      yield createStreamEvent({
        type: "content_delta",
        delta: "Credentialed ",
      });
      yield createStreamEvent({ type: "usage", usage });
      yield createStreamEvent({ type: "completed", finishReason: "stop" });
    },
  };
  return { adapter, invocations, streamInvocations };
}

function appWith(
  credentialStore: ProviderCredentialStore | undefined,
  probe: ReturnType<typeof createProbe>,
  credentialId: string | undefined,
) {
  return createTestApp({
    deployments: [deployment(credentialId)],
    adapters: new Map([["probe", probe.adapter]]),
    ...(credentialStore !== undefined ? { credentialStore } : {}),
  });
}

const chatOptions = {
  method: "POST" as const,
  url: "/v1/chat/completions",
  headers: authHeaders(),
  payload: input,
};

test("a credentialed non-streaming request reaches the adapter with the resolved secret", async () => {
  const probe = createProbe();
  const app = appWith(storeFor([record()]), probe, "cred-primary");

  try {
    const response = await app.inject(chatOptions);

    expect(response.statusCode).toBe(200);
    expect(probe.invocations).toHaveLength(1);
    expect(probe.invocations[0]?.credential?.reveal()).toBe(SECRET);
    expect(probe.invocations[0]?.deployment.credentialId).toBe("cred-primary");
    expect(JSON.stringify(probe.invocations[0])).not.toContain(SECRET);
  } finally {
    await app.close();
  }
});

test("a credentialed streaming request reaches the adapter with the resolved secret", async () => {
  const probe = createProbe();
  const app = appWith(storeFor([record()]), probe, "cred-primary");

  try {
    const response = await app.inject({
      ...chatOptions,
      payload: { ...input, stream: true },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^text\/event-stream/);
    expect(response.body).toContain("data: [DONE]");
    expect(probe.streamInvocations).toHaveLength(1);
    expect(probe.streamInvocations[0]?.credential?.reveal()).toBe(SECRET);
  } finally {
    await app.close();
  }
});

test("a deployment without a credential reference receives no handle", async () => {
  const probe = createProbe();
  const app = appWith(undefined, probe, undefined);

  try {
    const response = await app.inject(chatOptions);

    expect(response.statusCode).toBe(200);
    expect(probe.invocations).toHaveLength(1);
    expect(probe.invocations[0]?.credential).toBeUndefined();
  } finally {
    await app.close();
  }
});

test("a tampered credential fails closed without invoking the adapter", async () => {
  const probe = createProbe();
  const tampered = {
    ...record(),
    tag: Buffer.alloc(16, 0).toString("base64url"),
  };
  const app = appWith(storeFor([tampered]), probe, "cred-primary");

  try {
    const response = await app.inject(chatOptions);

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual(
      new ProxyError("credential_unavailable").body,
    );
    expect(response.body).not.toContain(SECRET);
    expect(probe.invocations).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test("a missing or unresolvable credential fails closed without invoking the adapter", async () => {
  const probe = createProbe();
  const failingStore: ProviderCredentialStore = {
    size: 1,
    has: () => true,
    resolve() {
      throw new CredentialResolutionError();
    },
  };
  const app = appWith(failingStore, probe, "cred-primary");

  try {
    const response = await app.inject(chatOptions);

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual(
      new ProxyError("credential_unavailable").body,
    );
    expect(probe.invocations).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test("a streaming credential failure returns 503 before any SSE frame", async () => {
  const probe = createProbe();
  const tampered = {
    ...record(),
    ciphertext: Buffer.alloc(4, 1).toString("base64url"),
  };
  const app = appWith(storeFor([tampered]), probe, "cred-primary");

  try {
    const response = await app.inject({
      ...chatOptions,
      payload: { ...input, stream: true },
    });

    expect(response.statusCode).toBe(503);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.body).not.toContain("data:");
    expect(response.body).not.toContain("[DONE]");
    expect(response.json()).toEqual(
      new ProxyError("credential_unavailable").body,
    );
    expect(probe.streamInvocations).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test("credential resolution failure consumes no admission permit", async () => {
  const held: (() => void)[] = [];
  let markFull: () => void = () => {};
  const full = new Promise<void>((resolve) => {
    markFull = resolve;
  });
  let resolutions = 0;
  const store: ProviderCredentialStore = {
    size: 1,
    has: () => true,
    resolve() {
      resolutions++;
      if (resolutions > 64) throw new CredentialResolutionError();
      return new ResolvedProviderCredential(SECRET);
    },
  };
  let calls = 0;
  const app = createTestApp({
    deployments: [deployment("cred-primary")],
    adapters: new Map([
      [
        "probe",
        {
          generate() {
            calls++;
            return new Promise((resolve) => {
              held.push(() =>
                resolve(
                  createGenerationResponse({
                    content: "ok",
                    finishReason: "stop",
                    usage,
                  }),
                ),
              );
              if (held.length === 64) markFull();
            });
          },
        } satisfies ProviderAdapter,
      ],
    ]),
    credentialStore: store,
  });
  const requests = Array.from({ length: 64 }, () =>
    Promise.resolve(app.inject(chatOptions)),
  );

  try {
    await full;
    const rejected = await app.inject(chatOptions);

    expect(rejected.statusCode).toBe(503);
    expect(rejected.json()).toEqual(
      new ProxyError("credential_unavailable").body,
    );
    expect(calls).toBe(64);

    for (const release of held) release();
    expect(
      (await Promise.all(requests)).every((r) => r.statusCode === 200),
    ).toBe(true);
  } finally {
    for (const release of held) release();
    await Promise.all(requests);
    await app.close();
  }
});
