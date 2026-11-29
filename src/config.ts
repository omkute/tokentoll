import { DomainValidationError } from "./domain/validation.js";
import {
  parseMasterKeyRing,
  PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE,
  PROVIDER_CREDENTIALS_FILE_VARIABLE,
  PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE,
  type MasterKeyRing,
} from "./domain/provider-credentials.js";

export interface ProviderCredentialsConfig {
  readonly file: string;
  readonly masterKeyRing: MasterKeyRing;
}

export interface ResilienceConfig {
  readonly maxAttempts: number;
  readonly failureThreshold: number;
  readonly failureWindowMs: number;
  readonly resetTimeoutMs: number;
  readonly halfOpenProbeLimit: number;
}

export interface RuntimeConfig {
  readonly host: string;
  readonly port: number;
  readonly shutdownGraceMs: number;
  readonly requestTimeoutMs: number;
  readonly tenantKeysFile?: string;
  readonly usageTelemetryFile?: string;
  readonly providerCredentials?: ProviderCredentialsConfig;
  readonly resilience: ResilienceConfig;
}

export type RuntimeEnvironment = Readonly<Record<string, string | undefined>>;

export const DEFAULT_RESILIENCE_CONFIG: ResilienceConfig = Object.freeze({
  maxAttempts: 3,
  failureThreshold: 5,
  failureWindowMs: 60_000,
  resetTimeoutMs: 30_000,
  halfOpenProbeLimit: 1,
});

const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_PORT = 3000;
const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_RESILIENCE_MAX_ATTEMPTS = 3;
const DEFAULT_RESILIENCE_FAILURE_THRESHOLD = 5;
const DEFAULT_RESILIENCE_FAILURE_WINDOW_MS = 60_000;
const DEFAULT_RESILIENCE_RESET_TIMEOUT_MS = 30_000;
const DEFAULT_RESILIENCE_HALF_OPEN_PROBE_LIMIT = 1;

const PORT_MIN = 1;
const PORT_MAX = 65_535;
const SHUTDOWN_GRACE_MS_MIN = 1;
const SHUTDOWN_GRACE_MS_MAX = 60_000;
const REQUEST_TIMEOUT_MS_MIN = 1;
const REQUEST_TIMEOUT_MS_MAX = 300_000;
const RESILIENCE_MAX_ATTEMPTS_MIN = 1;
const RESILIENCE_MAX_ATTEMPTS_MAX = 5;
const RESILIENCE_FAILURE_THRESHOLD_MIN = 1;
const RESILIENCE_FAILURE_THRESHOLD_MAX = 100;
const RESILIENCE_FAILURE_WINDOW_MS_MIN = 1000;
const RESILIENCE_FAILURE_WINDOW_MS_MAX = 3_600_000;
const RESILIENCE_RESET_TIMEOUT_MS_MIN = 1000;
const RESILIENCE_RESET_TIMEOUT_MS_MAX = 3_600_000;
const RESILIENCE_HALF_OPEN_PROBE_LIMIT_MIN = 1;
const RESILIENCE_HALF_OPEN_PROBE_LIMIT_MAX = 10;

export type RuntimeConfigVariable =
  | "HOST"
  | "PORT"
  | "SHUTDOWN_GRACE_MS"
  | "REQUEST_TIMEOUT_MS"
  | "TENANT_KEYS_FILE"
  | "USAGE_TELEMETRY_FILE"
  | "RESILIENCE_MAX_ATTEMPTS"
  | "RESILIENCE_FAILURE_THRESHOLD"
  | "RESILIENCE_FAILURE_WINDOW_MS"
  | "RESILIENCE_RESET_TIMEOUT_MS"
  | "RESILIENCE_HALF_OPEN_PROBE_LIMIT"
  | typeof PROVIDER_CREDENTIALS_FILE_VARIABLE
  | typeof PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE
  | typeof PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE;

export class RuntimeConfigError extends Error {
  readonly invalidVariables: readonly RuntimeConfigVariable[];

  constructor(invalidVariables: readonly RuntimeConfigVariable[]) {
    super(`Invalid runtime configuration: ${invalidVariables.join(", ")}`);
    this.name = "RuntimeConfigError";
    this.invalidVariables = Object.freeze([...invalidVariables]);
  }
}

function parseInteger(
  value: string,
  minimum: number,
  maximum: number,
): number | undefined {
  const normalized = value.trim();

  if (!/^\d+$/.test(normalized)) {
    return undefined;
  }

  const parsed = Number(normalized);
  return parsed >= minimum && parsed <= maximum ? parsed : undefined;
}

export function loadProviderCredentialsConfig(
  environment: RuntimeEnvironment,
): ProviderCredentialsConfig | undefined {
  const configuredFile = environment[PROVIDER_CREDENTIALS_FILE_VARIABLE];
  const configuredMasterKeys =
    environment[PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE];
  const configuredActiveKeyId =
    environment[PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE];

  const present: RuntimeConfigVariable[] = [];
  if (configuredFile !== undefined) {
    present.push(PROVIDER_CREDENTIALS_FILE_VARIABLE);
  }
  if (configuredMasterKeys !== undefined) {
    present.push(PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE);
  }
  if (configuredActiveKeyId !== undefined) {
    present.push(PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE);
  }

  if (present.length === 0) {
    return undefined;
  }
  if (present.length < 3) {
    throw new RuntimeConfigError(present);
  }

  const invalidVariables: RuntimeConfigVariable[] = [];
  const trimmedFile = (configuredFile as string).trim();
  if (trimmedFile.length === 0 || trimmedFile.includes("\0")) {
    invalidVariables.push(PROVIDER_CREDENTIALS_FILE_VARIABLE);
  }

  let masterKeyRing: MasterKeyRing | undefined;
  try {
    masterKeyRing = parseMasterKeyRing(
      configuredMasterKeys as string,
      configuredActiveKeyId as string,
    );
  } catch (error) {
    if (error instanceof DomainValidationError) {
      const hasRingError = error.invalidPaths.some(
        (path) => path !== "activeMasterKeyId",
      );
      invalidVariables.push(
        hasRingError
          ? PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE
          : PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE,
      );
    } else {
      throw error;
    }
  }

  if (invalidVariables.length > 0) {
    throw new RuntimeConfigError(invalidVariables);
  }
  if (masterKeyRing === undefined) {
    throw new Error("Provider credential configuration invariant violated");
  }

  return Object.freeze({
    file: trimmedFile,
    masterKeyRing,
  });
}

export function loadRuntimeConfig(
  environment: RuntimeEnvironment = process.env,
): RuntimeConfig {
  const invalidVariables: RuntimeConfigVariable[] = [];

  const configuredHost = environment.HOST;
  const host =
    configuredHost === undefined ? DEFAULT_HOST : configuredHost.trim();
  if (host.length === 0) {
    invalidVariables.push("HOST");
  }

  const configuredPort = environment.PORT;
  const port =
    configuredPort === undefined
      ? DEFAULT_PORT
      : parseInteger(configuredPort, PORT_MIN, PORT_MAX);
  if (port === undefined) {
    invalidVariables.push("PORT");
  }

  const configuredShutdownGraceMs = environment.SHUTDOWN_GRACE_MS;
  const shutdownGraceMs =
    configuredShutdownGraceMs === undefined
      ? DEFAULT_SHUTDOWN_GRACE_MS
      : parseInteger(
          configuredShutdownGraceMs,
          SHUTDOWN_GRACE_MS_MIN,
          SHUTDOWN_GRACE_MS_MAX,
        );
  if (shutdownGraceMs === undefined) {
    invalidVariables.push("SHUTDOWN_GRACE_MS");
  }

  const configuredRequestTimeoutMs = environment.REQUEST_TIMEOUT_MS;
  const requestTimeoutMs =
    configuredRequestTimeoutMs === undefined
      ? DEFAULT_REQUEST_TIMEOUT_MS
      : parseInteger(
          configuredRequestTimeoutMs,
          REQUEST_TIMEOUT_MS_MIN,
          REQUEST_TIMEOUT_MS_MAX,
        );
  if (requestTimeoutMs === undefined) {
    invalidVariables.push("REQUEST_TIMEOUT_MS");
  }

  const configuredTenantKeysFile = environment.TENANT_KEYS_FILE;
  let tenantKeysFile: string | undefined;
  if (configuredTenantKeysFile !== undefined) {
    const trimmed = configuredTenantKeysFile.trim();
    if (trimmed.length === 0 || trimmed.includes("\0")) {
      invalidVariables.push("TENANT_KEYS_FILE");
    } else {
      tenantKeysFile = trimmed;
    }
  }

  const configuredUsageTelemetryFile = environment.USAGE_TELEMETRY_FILE;
  let usageTelemetryFile: string | undefined;
  if (configuredUsageTelemetryFile !== undefined) {
    const trimmed = configuredUsageTelemetryFile.trim();
    if (trimmed.length === 0 || trimmed.includes("\0")) {
      invalidVariables.push("USAGE_TELEMETRY_FILE");
    } else {
      usageTelemetryFile = trimmed;
    }
  }

  const configuredResilienceMaxAttempts = environment.RESILIENCE_MAX_ATTEMPTS;
  const resilienceMaxAttempts =
    configuredResilienceMaxAttempts === undefined
      ? DEFAULT_RESILIENCE_MAX_ATTEMPTS
      : parseInteger(
          configuredResilienceMaxAttempts,
          RESILIENCE_MAX_ATTEMPTS_MIN,
          RESILIENCE_MAX_ATTEMPTS_MAX,
        );
  if (resilienceMaxAttempts === undefined) {
    invalidVariables.push("RESILIENCE_MAX_ATTEMPTS");
  }

  const configuredResilienceFailureThreshold =
    environment.RESILIENCE_FAILURE_THRESHOLD;
  const resilienceFailureThreshold =
    configuredResilienceFailureThreshold === undefined
      ? DEFAULT_RESILIENCE_FAILURE_THRESHOLD
      : parseInteger(
          configuredResilienceFailureThreshold,
          RESILIENCE_FAILURE_THRESHOLD_MIN,
          RESILIENCE_FAILURE_THRESHOLD_MAX,
        );
  if (resilienceFailureThreshold === undefined) {
    invalidVariables.push("RESILIENCE_FAILURE_THRESHOLD");
  }

  const configuredResilienceFailureWindowMs =
    environment.RESILIENCE_FAILURE_WINDOW_MS;
  const resilienceFailureWindowMs =
    configuredResilienceFailureWindowMs === undefined
      ? DEFAULT_RESILIENCE_FAILURE_WINDOW_MS
      : parseInteger(
          configuredResilienceFailureWindowMs,
          RESILIENCE_FAILURE_WINDOW_MS_MIN,
          RESILIENCE_FAILURE_WINDOW_MS_MAX,
        );
  if (resilienceFailureWindowMs === undefined) {
    invalidVariables.push("RESILIENCE_FAILURE_WINDOW_MS");
  }

  const configuredResilienceResetTimeoutMs =
    environment.RESILIENCE_RESET_TIMEOUT_MS;
  const resilienceResetTimeoutMs =
    configuredResilienceResetTimeoutMs === undefined
      ? DEFAULT_RESILIENCE_RESET_TIMEOUT_MS
      : parseInteger(
          configuredResilienceResetTimeoutMs,
          RESILIENCE_RESET_TIMEOUT_MS_MIN,
          RESILIENCE_RESET_TIMEOUT_MS_MAX,
        );
  if (resilienceResetTimeoutMs === undefined) {
    invalidVariables.push("RESILIENCE_RESET_TIMEOUT_MS");
  }

  const configuredResilienceHalfOpenProbeLimit =
    environment.RESILIENCE_HALF_OPEN_PROBE_LIMIT;
  const resilienceHalfOpenProbeLimit =
    configuredResilienceHalfOpenProbeLimit === undefined
      ? DEFAULT_RESILIENCE_HALF_OPEN_PROBE_LIMIT
      : parseInteger(
          configuredResilienceHalfOpenProbeLimit,
          RESILIENCE_HALF_OPEN_PROBE_LIMIT_MIN,
          RESILIENCE_HALF_OPEN_PROBE_LIMIT_MAX,
        );
  if (resilienceHalfOpenProbeLimit === undefined) {
    invalidVariables.push("RESILIENCE_HALF_OPEN_PROBE_LIMIT");
  }

  let providerCredentials: ProviderCredentialsConfig | undefined;
  try {
    providerCredentials = loadProviderCredentialsConfig(environment);
  } catch (error) {
    if (error instanceof RuntimeConfigError) {
      invalidVariables.push(...error.invalidVariables);
    } else {
      throw error;
    }
  }

  if (invalidVariables.length > 0) {
    throw new RuntimeConfigError(invalidVariables);
  }

  if (
    port === undefined ||
    shutdownGraceMs === undefined ||
    requestTimeoutMs === undefined ||
    resilienceMaxAttempts === undefined ||
    resilienceFailureThreshold === undefined ||
    resilienceFailureWindowMs === undefined ||
    resilienceResetTimeoutMs === undefined ||
    resilienceHalfOpenProbeLimit === undefined
  ) {
    throw new Error("Runtime configuration validation invariant violated");
  }

  return Object.freeze({
    host,
    port,
    shutdownGraceMs,
    requestTimeoutMs,
    ...(tenantKeysFile !== undefined ? { tenantKeysFile } : {}),
    ...(usageTelemetryFile !== undefined ? { usageTelemetryFile } : {}),
    ...(providerCredentials !== undefined ? { providerCredentials } : {}),
    resilience: Object.freeze({
      maxAttempts: resilienceMaxAttempts,
      failureThreshold: resilienceFailureThreshold,
      failureWindowMs: resilienceFailureWindowMs,
      resetTimeoutMs: resilienceResetTimeoutMs,
      halfOpenProbeLimit: resilienceHalfOpenProbeLimit,
    }),
  });
}
