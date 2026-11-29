import { pathToFileURL } from "node:url";

import { createApp } from "./app.js";
import {
  loadRuntimeConfig,
  RuntimeConfigError,
  type RuntimeEnvironment,
} from "./config.js";
import {
  initializeTenantRegistry,
  TENANT_KEYS_FILE_VARIABLE,
  TENANT_KEYS_VARIABLE,
  TenantRegistryConfigError,
} from "./domain/tenant-identity.js";
import {
  initializeProviderCredentialStore,
  ProviderCredentialConfigError,
} from "./domain/provider-credentials.js";
import { openUsageTelemetryFileSink } from "./domain/usage-telemetry-file-sink.js";
import {
  createUsageTelemetryPipeline,
  type UsageTelemetryPipeline,
} from "./domain/usage-telemetry.js";

type ScheduleTimeout = (callback: () => void, delayMs: number) => unknown;
type CancelTimeout = (handle: unknown) => void;

export interface ShutdownOptions {
  readonly close: () => Promise<void>;
  readonly graceMs: number;
  readonly scheduleTimeout?: ScheduleTimeout;
  readonly cancelTimeout?: CancelTimeout;
}

export class ShutdownTimeoutError extends Error {
  constructor() {
    super("Graceful shutdown timed out");
    this.name = "ShutdownTimeoutError";
  }
}

export function createShutdownHandler({
  close,
  graceMs,
  scheduleTimeout = (callback, delayMs) => setTimeout(callback, delayMs),
  cancelTimeout = (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
}: ShutdownOptions): () => Promise<void> {
  let shutdownPromise: Promise<void> | undefined;

  return () => {
    shutdownPromise ??= closeWithinGracePeriod();
    return shutdownPromise;
  };

  async function closeWithinGracePeriod(): Promise<void> {
    let timeoutHandle: unknown;
    let timeoutScheduled = false;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = scheduleTimeout(() => {
        reject(new ShutdownTimeoutError());
      }, graceMs);
      timeoutScheduled = true;
    });

    try {
      await Promise.race([Promise.resolve().then(close), timeoutPromise]);
    } finally {
      if (timeoutScheduled) {
        cancelTimeout(timeoutHandle);
      }
    }
  }
}

export function createSignalHandler(
  shutdown: () => Promise<void>,
  onSuccess: () => void,
  onFailure: () => void,
): () => void {
  let signalReceived = false;

  return () => {
    if (signalReceived) {
      return;
    }
    signalReceived = true;
    void shutdown().then(onSuccess, onFailure);
  };
}

function installSignalHandlers(
  close: () => Promise<void>,
  graceMs: number,
): void {
  const shutdown = createShutdownHandler({ close, graceMs });

  const removeSignalHandlers = (): void => {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
  };

  const handleSignal = createSignalHandler(
    shutdown,
    () => {
      removeSignalHandlers();
      process.exitCode = 0;
    },
    () => {
      removeSignalHandlers();
      console.error("Service shutdown failed");
      process.exit(1);
    },
  );

  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);
}

/**
 * Opens the telemetry sink before any listener exists. A path that cannot be
 * opened fails startup with a `RuntimeConfigError` naming only the variable;
 * the path, contents, and accounting values never appear in the diagnostic.
 */
async function initializeUsageTelemetry(
  filePath: string,
): Promise<UsageTelemetryPipeline> {
  try {
    const sink = await openUsageTelemetryFileSink(filePath);
    return createUsageTelemetryPipeline({ sink });
  } catch {
    throw new RuntimeConfigError(["USAGE_TELEMETRY_FILE"]);
  }
}

export async function startServer(
  environment: RuntimeEnvironment = process.env,
): Promise<void> {
  const config = loadRuntimeConfig(environment);
  const tenantRegistry = await initializeTenantRegistry({
    tenantKeys: environment.TENANT_KEYS,
    tenantKeysFile: config.tenantKeysFile,
  });
  const credentialStore =
    config.providerCredentials === undefined
      ? undefined
      : await initializeProviderCredentialStore({
          filePath: config.providerCredentials.file,
          masterKeyRing: config.providerCredentials.masterKeyRing,
        });
  const usageTelemetry =
    config.usageTelemetryFile === undefined
      ? undefined
      : await initializeUsageTelemetry(config.usageTelemetryFile);

  let app: ReturnType<typeof createApp>;
  try {
    app = createApp({
      requestTimeoutMs: config.requestTimeoutMs,
      tenantRegistry,
      tenantRegistrySource:
        config.tenantKeysFile !== undefined
          ? TENANT_KEYS_FILE_VARIABLE
          : TENANT_KEYS_VARIABLE,
      ...(credentialStore !== undefined ? { credentialStore } : {}),
      ...(usageTelemetry !== undefined ? { usageTelemetry } : {}),
      ...(config.usageTelemetryFile !== undefined
        ? { usageTelemetryFile: config.usageTelemetryFile }
        : {}),
      resilience: config.resilience,
    });
  } catch (error) {
    await usageTelemetry?.close().catch(() => undefined);
    throw error;
  }

  try {
    await app.listen({
      host: config.host,
      port: config.port,
    });
    installSignalHandlers(() => app.close(), config.shutdownGraceMs);
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }
}

async function main(): Promise<void> {
  try {
    await startServer();
  } catch (error) {
    if (
      error instanceof RuntimeConfigError ||
      error instanceof TenantRegistryConfigError ||
      error instanceof ProviderCredentialConfigError
    ) {
      console.error(error.message);
    } else {
      console.error("Service startup failed");
    }

    process.exitCode = 1;
  }
}

const entrypoint = process.argv[1];
if (
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(entrypoint).href
) {
  void main();
}
