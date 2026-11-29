import { expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { openUsageTelemetryFileSink } from "../src/domain/usage-telemetry-file-sink.js";
import { startServer } from "../src/server.js";
import { TEST_AUTHORIZATION, TEST_TENANT_KEYS } from "./tenant-fixtures.js";

const serverArtifact = fileURLToPath(
  new URL("../dist/server.js", import.meta.url),
);

interface ChildResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function runProductionServer(
  environment: Readonly<Record<string, string>>,
): Promise<ChildResult> {
  const child = spawn(process.execPath, [serverArtifact], {
    env: { ...process.env, ...environment },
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

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const exit = await Promise.race([
      new Promise<{
        readonly code: number | null;
        readonly signal: NodeJS.Signals | null;
      }>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve({ code, signal }));
      }),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Child process did not exit")),
          5_000,
        );
      }),
    ]);

    return { ...exit, stdout, stderr };
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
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

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected an HTTP address");
  }
  return address.port;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

interface LiveChild {
  readonly process: ChildProcessWithoutNullStreams;
  readonly exit: Promise<ChildResult>;
  readonly stdout: () => string;
  readonly stderr: () => string;
}

function spawnTelemetryServer(
  port: number,
  telemetryFile: string | undefined,
): LiveChild {
  const child = spawn(process.execPath, [serverArtifact], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      SHUTDOWN_GRACE_MS: "2000",
      TENANT_KEYS: TEST_TENANT_KEYS,
      ...(telemetryFile !== undefined
        ? { USAGE_TELEMETRY_FILE: telemetryFile }
        : {}),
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

  const exit = new Promise<ChildResult>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      resolve({ code, signal, stdout, stderr }),
    );
  });

  return { process: child, exit, stdout: () => stdout, stderr: () => stderr };
}

async function waitForHealth(port: number, child: LiveChild): Promise<void> {
  const deadline = Date.now() + 5_000;

  while (Date.now() < deadline) {
    if (child.process.exitCode !== null || child.process.signalCode !== null) {
      throw new Error(`Server exited before health check: ${child.stderr()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(250),
      });
      if (response.ok && (await response.text()) === '{"status":"ok"}') return;
    } catch {
      // The listener may not be ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error("Server did not become healthy before the deadline");
}

async function withTempDir<T>(
  run: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "tokentoll-telemetry-startup-"),
  );
  try {
    return await run(directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function postCompletion(
  port: number,
  stream: boolean,
): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: TEST_AUTHORIZATION,
    },
    body: JSON.stringify({
      model: "mock-chat",
      messages: [{ role: "user", content: "Hello" }],
      ...(stream
        ? { stream: true, stream_options: { include_usage: true } }
        : {}),
    }),
    signal: AbortSignal.timeout(2_000),
  });
}

async function stopChild(child: LiveChild): Promise<ChildResult> {
  child.process.kill("SIGTERM");
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      child.exit,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Child did not exit after SIGTERM")),
          5_000,
        );
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    if (child.process.exitCode === null && child.process.signalCode === null) {
      child.process.kill("SIGKILL");
    }
  }
}

test("an unopenable telemetry path fails safely before opening a listener", async () => {
  const port = await unusedPort();
  const secretPath = "/nonexistent-dir-sentinel-98765/usage.jsonl";
  const result = await runProductionServer({
    HOST: "127.0.0.1",
    PORT: String(port),
    SHUTDOWN_GRACE_MS: "100",
    TENANT_KEYS: TEST_TENANT_KEYS,
    USAGE_TELEMETRY_FILE: secretPath,
  });

  expect(result.code).toBe(1);
  expect(result.signal).toBeNull();
  expect(result.stdout).toBe("");
  expect(result.stderr.trim()).toBe(
    "Invalid runtime configuration: USAGE_TELEMETRY_FILE",
  );
  expect(result.stderr).not.toContain("nonexistent-dir-sentinel-98765");
  expect(result.stderr).not.toContain("usage.jsonl");
  await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
});

test("an empty telemetry path fails as a runtime variable before the listener", async () => {
  const port = await unusedPort();
  const result = await runProductionServer({
    HOST: "127.0.0.1",
    PORT: String(port),
    SHUTDOWN_GRACE_MS: "100",
    TENANT_KEYS: TEST_TENANT_KEYS,
    USAGE_TELEMETRY_FILE: "   ",
  });

  expect(result.code).toBe(1);
  expect(result.signal).toBeNull();
  expect(result.stderr.trim()).toBe(
    "Invalid runtime configuration: USAGE_TELEMETRY_FILE",
  );
  await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
});

test("an enabled process opens the sink before the listener and closes it on failure", async () => {
  await withTempDir(async (directory) => {
    const telemetryFile = path.join(directory, "usage.jsonl");
    const occupyingServer = createServer((_request, response) => {
      response.end("occupied");
    });
    const port = await listen(occupyingServer);

    try {
      const error = await startServer({
        HOST: "127.0.0.1",
        PORT: String(port),
        SHUTDOWN_GRACE_MS: "500",
        TENANT_KEYS: TEST_TENANT_KEYS,
        USAGE_TELEMETRY_FILE: telemetryFile,
      }).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(telemetryFile);
      // The sink was created before the listen attempt, then closed by the
      // failed-startup path, leaving an empty, reusable file.
      expect(await fs.readFile(telemetryFile, "utf8")).toBe("");
      const sink = await openUsageTelemetryFileSink(telemetryFile);
      await sink.write(['{"probe":true}']);
      await sink.close();
      expect(await fs.readFile(telemetryFile, "utf8")).toBe('{"probe":true}\n');
    } finally {
      await close(occupyingServer);
    }
  });
});

test("telemetry is absent when unconfigured and requests still complete", async () => {
  await withTempDir(async (directory) => {
    const port = await unusedPort();
    const child = spawnTelemetryServer(port, undefined);

    try {
      await waitForHealth(port, child);
      const response = await postCompletion(port, false);
      expect(response.status).toBe(200);
      await response.text();

      const exit = await stopChild(child);
      expect(exit).toMatchObject({ code: 0, signal: null });
      expect(child.stdout()).toBe("");
      expect(child.stderr()).toBe("");
      expect(await fs.readdir(directory)).toEqual([]);
    } finally {
      if (
        child.process.exitCode === null &&
        child.process.signalCode === null
      ) {
        child.process.kill("SIGKILL");
        await child.exit.catch(() => undefined);
      }
    }
  });
});

test("an enabled process writes one JSON line per completed generation and one close summary", async () => {
  await withTempDir(async (directory) => {
    const telemetryFile = path.join(directory, "usage.jsonl");
    const port = await unusedPort();
    const child = spawnTelemetryServer(port, telemetryFile);

    try {
      await waitForHealth(port, child);

      const json = await postCompletion(port, false);
      expect(json.status).toBe(200);
      expect((await json.json()) as { object: string }).toMatchObject({
        object: "chat.completion",
      });

      const stream = await postCompletion(port, true);
      expect(stream.status).toBe(200);
      const frames = (await stream.text()).split("\n\n").filter(Boolean);
      expect(frames.at(-1)).toBe("data: [DONE]");

      const exit = await stopChild(child);
      expect(exit).toMatchObject({ code: 0, signal: null });
      expect(child.stdout()).toBe("");
      expect(child.stderr().trim()).toBe(
        "Usage telemetry closed: enqueued=2 delivered=2 dropped=0 failed=0",
      );

      const raw = await fs.readFile(telemetryFile, "utf8");
      const lines = raw.split("\n").filter((line) => line.length > 0);
      expect(lines).toHaveLength(2);
      const events = lines.map(
        (line) => JSON.parse(line) as Record<string, unknown>,
      );
      expect(events[0]).toMatchObject({
        version: 1,
        type: "usage",
        tenantId: "test-tenant",
        keyId: "test-key",
        deploymentId: "mock-chat-deployment",
        stream: false,
      });
      expect(events[1]).toMatchObject({ stream: true });
      expect(events[1]?.usage).toEqual({
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
      });
      expect(events[1]?.cost).toEqual({
        currency: "USD",
        unit: "micros",
        totalMicros: 0,
      });
      expect((await fs.stat(telemetryFile)).mode & 0o777).toBe(0o600);
      expect(raw).not.toContain("Hello");
    } finally {
      if (
        child.process.exitCode === null &&
        child.process.signalCode === null
      ) {
        child.process.kill("SIGKILL");
        await child.exit.catch(() => undefined);
      }
    }
  });
}, 20_000);
