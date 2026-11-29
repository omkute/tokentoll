import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { createTokenAccountingRecord } from "../src/domain/token-accounting.js";
import type { TokenAccountingRecord } from "../src/domain/token-accounting.js";
import {
  createUsageTelemetryEvent,
  createUsageTelemetryPipeline,
  UsageTelemetryCapacityError,
  USAGE_TELEMETRY_BATCH_SIZE,
  USAGE_TELEMETRY_FLUSH_INTERVAL_MS,
  USAGE_TELEMETRY_QUEUE_CAPACITY,
  type UsageTelemetryScheduler,
  type UsageTelemetrySink,
  type UsageTelemetrySnapshot,
} from "../src/domain/usage-telemetry.js";

const usage = {
  inputTokens: 4,
  outputTokens: 2,
  cacheReadTokens: 1,
};

function record(
  overrides: {
    readonly tenantId?: string;
    readonly keyId?: string;
    readonly teamId?: string;
    readonly deploymentId?: string;
    readonly stream?: boolean;
    readonly withUsage?: boolean;
    readonly costMicros?: number;
  } = {},
): TokenAccountingRecord {
  return createTokenAccountingRecord({
    tenantId: overrides.tenantId ?? "tenant",
    keyId: overrides.keyId ?? "key",
    ...(overrides.teamId !== undefined ? { teamId: overrides.teamId } : {}),
    deploymentId: overrides.deploymentId ?? "deployment",
    stream: overrides.stream ?? false,
    ...(overrides.withUsage === false ? {} : { usage }),
    ...(overrides.costMicros !== undefined
      ? {
          cost: {
            currency: "USD",
            unit: "micros" as const,
            totalMicros: overrides.costMicros,
          },
        }
      : {}),
  });
}

interface ScheduledTimer {
  readonly callback: () => void;
  readonly delayMs: number;
  readonly handle: object;
}

class FakeScheduler implements UsageTelemetryScheduler {
  readonly timers: ScheduledTimer[] = [];

  schedule(callback: () => void, delayMs: number): unknown {
    const handle = {};
    this.timers.push({ callback, delayMs, handle });
    return handle;
  }

  cancel(handle: unknown): void {
    const index = this.timers.findIndex((timer) => timer.handle === handle);
    if (index >= 0) this.timers.splice(index, 1);
  }

  fireNext(): void {
    const timer = this.timers.shift();
    timer?.callback();
  }
}

interface RecordingSink extends UsageTelemetrySink {
  readonly batches: string[][];
  readonly calls: string[];
  closeCount: number;
}

function recordingSink(
  onWrite?: (batch: readonly string[]) => Promise<void>,
): RecordingSink {
  const batches: string[][] = [];
  const calls: string[] = [];
  const sink: RecordingSink = {
    batches,
    calls,
    closeCount: 0,
    async write(batch) {
      calls.push("write");
      if (onWrite !== undefined) await onWrite(batch);
      batches.push([...batch]);
    },
    async close() {
      calls.push("close");
      sink.closeCount++;
    },
  };
  return sink;
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

function parseBatches(
  batches: readonly string[][],
): Array<Record<string, unknown>> {
  return batches
    .flat()
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("usage telemetry event", () => {
  test("has the fixed envelope plus only approved accounting fields", () => {
    const event = createUsageTelemetryEvent(
      record({ teamId: "team", costMicros: 600 }),
    );

    expect(Object.keys(event)).toEqual([
      "version",
      "type",
      "tenantId",
      "keyId",
      "teamId",
      "deploymentId",
      "stream",
      "usage",
      "cost",
    ]);
    expect(event.version).toBe(1);
    expect(event.type).toBe("usage");
    expect(event.tenantId).toBe("tenant");
    expect(event.keyId).toBe("key");
    expect(event.teamId).toBe("team");
    expect(event.deploymentId).toBe("deployment");
    expect(event.stream).toBe(false);
    expect(event.usage).toEqual(usage);
    expect(event.cost).toEqual({
      currency: "USD",
      unit: "micros",
      totalMicros: 600,
    });
  });

  test("is frozen with frozen nested values and no extra data", () => {
    const event = createUsageTelemetryEvent(record({ costMicros: 0 }));

    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.usage)).toBe(true);
    expect(Object.isFrozen(event.cost)).toBe(true);
    expect(JSON.parse(JSON.stringify(event))).toEqual({
      version: 1,
      type: "usage",
      tenantId: "tenant",
      keyId: "key",
      deploymentId: "deployment",
      stream: false,
      usage,
      cost: { currency: "USD", unit: "micros", totalMicros: 0 },
    });
  });

  test("keeps absent optional fields absent instead of defaulting them", () => {
    const event = createUsageTelemetryEvent(record({ withUsage: false }));

    expect(Object.keys(event)).toEqual([
      "version",
      "type",
      "tenantId",
      "keyId",
      "deploymentId",
      "stream",
    ]);
    expect("teamId" in event).toBe(false);
    expect("usage" in event).toBe(false);
    expect("cost" in event).toBe(false);
  });

  test("copies a present zero cost and a stream flag verbatim", () => {
    const event = createUsageTelemetryEvent(
      record({ stream: true, costMicros: 0 }),
    );

    expect(event.stream).toBe(true);
    expect(event.cost?.totalMicros).toBe(0);
  });
});

describe("bounded queue and batching", () => {
  test("threshold flush writes one batch of 64 without waiting for the interval", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const pipeline = createUsageTelemetryPipeline({ sink, scheduler });

    for (let index = 0; index < USAGE_TELEMETRY_BATCH_SIZE; index++) {
      pipeline.enqueue(record({ keyId: `key-${index}` }));
    }

    // Enqueue itself performs no write.
    expect(sink.calls).toEqual([]);
    await settle();

    expect(sink.batches).toHaveLength(1);
    expect(sink.batches[0]).toHaveLength(USAGE_TELEMETRY_BATCH_SIZE);
    expect(scheduler.timers).toHaveLength(0);
    expect(pipeline.snapshot()).toEqual({
      enqueued: USAGE_TELEMETRY_BATCH_SIZE,
      delivered: USAGE_TELEMETRY_BATCH_SIZE,
      dropped: 0,
      failed: 0,
      queued: 0,
    });
  });

  test("interval flush writes pending events after 250 ms", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const pipeline = createUsageTelemetryPipeline({ sink, scheduler });

    pipeline.enqueue(record({ keyId: "first" }));
    pipeline.enqueue(record({ keyId: "second" }));

    expect(scheduler.timers).toHaveLength(1);
    expect(scheduler.timers[0]?.delayMs).toBe(
      USAGE_TELEMETRY_FLUSH_INTERVAL_MS,
    );
    expect(sink.calls).toEqual([]);

    scheduler.fireNext();
    await settle();

    expect(sink.batches).toHaveLength(1);
    expect(parseBatches(sink.batches).map((event) => event.keyId)).toEqual([
      "first",
      "second",
    ]);
    expect(scheduler.timers).toHaveLength(0);
  });

  test("never exceeds 64 events per write and preserves order across batches", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const pipeline = createUsageTelemetryPipeline({ sink, scheduler });

    for (let index = 0; index < 150; index++) {
      pipeline.enqueue(record({ keyId: `key-${index}` }));
    }
    await settle();

    expect(sink.batches.map((batch) => batch.length)).toEqual([64, 64]);
    expect(scheduler.timers).toHaveLength(1);

    scheduler.fireNext();
    await settle();

    expect(sink.batches.map((batch) => batch.length)).toEqual([64, 64, 22]);
    for (const batch of sink.batches) {
      expect(batch.length).toBeLessThanOrEqual(USAGE_TELEMETRY_BATCH_SIZE);
    }
    expect(parseBatches(sink.batches).map((event) => event.keyId)).toEqual(
      Array.from({ length: 150 }, (_value, index) => `key-${index}`),
    );
  });

  test("holds no flush timer while the queue is empty", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const pipeline = createUsageTelemetryPipeline({ sink, scheduler });

    pipeline.enqueue(record());
    expect(scheduler.timers).toHaveLength(1);

    scheduler.fireNext();
    await settle();

    expect(scheduler.timers).toHaveLength(0);
    expect(pipeline.snapshot().queued).toBe(0);
  });
});

describe("overload and sink failure policy", () => {
  test("a full queue drops the newest event at the 1024 boundary", async () => {
    const scheduler = new FakeScheduler();
    let releaseWrite: (() => void) | undefined;
    const sink = recordingSink(
      () =>
        new Promise<void>((resolve) => {
          releaseWrite = resolve;
        }),
    );
    const pipeline = createUsageTelemetryPipeline({ sink, scheduler });

    for (let index = 0; index <= USAGE_TELEMETRY_QUEUE_CAPACITY; index++) {
      pipeline.enqueue(record({ keyId: `key-${index}` }));
    }

    expect(pipeline.snapshot().enqueued).toBe(
      USAGE_TELEMETRY_QUEUE_CAPACITY + 1,
    );
    expect(pipeline.snapshot().dropped).toBe(1);
    expect(pipeline.snapshot().queued).toBe(USAGE_TELEMETRY_QUEUE_CAPACITY);

    await settle();
    expect(pipeline.snapshot().queued).toBe(
      USAGE_TELEMETRY_QUEUE_CAPACITY - USAGE_TELEMETRY_BATCH_SIZE,
    );

    releaseWrite?.();
    await settle();
  });

  test("an oversized serialized event is dropped and never written", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const pipeline = createUsageTelemetryPipeline({ sink, scheduler });

    pipeline.enqueue(record({ tenantId: "t".repeat(9 * 1024) }));
    scheduler.fireNext();
    await settle();

    expect(sink.batches).toHaveLength(0);
    expect(pipeline.snapshot()).toEqual({
      enqueued: 1,
      delivered: 0,
      dropped: 1,
      failed: 0,
      queued: 0,
    });
  });

  test("a rejected write is counted once per event, logged once, and not retried", async () => {
    const scheduler = new FakeScheduler();
    const diagnostics: string[] = [];
    let failNext = true;
    const sink = recordingSink(async () => {
      if (failNext) {
        failNext = false;
        throw new Error("SECRET-DISK-FAILURE");
      }
    });
    const pipeline = createUsageTelemetryPipeline({
      sink,
      scheduler,
      diagnostic: (message) => diagnostics.push(message),
    });

    pipeline.enqueue(record());
    pipeline.enqueue(record());
    pipeline.enqueue(record());
    scheduler.fireNext();
    await settle();

    expect(pipeline.snapshot()).toEqual({
      enqueued: 3,
      delivered: 0,
      dropped: 0,
      failed: 3,
      queued: 0,
    });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toBe(
      "Usage telemetry discarded 3 event(s) after a sink failure",
    );
    expect(sink.batches).toHaveLength(0);

    pipeline.enqueue(record({ keyId: "later" }));
    scheduler.fireNext();
    await settle();

    expect(sink.batches).toHaveLength(1);
    expect(sink.batches[0]).toHaveLength(1);
    expect(pipeline.snapshot().delivered).toBe(1);
    expect(pipeline.snapshot().failed).toBe(3);
    expect(diagnostics).toHaveLength(1);
  });

  test("a sink capacity rejection is counted as dropped, not failed", async () => {
    const scheduler = new FakeScheduler();
    const diagnostics: string[] = [];
    const sink = recordingSink(async () => {
      throw new UsageTelemetryCapacityError();
    });
    const pipeline = createUsageTelemetryPipeline({
      sink,
      scheduler,
      diagnostic: (message) => diagnostics.push(message),
    });

    pipeline.enqueue(record());
    pipeline.enqueue(record());
    scheduler.fireNext();
    await settle();

    expect(pipeline.snapshot().dropped).toBe(2);
    expect(pipeline.snapshot().failed).toBe(0);
    expect(diagnostics).toHaveLength(0);
  });
});

describe("reconciliation counters", () => {
  test("advance exactly and return a frozen numeric snapshot", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const pipeline = createUsageTelemetryPipeline({ sink, scheduler });

    pipeline.enqueue(record());
    pipeline.enqueue(record());
    expect(pipeline.snapshot()).toEqual({
      enqueued: 2,
      delivered: 0,
      dropped: 0,
      failed: 0,
      queued: 2,
    });

    scheduler.fireNext();
    await settle();

    const snapshot = pipeline.snapshot();
    expect(snapshot).toEqual({
      enqueued: 2,
      delivered: 2,
      dropped: 0,
      failed: 0,
      queued: 0,
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.keys(snapshot)).toEqual([
      "enqueued",
      "delivered",
      "dropped",
      "failed",
      "queued",
    ]);
  });

  test("diagnostics and snapshots contain counts only, never identifiers or amounts", async () => {
    const scheduler = new FakeScheduler();
    const diagnostics: string[] = [];
    const tenantSentinel = "TENANT-SECRET-SENTINEL";
    const sink = recordingSink(async () => {
      throw new Error("boom");
    });
    const pipeline = createUsageTelemetryPipeline({
      sink,
      scheduler,
      diagnostic: (message) => diagnostics.push(message),
    });

    pipeline.enqueue(
      record({
        tenantId: tenantSentinel,
        keyId: "KEY-SECRET",
        costMicros: 424242,
      }),
    );
    scheduler.fireNext();
    await settle();
    await pipeline.close();

    const exposed = JSON.stringify({
      diagnostics,
      snapshot: pipeline.snapshot() satisfies UsageTelemetrySnapshot,
    });
    expect(exposed).not.toContain(tenantSentinel);
    expect(exposed).not.toContain("KEY-SECRET");
    expect(exposed).not.toContain("424242");
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]).toMatch(/^Usage telemetry discarded 1 event\(s\)/);
    expect(diagnostics[1]).toBe(
      "Usage telemetry closed: enqueued=1 delivered=0 dropped=0 failed=1",
    );
  });
});

describe("shutdown drain and sink close", () => {
  test("drains the bounded queue, cancels the timer, and closes once", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const diagnostics: string[] = [];
    const pipeline = createUsageTelemetryPipeline({
      sink,
      scheduler,
      diagnostic: (message) => diagnostics.push(message),
    });

    for (let index = 0; index < 5; index++) {
      pipeline.enqueue(record({ keyId: `key-${index}` }));
    }
    expect(scheduler.timers).toHaveLength(1);

    await pipeline.close();

    expect(scheduler.timers).toHaveLength(0);
    expect(sink.calls).toEqual(["write", "close"]);
    expect(sink.closeCount).toBe(1);
    expect(parseBatches(sink.batches).map((event) => event.keyId)).toEqual([
      "key-0",
      "key-1",
      "key-2",
      "key-3",
      "key-4",
    ]);
    expect(pipeline.snapshot().delivered).toBe(5);
    expect(diagnostics).toEqual([
      "Usage telemetry closed: enqueued=5 delivered=5 dropped=0 failed=0",
    ]);
  });

  test("is idempotent and rejects late events as dropped", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const diagnostics: string[] = [];
    const pipeline = createUsageTelemetryPipeline({
      sink,
      scheduler,
      diagnostic: (message) => diagnostics.push(message),
    });

    const first = pipeline.close();
    const second = pipeline.close();
    expect(first).toBe(second);
    await first;

    pipeline.enqueue(record());

    expect(pipeline.snapshot()).toEqual({
      enqueued: 1,
      delivered: 0,
      dropped: 1,
      failed: 0,
      queued: 0,
    });
    expect(sink.closeCount).toBe(1);
    expect(sink.calls).toEqual(["close"]);
    expect(diagnostics).toHaveLength(1);
  });

  test("bounds the drain to at most 16 writes for a full queue", async () => {
    const scheduler = new FakeScheduler();
    const sink = recordingSink();
    const pipeline = createUsageTelemetryPipeline({
      sink,
      scheduler,
      diagnostic: () => undefined,
    });

    for (let index = 0; index < USAGE_TELEMETRY_QUEUE_CAPACITY; index++) {
      pipeline.enqueue(record());
    }
    await pipeline.close();

    expect(sink.batches).toHaveLength(
      USAGE_TELEMETRY_QUEUE_CAPACITY / USAGE_TELEMETRY_BATCH_SIZE,
    );
    expect(sink.batches).toHaveLength(16);
    expect(pipeline.snapshot().delivered).toBe(USAGE_TELEMETRY_QUEUE_CAPACITY);
  });
});

describe("dependencies", () => {
  test("adds no package dependency and the telemetry modules import only built-ins or local modules", async () => {
    const packageJson = JSON.parse(
      await fs.readFile(
        fileURLToPath(new URL("../package.json", import.meta.url)),
        "utf8",
      ),
    ) as { dependencies: Record<string, string> };

    expect(Object.keys(packageJson.dependencies)).toEqual(["fastify"]);

    const sources = await Promise.all(
      ["usage-telemetry.ts", "usage-telemetry-file-sink.ts"].map((name) =>
        fs.readFile(
          fileURLToPath(new URL(`../src/domain/${name}`, import.meta.url)),
          "utf8",
        ),
      ),
    );
    for (const source of sources) {
      const specifiers = [...source.matchAll(/from\s+"([^"]+)"/g)].map(
        (match) => match[1] as string,
      );
      expect(specifiers.length).toBeGreaterThan(0);
      for (const specifier of specifiers) {
        expect(
          specifier.startsWith("node:") || specifier.startsWith("./"),
        ).toBe(true);
      }
      expect(source).not.toContain("node:net");
      expect(source).not.toContain("node:http");
      expect(source).not.toContain("worker_threads");
      expect(source).not.toContain("new Worker");
      expect(source).not.toContain("fetch(");
    }
  });
});
