import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  encryptProviderCredential,
  initializeProviderCredentialStore,
  parseMasterKeyRing,
  parseProviderCredentialDocument,
  serializeProviderCredentialDocument,
} from "../src/domain/provider-credentials.js";
import { createModelDeployment } from "../src/domain/model-deployment.js";
import { writeJsonFileAtomic } from "../src/domain/json-file-storage.js";
import { createCredentialProbe } from "./credential-probe.js";
import { authHeaders, createTestApp } from "./tenant-fixtures.js";
import input from "./fixtures/chat-completions/default-request.json";

const KEY = Buffer.alloc(32, 0x5a);
const SECRET = "FILE-CREDENTIAL-SENTINEL";
const ring = parseMasterKeyRing(
  JSON.stringify({ "mk-test": KEY.toString("base64url") }),
  "mk-test",
);

function record(credentialId = "cred-primary") {
  return encryptProviderCredential({
    credentialId,
    keyId: "mk-test",
    key: KEY,
    secret: SECRET,
    randomBytes: (size) => Buffer.alloc(size, 3),
  });
}

async function writeFile(records: ReturnType<typeof record>[]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentoll-cred-"));
  const file = path.join(dir, "credentials.json");
  await writeJsonFileAtomic(
    file,
    serializeProviderCredentialDocument(
      parseProviderCredentialDocument(
        { version: 1, credentials: records },
        ring,
      ),
    ),
  );
  return { dir, file };
}

function deployment(credentialId?: string) {
  return createModelDeployment({
    deploymentId: "credential-deployment",
    adapterId: "credential-probe",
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

test("file-backed credential reaches the probe adapter", async () => {
  const { dir, file } = await writeFile([record()]);
  try {
    const store = await initializeProviderCredentialStore({
      filePath: file,
      masterKeyRing: ring,
    });
    const probe = createCredentialProbe({ sentinel: SECRET });
    const app = createTestApp({
      deployments: [deployment("cred-primary")],
      adapters: new Map([["credential-probe", probe.adapter]]),
      credentialStore: store,
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: authHeaders(),
        payload: input,
      });
      expect(response.statusCode).toBe(200);
      expect(probe.invocations).toHaveLength(1);
      expect(probe.invocations[0]?.credential?.reveal()).toBe(SECRET);
    } finally {
      await app.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("file-backed streaming credential reaches the probe adapter", async () => {
  const { dir, file } = await writeFile([record()]);
  try {
    const store = await initializeProviderCredentialStore({
      filePath: file,
      masterKeyRing: ring,
    });
    const probe = createCredentialProbe({ sentinel: SECRET });
    const app = createTestApp({
      deployments: [deployment("cred-primary")],
      adapters: new Map([["credential-probe", probe.adapter]]),
      credentialStore: store,
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: authHeaders(),
        payload: { ...input, stream: true },
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("data: [DONE]");
      expect(probe.streamInvocations).toHaveLength(1);
      expect(probe.streamInvocations[0]?.credential?.reveal()).toBe(SECRET);
    } finally {
      await app.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("file-backed deployment without a reference receives no handle", async () => {
  const { dir, file } = await writeFile([record()]);
  try {
    const store = await initializeProviderCredentialStore({
      filePath: file,
      masterKeyRing: ring,
    });
    const probe = createCredentialProbe({ sentinel: SECRET });
    const app = createTestApp({
      deployments: [deployment(undefined)],
      adapters: new Map([["credential-probe", probe.adapter]]),
      credentialStore: store,
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: authHeaders(),
        payload: input,
      });
      expect(response.statusCode).toBe(200);
      expect(probe.invocations).toHaveLength(1);
      expect(probe.invocations[0]?.credential).toBeUndefined();
    } finally {
      await app.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
