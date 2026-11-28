import { expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs/promises";
import { createServer as createTcpServer } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  PERMISSION_KEYS_MANAGE,
} from "../src/domain/tenant-identity.js";
import chatRequest from "./fixtures/chat-completions/default-request.json";
import chatResponse from "./fixtures/chat-completions/default-response.json";
import {
  TEST_AUTHORIZATION,
  TEST_KEY_HASH,
  TEST_KEY_ID,
  TEST_ROLE_ID,
  TEST_TENANT_ID,
  TEST_TENANT_KEYS,
} from "./tenant-fixtures.js";

const serverArtifact = fileURLToPath(
  new URL("../dist/server.js", import.meta.url),
);

interface ExitResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

interface ProductionChild {
  readonly process: ChildProcessWithoutNullStreams;
  readonly exit: Promise<ExitResult>;
  readonly stdout: () => string;
  readonly stderr: () => string;
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  });
}

async function unusedPort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP address");
  }

  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
  return address.port;
}

function spawnProductionServer(
  port: number,
  extraEnv: Readonly<Record<string, string | undefined>> = {},
): ProductionChild {
  const child = spawn("node", [serverArtifact], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      SHUTDOWN_GRACE_MS: "1000",
      TENANT_KEYS: TEST_TENANT_KEYS,
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  const exit = new Promise<ExitResult>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  return {
    process: child,
    exit,
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

async function waitForHealth(
  port: number,
  child: ProductionChild,
): Promise<void> {
  const deadline = Date.now() + 3_000;

  while (Date.now() < deadline) {
    if (child.process.exitCode !== null || child.process.signalCode !== null) {
      throw new Error(`Server exited before health check: ${child.stderr()}`);
    }

    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(250),
      });
      if (response.ok && (await response.text()) === '{"status":"ok"}') {
        return;
      }
    } catch {
      // The listener may not be ready yet.
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error("Server did not become healthy before the deadline");
}

async function assertListenerClosed(port: number): Promise<void> {
  try {
    await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(500),
    });
    throw new Error("Listener still accepted a request after shutdown");
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Listener still accepted a request after shutdown"
    ) {
      throw error;
    }
  }
}

async function forceCleanup(child: ProductionChild): Promise<void> {
  if (child.process.exitCode === null && child.process.signalCode === null) {
    child.process.kill("SIGKILL");
  }

  await withTimeout(child.exit, 1_000, "Child cleanup did not finish");
}

test.each(["SIGINT", "SIGTERM"] as const)(
  "the production process closes cleanly on %s",
  async (signal) => {
    const port = await unusedPort();
    const child = spawnProductionServer(port);

    try {
      await waitForHealth(port, child);
      const response = await fetch(
        `http://127.0.0.1:${port}/v1/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: TEST_AUTHORIZATION,
          },
          body: JSON.stringify(chatRequest),
          signal: AbortSignal.timeout(1000),
        },
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect({ ...body, id: "<id>", created: 0 }).toEqual(chatResponse);

      const sensitive = await fetch(
        `http://127.0.0.1:${port}/v1/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: TEST_AUTHORIZATION,
          },
          body: JSON.stringify({
            ...chatRequest,
            messages: [{ role: "user", content: "PROCESS-SECRET-SENTINEL" }],
          }),
          signal: AbortSignal.timeout(1000),
        },
      );
      expect(sensitive.status).toBe(200);
      await sensitive.text();

      const unauthorized = await fetch(
        `http://127.0.0.1:${port}/v1/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer PROCESS-SECRET-SENTINEL",
          },
          body: JSON.stringify(chatRequest),
          signal: AbortSignal.timeout(1000),
        },
      );
      expect(unauthorized.status).toBe(401);
      expect(await unauthorized.text()).not.toContain(
        "PROCESS-SECRET-SENTINEL",
      );

      const invalid = await fetch(
        `http://127.0.0.1:${port}/v1/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: TEST_AUTHORIZATION,
          },
          body: '{"PROCESS-SECRET-SENTINEL":',
          signal: AbortSignal.timeout(1000),
        },
      );
      expect(invalid.status).toBe(400);
      expect(await invalid.text()).not.toContain("PROCESS-SECRET-SENTINEL");

      expect(child.process.kill(signal)).toBe(true);

      const exit = await withTimeout(
        child.exit,
        3_000,
        `Server did not exit after ${signal}`,
      );
      expect(exit).toEqual({ code: 0, signal: null });
      expect(child.stdout()).toBe("");
      expect(child.stderr()).toBe("");
      await assertListenerClosed(port);
    } finally {
      await forceCleanup(child);
    }
  },
  10_000,
);

test("the production process bootstraps TENANT_KEYS_FILE and persists created, rotated, and revoked keys across a real process restart", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentoll-proc-keys-"));
  const keysFilePath = path.join(dir, "tenant-keys.json");
  const bootstrapTenantKeys = JSON.stringify({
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
          {
            id: "key-admin",
            enabled: true,
            permissions: [PERMISSION_KEYS_MANAGE],
          },
        ],
        keys: [
          {
            id: TEST_KEY_ID,
            hash: TEST_KEY_HASH,
            enabled: true,
            roles: [TEST_ROLE_ID, "key-admin"],
          },
        ],
      },
    ],
  });

  const port1 = await unusedPort();
  const firstChild = spawnProductionServer(port1, {
    TENANT_KEYS: bootstrapTenantKeys,
    TENANT_KEYS_FILE: keysFilePath,
  });

  let oldRotatedKey: string;
  let currentRotatedKey: string;
  let revokedKey: string;

  try {
    await waitForHealth(port1, firstChild);

    const stat = await fs.stat(keysFilePath);
    expect(stat.mode & 0o777).toBe(0o600);

    // 1. Create a key that will be rotated
    const createRotateRes = await fetch(`http://127.0.0.1:${port1}/v1/keys`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: TEST_AUTHORIZATION,
      },
      body: JSON.stringify({
        id: "key-persisted-rotate",
        roles: [TEST_ROLE_ID],
      }),
      signal: AbortSignal.timeout(1000),
    });
    expect(createRotateRes.status).toBe(201);
    expect(createRotateRes.headers.get("cache-control")).toBe("no-store");
    expect(createRotateRes.headers.get("pragma")).toBe("no-cache");
    oldRotatedKey = ((await createRotateRes.json()) as { key: string }).key;

    // 2. Rotate that key
    const rotateRes = await fetch(
      `http://127.0.0.1:${port1}/v1/keys/key-persisted-rotate/rotate`,
      {
        method: "POST",
        headers: {
          authorization: TEST_AUTHORIZATION,
        },
        signal: AbortSignal.timeout(1000),
      },
    );
    expect(rotateRes.status).toBe(200);
    expect(rotateRes.headers.get("cache-control")).toBe("no-store");
    expect(rotateRes.headers.get("pragma")).toBe("no-cache");
    currentRotatedKey = ((await rotateRes.json()) as { key: string }).key;
    expect(currentRotatedKey).not.toBe(oldRotatedKey);

    // 3. Create a second key and revoke it
    const createRevokeRes = await fetch(`http://127.0.0.1:${port1}/v1/keys`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: TEST_AUTHORIZATION,
      },
      body: JSON.stringify({
        id: "key-persisted-revoke",
        roles: [TEST_ROLE_ID],
      }),
      signal: AbortSignal.timeout(1000),
    });
    expect(createRevokeRes.status).toBe(201);
    revokedKey = ((await createRevokeRes.json()) as { key: string }).key;

    const revokeRes = await fetch(
      `http://127.0.0.1:${port1}/v1/keys/key-persisted-revoke/revoke`,
      {
        method: "POST",
        headers: {
          authorization: TEST_AUTHORIZATION,
        },
        signal: AbortSignal.timeout(1000),
      },
    );
    expect(revokeRes.status).toBe(200);

    // Stop process #1 cleanly with SIGTERM
    expect(firstChild.process.kill("SIGTERM")).toBe(true);
    const exit1 = await withTimeout(
      firstChild.exit,
      3_000,
      "First server did not exit after SIGTERM",
    );
    expect(exit1).toEqual({ code: 0, signal: null });
    expect(firstChild.stdout()).toBe("");
    expect(firstChild.stderr()).toBe("");
    await assertListenerClosed(port1);
  } finally {
    await forceCleanup(firstChild);
  }

  // Start process #2 from TENANT_KEYS_FILE without valid TENANT_KEYS
  const port2 = await unusedPort();
  const secondChild = spawnProductionServer(port2, {
    TENANT_KEYS: "",
    TENANT_KEYS_FILE: keysFilePath,
  });

  try {
    await waitForHealth(port2, secondChild);

    // Rotated key's new secret succeeds after restart
    const validChat = await fetch(
      `http://127.0.0.1:${port2}/v1/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${currentRotatedKey}`,
        },
        body: JSON.stringify(chatRequest),
        signal: AbortSignal.timeout(1000),
      },
    );
    expect(validChat.status).toBe(200);
    await validChat.text();

    // Rotated key's old secret fails with 401 after restart
    const oldChat = await fetch(
      `http://127.0.0.1:${port2}/v1/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${oldRotatedKey}`,
        },
        body: JSON.stringify(chatRequest),
        signal: AbortSignal.timeout(1000),
      },
    );
    expect(oldChat.status).toBe(401);
    await oldChat.text();

    // Revoked key fails with 401 after restart
    const revokedChat = await fetch(
      `http://127.0.0.1:${port2}/v1/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${revokedKey}`,
        },
        body: JSON.stringify(chatRequest),
        signal: AbortSignal.timeout(1000),
      },
    );
    expect(revokedChat.status).toBe(401);
    await revokedChat.text();

    // Stop process #2 cleanly with SIGINT
    expect(secondChild.process.kill("SIGINT")).toBe(true);
    const exit2 = await withTimeout(
      secondChild.exit,
      3_000,
      "Second server did not exit after SIGINT",
    );
    expect(exit2).toEqual({ code: 0, signal: null });
    expect(secondChild.stdout()).toBe("");
    expect(secondChild.stderr()).toBe("");
    await assertListenerClosed(port2);
  } finally {
    await forceCleanup(secondChild);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}, 15_000);
