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

export interface RuntimeConfig {
  readonly host: string;
  readonly port: number;
  readonly shutdownGraceMs: number;
  readonly requestTimeoutMs: number;
  readonly tenantKeysFile?: string;
  readonly providerCredentials?: ProviderCredentialsConfig;
}

export type RuntimeEnvironment = Readonly<Record<string, string | undefined>>;

const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_PORT = 3000;
const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const PORT_MIN = 1;
const PORT_MAX = 65_535;
const SHUTDOWN_GRACE_MS_MIN = 1;
const SHUTDOWN_GRACE_MS_MAX = 60_000;
const REQUEST_TIMEOUT_MS_MIN = 1;
const REQUEST_TIMEOUT_MS_MAX = 300_000;

export type RuntimeConfigVariable =
  | "HOST"
  | "PORT"
  | "SHUTDOWN_GRACE_MS"
  | "REQUEST_TIMEOUT_MS"
  | "TENANT_KEYS_FILE"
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
    requestTimeoutMs === undefined
  ) {
    throw new Error("Runtime configuration validation invariant violated");
  }

  return Object.freeze({
    host,
    port,
    shutdownGraceMs,
    requestTimeoutMs,
    ...(tenantKeysFile !== undefined ? { tenantKeysFile } : {}),
    ...(providerCredentials !== undefined ? { providerCredentials } : {}),
  });
}
