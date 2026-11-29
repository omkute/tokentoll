import type { TokenCost } from "./deployment-pricing.js";
import type { NormalizedUsage } from "./provider-contracts.js";
import type { TokenAccountingRecord } from "./token-accounting.js";

/**
 * A completed accounting record is the sole source of telemetry events. The
 * event copies the record's approved fields and adds only the fixed envelope.
 */
export interface UsageTelemetryEvent {
  readonly version: 1;
  readonly type: "usage";
  readonly tenantId: string;
  readonly keyId: string;
  readonly teamId?: string;
  readonly deploymentId: string;
  readonly stream: boolean;
  readonly usage?: NormalizedUsage;
  readonly cost?: TokenCost;
}

export const USAGE_TELEMETRY_QUEUE_CAPACITY = 1024;
export const USAGE_TELEMETRY_BATCH_SIZE = 64;
export const USAGE_TELEMETRY_FLUSH_INTERVAL_MS = 250;
export const USAGE_TELEMETRY_MAX_EVENT_BYTES = 8 * 1024;
export const USAGE_TELEMETRY_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const USAGE_TELEMETRY_MAX_DRAIN_WRITES = 16;

/**
 * Builds a frozen event from a completed record. Values, including optional
 * usage and cost, are copied verbatim; nothing is recomputed or defaulted.
 */
export function createUsageTelemetryEvent(
  record: TokenAccountingRecord,
): UsageTelemetryEvent {
  const usage =
    record.usage === undefined
      ? undefined
      : Object.freeze({
          inputTokens: record.usage.inputTokens,
          outputTokens: record.usage.outputTokens,
          cacheReadTokens: record.usage.cacheReadTokens,
        });

  const cost =
    record.cost === undefined
      ? undefined
      : Object.freeze({
          currency: record.cost.currency,
          unit: record.cost.unit,
          totalMicros: record.cost.totalMicros,
        });

  return Object.freeze({
    version: 1 as const,
    type: "usage" as const,
    tenantId: record.tenantId,
    keyId: record.keyId,
    ...(record.teamId !== undefined ? { teamId: record.teamId } : {}),
    deploymentId: record.deploymentId,
    stream: record.stream,
    ...(usage !== undefined ? { usage } : {}),
    ...(cost !== undefined ? { cost } : {}),
  });
}

/**
 * The narrow delivery seam: one batched append and one idempotent close. Each
 * entry is one serialized event without a trailing newline.
 */
export interface UsageTelemetrySink {
  write(events: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

/**
 * Signals that a sink refused an entire batch because writing it would exceed
 * the sink's size bound. The pipeline counts those events as dropped, not
 * failed, and does not retry them.
 */
export class UsageTelemetryCapacityError extends Error {
  constructor() {
    super("Usage telemetry sink refused a batch at its size limit");
    this.name = "UsageTelemetryCapacityError";
  }
}

export interface UsageTelemetryScheduler {
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(handle: unknown): void;
}

export interface UsageTelemetrySnapshot {
  readonly enqueued: number;
  readonly delivered: number;
  readonly dropped: number;
  readonly failed: number;
  readonly queued: number;
}

export interface UsageTelemetryPipeline {
  /**
   * Copies a completed record into one event and appends it to the bounded
   * queue. Performs no I/O, never awaits, and never throws.
   */
  enqueue(record: TokenAccountingRecord): void;
  /** Frozen numeric counters only. Never includes identifiers or amounts. */
  snapshot(): UsageTelemetrySnapshot;
  /**
   * Stops accepting events, cancels the flush timer, drains the bounded queue,
   * closes the sink, and emits one count-only summary. Idempotent.
   */
  close(): Promise<void>;
}

export interface CreateUsageTelemetryPipelineOptions {
  readonly sink: UsageTelemetrySink;
  readonly scheduler?: UsageTelemetryScheduler;
  /** Receives fixed count-only diagnostics. Defaults to `console.error`. */
  readonly diagnostic?: (message: string) => void;
}

const defaultScheduler: UsageTelemetryScheduler = {
  schedule(callback, delayMs) {
    const handle = setTimeout(callback, delayMs);
    handle.unref();
    return handle;
  },
  cancel(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

function defaultDiagnostic(message: string): void {
  console.error(message);
}

/**
 * Creates the bounded, at-most-once usage telemetry pipeline.
 *
 * The queue is a fixed-capacity ring buffer. Events are serialized and written
 * only by the single in-flight flush, triggered by the batch threshold through
 * a microtask or by the unref'd interval timer. A full queue drops the newest
 * event; a failed batch is counted and discarded; a batch over the sink's size
 * bound is dropped whole and counted. Nothing is retried or replayed.
 */
export function createUsageTelemetryPipeline(
  options: CreateUsageTelemetryPipelineOptions,
): UsageTelemetryPipeline {
  const { sink } = options;
  const scheduler = options.scheduler ?? defaultScheduler;
  const diagnostic = options.diagnostic ?? defaultDiagnostic;

  const queue: Array<UsageTelemetryEvent | undefined> = new Array(
    USAGE_TELEMETRY_QUEUE_CAPACITY,
  ).fill(undefined);
  let head = 0;
  let queued = 0;

  let enqueued = 0;
  let delivered = 0;
  let dropped = 0;
  let failed = 0;

  let closed = false;
  let closePromise: Promise<void> | undefined;
  let inFlight: Promise<void> | undefined;
  let flushRequested = false;
  let flushTimerArmed = false;
  let flushTimer: unknown;

  function armFlushTimer(): void {
    if (flushTimerArmed || closed || queued === 0) return;
    flushTimerArmed = true;
    try {
      flushTimer = scheduler.schedule(
        onFlushTimer,
        USAGE_TELEMETRY_FLUSH_INTERVAL_MS,
      );
    } catch {
      // A scheduler failure must not escape into the request path.
      flushTimerArmed = false;
      flushTimer = undefined;
    }
  }

  function report(message: string): void {
    try {
      diagnostic(message);
    } catch {
      // Diagnostics are best-effort and cannot alter delivery or shutdown.
    }
  }

  function disarmFlushTimer(): void {
    if (!flushTimerArmed) return;
    flushTimerArmed = false;
    const handle = flushTimer;
    flushTimer = undefined;
    try {
      scheduler.cancel(handle);
    } catch {
      // A scheduler failure must not escape into the request path.
    }
  }

  function onFlushTimer(): void {
    flushTimerArmed = false;
    flushTimer = undefined;
    void flushOnce();
  }

  function requestFlush(): void {
    if (flushRequested || closed) return;
    flushRequested = true;
    queueMicrotask(() => {
      flushRequested = false;
      if (closed) return;
      void flushOnce();
    });
  }

  function takeBatch(): string[] {
    const batch: string[] = [];
    while (batch.length < USAGE_TELEMETRY_BATCH_SIZE && queued > 0) {
      const event = queue[head];
      queue[head] = undefined;
      head = (head + 1) % USAGE_TELEMETRY_QUEUE_CAPACITY;
      queued--;
      if (event === undefined) continue;

      let serialized: string;
      try {
        serialized = JSON.stringify(event);
      } catch {
        dropped++;
        continue;
      }
      if (
        Buffer.byteLength(serialized, "utf8") > USAGE_TELEMETRY_MAX_EVENT_BYTES
      ) {
        dropped++;
        continue;
      }
      batch.push(serialized);
    }
    return batch;
  }

  function flushOnce(): Promise<void> {
    if (inFlight !== undefined) return inFlight;

    const batch = takeBatch();
    if (batch.length === 0) {
      if (queued === 0) disarmFlushTimer();
      return Promise.resolve();
    }
    disarmFlushTimer();

    // Deferring the first step to a microtask keeps the sink call off the
    // synchronous stack that triggered the flush (the request path) and lets
    // `inFlight` be assigned before the sink can throw or resolve.
    const pending = Promise.resolve().then(async () => {
      try {
        await sink.write(batch);
        delivered += batch.length;
      } catch (error) {
        if (error instanceof UsageTelemetryCapacityError) {
          dropped += batch.length;
        } else {
          failed += batch.length;
          report(
            `Usage telemetry discarded ${batch.length} event(s) after a sink failure`,
          );
        }
      } finally {
        inFlight = undefined;
        if (!closed && queued > 0) {
          if (queued >= USAGE_TELEMETRY_BATCH_SIZE) requestFlush();
          else armFlushTimer();
        }
      }
    });
    inFlight = pending;
    return pending;
  }

  function enqueue(record: TokenAccountingRecord): void {
    enqueued++;
    if (closed) {
      dropped++;
      return;
    }

    let event: UsageTelemetryEvent;
    try {
      event = createUsageTelemetryEvent(record);
    } catch {
      dropped++;
      return;
    }

    if (queued >= USAGE_TELEMETRY_QUEUE_CAPACITY) {
      dropped++;
      return;
    }

    queue[(head + queued) % USAGE_TELEMETRY_QUEUE_CAPACITY] = event;
    queued++;

    if (queued >= USAGE_TELEMETRY_BATCH_SIZE) requestFlush();
    else armFlushTimer();
  }

  function snapshot(): UsageTelemetrySnapshot {
    return Object.freeze({
      enqueued,
      delivered,
      dropped,
      failed,
      queued,
    });
  }

  function close(): Promise<void> {
    if (closePromise !== undefined) return closePromise;

    closed = true;
    disarmFlushTimer();
    closePromise = (async () => {
      let writes = 0;
      while (
        (queued > 0 || inFlight !== undefined) &&
        writes < USAGE_TELEMETRY_MAX_DRAIN_WRITES
      ) {
        if (inFlight !== undefined) {
          await inFlight;
          continue;
        }
        await flushOnce();
        writes++;
      }
      await sink.close();
      report(
        `Usage telemetry closed: enqueued=${enqueued} delivered=${delivered} dropped=${dropped} failed=${failed}`,
      );
    })();
    return closePromise;
  }

  return { enqueue, snapshot, close };
}
