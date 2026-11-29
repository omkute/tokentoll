import { randomBytes } from "node:crypto";
import type { GatewayStore } from "../db/client.js";
import type { RequestLogRecord } from "../db/types.js";
import type { OtelExporter } from "./otel.js";

export type LogListener = (log: RequestLogRecord) => void;

export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceparent: string;
}

/**
 * Extracts or creates a W3C traceparent context for request correlation.
 */
export function resolveTraceContext(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): TraceContext {
  const rawParent = headers.traceparent;
  const parentStr = Array.isArray(rawParent) ? rawParent[0] : rawParent;
  const match = parentStr
    ? /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/i.exec(parentStr.trim())
    : null;

  const traceId = match?.[1]?.toLowerCase() ?? randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  return {
    traceId,
    spanId,
    traceparent: `00-${traceId}-${spanId}-01`,
  };
}

/**
 * Bounded async telemetry pipeline that keeps SQLite writes off the hot path
 * and streams live events to WebSocket subscribers.
 */
export class TelemetryPipeline {
  private readonly queue: RequestLogRecord[] = [];
  private readonly listeners = new Set<LogListener>();
  private readonly otelExporter: OtelExporter | null;
  private readonly maxQueueSize: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private dropped = 0;

  constructor(
    private readonly store: GatewayStore,
    otelExporterOrMaxQueue?: OtelExporter | number | null,
    maxQueueOrInterval?: number,
    flushIntervalMs = 200,
  ) {
    if (typeof otelExporterOrMaxQueue === "number") {
      this.otelExporter = null;
      this.maxQueueSize = otelExporterOrMaxQueue;
      const interval = maxQueueOrInterval ?? flushIntervalMs;
      this.timer = setInterval(() => {
        this.flush();
      }, interval);
    } else {
      this.otelExporter = otelExporterOrMaxQueue ?? null;
      this.maxQueueSize = maxQueueOrInterval ?? 10_000;
      this.timer = setInterval(() => {
        this.flush();
      }, flushIntervalMs);
    }
    this.timer.unref?.();
  }

  enqueue(log: RequestLogRecord): void {
    for (const listener of this.listeners) {
      try {
        listener(log);
      } catch {
        // Isolate broken subscribers
      }
    }
    if (this.queue.length >= this.maxQueueSize) {
      this.dropped += 1;
      return;
    }
    this.queue.push(log);
    if (this.queue.length >= 250) {
      this.flush();
    }
  }

  flush(): number {
    if (this.queue.length === 0) {
      return 0;
    }
    const batch = this.queue.splice(0, this.queue.length);
    void Promise.resolve(this.store.insertRequestLogsBatch(batch)).catch(
      () => {},
    );
    if (this.otelExporter) {
      void this.otelExporter.exportBatch(batch).catch(() => {});
    }
    return batch.length;
  }

  async flushAsync(): Promise<number> {
    if (this.queue.length === 0) {
      return 0;
    }
    const batch = this.queue.splice(0, this.queue.length);
    await this.store.insertRequestLogsBatch(batch);
    if (this.otelExporter) {
      await this.otelExporter.exportBatch(batch);
    }
    return batch.length;
  }

  subscribe(listener: LogListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  stats(): { readonly queued: number; readonly dropped: number } {
    return {
      queued: this.queue.length,
      dropped: this.dropped,
    };
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.flush();
    this.otelExporter?.close();
    this.listeners.clear();
  }
}
