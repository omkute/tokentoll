import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { createTokenAccountingRecord } from "../src/domain/token-accounting.js";
import { openUsageTelemetryFileSink } from "../src/domain/usage-telemetry-file-sink.js";
import {
  createUsageTelemetryEvent,
  USAGE_TELEMETRY_MAX_FILE_BYTES,
  UsageTelemetryCapacityError,
} from "../src/domain/usage-telemetry.js";

async function withTempDir<T>(
  run: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "tokentoll-usage-telemetry-"),
  );
  try {
    return await run(directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function serializedEvent(overrides: { keyId?: string } = {}): string {
  return JSON.stringify(
    createUsageTelemetryEvent(
      createTokenAccountingRecord({
        tenantId: "tenant",
        keyId: overrides.keyId ?? "key",
        deploymentId: "deployment",
        stream: false,
        usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0 },
        cost: { currency: "USD", unit: "micros", totalMicros: 3 },
      }),
    ),
  );
}

async function appendLines(filePath: string): Promise<string[]> {
  const raw = await fs.readFile(filePath, "utf8");
  return raw.split("\n").filter((line) => line.length > 0);
}

describe("append-only sink delivery", () => {
  test("writes one JSON object per event line with owner-only permissions", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      const sink = await openUsageTelemetryFileSink(filePath);

      await sink.write([serializedEvent({ keyId: "first" })]);
      await sink.write([
        serializedEvent({ keyId: "second" }),
        serializedEvent({ keyId: "third" }),
      ]);
      await sink.close();

      const lines = await appendLines(filePath);
      expect(lines).toHaveLength(3);
      expect(
        lines.map((line) => (JSON.parse(line) as { keyId: string }).keyId),
      ).toEqual(["first", "second", "third"]);
      expect((await fs.stat(filePath)).mode & 0o777).toBe(0o600);
    });
  });

  test("enforces owner-only permissions on a pre-existing permissive file", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      await fs.writeFile(filePath, "", { mode: 0o644 });

      const sink = await openUsageTelemetryFileSink(filePath);
      await sink.write([serializedEvent()]);
      await sink.close();

      expect((await fs.stat(filePath)).mode & 0o777).toBe(0o600);
    });
  });

  test("appends from the current size of an existing file without truncating it", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      await fs.writeFile(filePath, '{"prior":true}\n');

      const sink = await openUsageTelemetryFileSink(filePath);
      await sink.write([serializedEvent()]);
      await sink.close();

      const lines = await appendLines(filePath);
      expect(lines).toHaveLength(2);
      expect(lines[0]).toBe('{"prior":true}');
    });
  });

  test("uses the fixed 64 MiB production cap by default", () => {
    expect(USAGE_TELEMETRY_MAX_FILE_BYTES).toBe(64 * 1024 * 1024);
  });
});

describe("sink file size bound", () => {
  test("rejects a batch that would exceed the cap whole with no partial line", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      const first = serializedEvent({ keyId: "fits" });
      const maxBytes = Buffer.byteLength(`${first}\n`, "utf8");
      const sink = await openUsageTelemetryFileSink(filePath, { maxBytes });

      await sink.write([first]);
      const before = await fs.readFile(filePath, "utf8");

      const oversized = serializedEvent({ keyId: "x".repeat(200) });
      await expect(sink.write([oversized])).rejects.toBeInstanceOf(
        UsageTelemetryCapacityError,
      );
      await sink.close();

      const after = await fs.readFile(filePath, "utf8");
      expect(after).toBe(before);
      expect(after).not.toContain("x".repeat(200));
      expect((await fs.stat(filePath)).size).toBe(maxBytes);
    });
  });

  test("a full file drops later batches without truncation, rotation, or deletion", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      const line = serializedEvent({ keyId: "only" });
      const bytes = Buffer.byteLength(`${line}\n`, "utf8");
      const sink = await openUsageTelemetryFileSink(filePath, {
        maxBytes: bytes,
      });

      await sink.write([line]);
      const before = await fs.readFile(filePath, "utf8");

      await expect(sink.write([line])).rejects.toBeInstanceOf(
        UsageTelemetryCapacityError,
      );
      await expect(sink.write([line])).rejects.toBeInstanceOf(
        UsageTelemetryCapacityError,
      );
      await sink.close();

      expect(await fs.readFile(filePath, "utf8")).toBe(before);
      expect(await fs.readdir(directory)).toEqual(["usage.jsonl"]);
      expect((await fs.stat(filePath)).size).toBe(bytes);
    });
  });

  test("a restart against a rotated file resumes appending from its current size", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      const line = serializedEvent({ keyId: "before-rotation" });
      const maxBytes = Buffer.byteLength(`${line}\n`, "utf8");
      const first = await openUsageTelemetryFileSink(filePath, { maxBytes });
      await first.write([line]);
      await first.close();

      const rotatedPath = `${filePath}.1`;
      await fs.rename(filePath, rotatedPath);

      const second = await openUsageTelemetryFileSink(filePath, { maxBytes });
      await second.write([serializedEvent({ keyId: "after-rotation" })]);
      await second.close();

      expect(
        (await appendLines(filePath)).map(
          (line) => (JSON.parse(line) as { keyId: string }).keyId,
        ),
      ).toEqual(["after-rotation"]);
      expect(await appendLines(rotatedPath)).toHaveLength(1);
    });
  });

  test("a restart honors the current size of a replaced file toward the cap", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      const line = serializedEvent();
      const bytes = Buffer.byteLength(`${line}\n`, "utf8");
      await fs.writeFile(filePath, `${line}\n`);

      const sink = await openUsageTelemetryFileSink(filePath, {
        maxBytes: bytes,
      });
      await expect(sink.write([line])).rejects.toBeInstanceOf(
        UsageTelemetryCapacityError,
      );
      await sink.close();

      expect(await appendLines(filePath)).toHaveLength(1);
    });
  });
});

describe("sink lifecycle", () => {
  test("closes once and treats later closes as no-ops", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      const sink = await openUsageTelemetryFileSink(filePath);
      await sink.write([serializedEvent()]);

      await sink.close();
      await sink.close();
      await sink.close();

      expect(await appendLines(filePath)).toHaveLength(1);
      expect(await fs.readdir(directory)).toEqual(["usage.jsonl"]);
    });
  });

  test("rejects a path that cannot be opened without disclosing it", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "missing", "usage.jsonl");
      const error = await openUsageTelemetryFileSink(filePath).catch(
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain("missing");
      expect((error as Error).message).not.toContain("usage.jsonl");
    });
  });
});

describe("telemetry secrecy and field allowlist", () => {
  test("a written event line contains only approved accounting fields", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      const sink = await openUsageTelemetryFileSink(filePath);
      await sink.write([serializedEvent()]);
      await sink.close();

      const [line] = await appendLines(filePath);
      expect(line).toBeDefined();
      const event = JSON.parse(line as string) as Record<string, unknown>;
      expect(Object.keys(event)).toEqual([
        "version",
        "type",
        "tenantId",
        "keyId",
        "deploymentId",
        "stream",
        "usage",
        "cost",
      ]);
      expect(
        Object.values(event).map((value) => JSON.stringify(value)),
      ).not.toContain("SECRET-SENTINEL");
    });
  });

  test("serialization carries no prompt, completion, credential, header, or body content", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "usage.jsonl");
      const event = createUsageTelemetryEvent(
        createTokenAccountingRecord({
          tenantId: "tenant",
          keyId: "key",
          deploymentId: "deployment",
          stream: false,
          usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0 },
          cost: { currency: "USD", unit: "micros", totalMicros: 3 },
        }),
      );
      const raw = JSON.stringify(event);

      for (const forbidden of [
        "PROMPT-SENTINEL",
        "COMPLETION-SENTINEL",
        "authorization",
        "Bearer",
        "apiKey",
        "secret",
        "messages",
      ]) {
        expect(raw).not.toContain(forbidden);
      }

      const sink = await openUsageTelemetryFileSink(filePath);
      await sink.write([raw]);
      await sink.close();
      const content = await fs.readFile(filePath, "utf8");
      expect(content.endsWith("\n")).toBe(true);
      expect(content.trimEnd().split("\n")).toHaveLength(1);
    });
  });
});
