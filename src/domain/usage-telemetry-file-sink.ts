import * as fs from "node:fs/promises";

import {
  USAGE_TELEMETRY_MAX_FILE_BYTES,
  UsageTelemetryCapacityError,
  type UsageTelemetrySink,
} from "./usage-telemetry.js";

export interface OpenUsageTelemetryFileSinkOptions {
  /** Injected size bound for tests; production uses the fixed 64 MiB cap. */
  readonly maxBytes?: number;
}

class UsageTelemetrySinkClosedError extends Error {
  constructor() {
    super("Usage telemetry sink is closed");
    this.name = "UsageTelemetrySinkClosedError";
  }
}

/**
 * Reports an open, stat, or permission failure without the path, contents, or
 * the underlying exception, so startup diagnostics stay value-free.
 */
export class UsageTelemetrySinkOpenError extends Error {
  constructor() {
    super("Usage telemetry sink could not be opened");
    this.name = "UsageTelemetrySinkOpenError";
  }
}

/**
 * Opens the append-only JSON Lines telemetry sink.
 *
 * The file is created with mode `0600` and its mode is enforced on open, so a
 * pre-existing file never grants access to other users. The size bound counts
 * the file's current size, so a restart against a rotated or replaced file
 * resumes appending from its current size. `write` appends one joined payload
 * per batch; a batch that would exceed the bound is rejected whole and writes
 * nothing. Nothing is truncated, rotated, or deleted, and `close` is
 * idempotent.
 */
export async function openUsageTelemetryFileSink(
  filePath: string,
  options: OpenUsageTelemetryFileSinkOptions = {},
): Promise<UsageTelemetrySink> {
  const maxBytes = options.maxBytes ?? USAGE_TELEMETRY_MAX_FILE_BYTES;

  let opened: fs.FileHandle | undefined;
  let sizeBytes: number;
  try {
    opened = await fs.open(filePath, "a", 0o600);
    const stat = await opened.stat();
    if (!stat.isFile()) throw new UsageTelemetrySinkOpenError();
    await opened.chmod(0o600);
    sizeBytes = stat.size;
  } catch {
    await opened?.close().catch(() => undefined);
    throw new UsageTelemetrySinkOpenError();
  }

  let handle: fs.FileHandle | undefined = opened;
  let closePromise: Promise<void> | undefined;

  async function write(events: readonly string[]): Promise<void> {
    const current = handle;
    if (current === undefined) throw new UsageTelemetrySinkClosedError();
    if (events.length === 0) return;

    const payload = events.map((event) => `${event}\n`).join("");
    const bytes = Buffer.byteLength(payload, "utf8");
    if (sizeBytes + bytes > maxBytes) throw new UsageTelemetryCapacityError();

    await current.appendFile(payload, "utf8");
    sizeBytes += bytes;
  }

  function close(): Promise<void> {
    closePromise ??= (async () => {
      const current = handle;
      handle = undefined;
      if (current !== undefined) await current.close();
    })();
    return closePromise;
  }

  return { write, close };
}
