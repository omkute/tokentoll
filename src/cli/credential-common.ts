import { RuntimeConfigError } from "../config.js";
import {
  MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
  MAX_PROVIDER_CREDENTIAL_SECRET_BYTES,
  PROVIDER_CREDENTIALS_FILE_VARIABLE,
  PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE,
  PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE,
  parseMasterKeyRing,
  parseProviderCredentialDocument,
  ProviderCredentialConfigError,
  type MasterKeyRing,
  type ProviderCredentialDocument,
} from "../domain/provider-credentials.js";
import { readFileBounded } from "../domain/json-file-storage.js";
export function loadCredentialConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): {
  readonly file: string;
  readonly masterKeyRing: MasterKeyRing;
} {
  const file = env[PROVIDER_CREDENTIALS_FILE_VARIABLE];
  const masterKeys = env[PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE];
  const activeKeyId = env[PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE];

  if (
    file === undefined &&
    masterKeys === undefined &&
    activeKeyId === undefined
  ) {
    throw new RuntimeConfigError([
      PROVIDER_CREDENTIALS_FILE_VARIABLE,
      PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE,
      PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE,
    ]);
  }

  const trimmedFile = typeof file === "string" ? file.trim() : "";
  if (trimmedFile.length === 0 || trimmedFile.includes("\0")) {
    throw new RuntimeConfigError([PROVIDER_CREDENTIALS_FILE_VARIABLE]);
  }

  let masterKeyRing: MasterKeyRing;
  try {
    masterKeyRing = parseMasterKeyRing(
      masterKeys as string,
      activeKeyId as string,
    );
  } catch {
    throw new RuntimeConfigError([
      PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE,
      PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE,
    ]);
  }

  return Object.freeze({ file: trimmedFile, masterKeyRing });
}

export class CredentialCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialCommandError";
  }
}

export async function readCredentialDocument(
  filePath: string,
  ring: MasterKeyRing,
  allowEmpty = false,
): Promise<ProviderCredentialDocument | undefined> {
  let raw: string | undefined;
  try {
    raw = await readFileBounded(filePath, MAX_PROVIDER_CREDENTIAL_FILE_BYTES);
  } catch {
    throw new ProviderCredentialConfigError(
      PROVIDER_CREDENTIALS_FILE_VARIABLE,
      ["file"],
    );
  }
  if (raw === undefined) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProviderCredentialConfigError(
      PROVIDER_CREDENTIALS_FILE_VARIABLE,
      ["json"],
    );
  }

  try {
    return parseProviderCredentialDocument(parsed, ring, {
      allowEmpty,
    });
  } catch (error) {
    if (error instanceof Error && "invalidPaths" in error) {
      throw new ProviderCredentialConfigError(
        PROVIDER_CREDENTIALS_FILE_VARIABLE,
        (error as { invalidPaths: readonly string[] }).invalidPaths,
      );
    }
    throw error;
  }
}

export async function readStdinSecret(
  maxBytes = MAX_PROVIDER_CREDENTIAL_SECRET_BYTES,
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new Error("secret exceeds the maximum size");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function parseCredentialIdArgs(argv: readonly string[]): string {
  let credentialId: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";
    if (
      arg === "--id" ||
      arg === "--credential-id" ||
      arg === "--credentialId"
    ) {
      credentialId = argv[index + 1];
      index++;
    } else if (arg.startsWith("--id=")) {
      credentialId = arg.slice("--id=".length);
    } else if (arg.startsWith("--credential-id=")) {
      credentialId = arg.slice("--credential-id=".length);
    } else if (arg.startsWith("--credentialId=")) {
      credentialId = arg.slice("--credentialId=".length);
    } else {
      throw new Error("Usage: credential:encrypt --id <credential-id>");
    }
  }

  if (credentialId === undefined || !/^[a-z0-9-]{1,64}$/.test(credentialId)) {
    throw new Error("Usage: credential:encrypt --id <credential-id>");
  }
  return credentialId;
}
