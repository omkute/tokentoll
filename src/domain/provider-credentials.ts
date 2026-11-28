import {
  createCipheriv,
  createDecipheriv,
  randomBytes as secureRandomBytes,
} from "node:crypto";
import { inspect } from "node:util";

import { readFileBounded } from "./json-file-storage.js";
import { DomainValidationError } from "./validation.js";

export const PROVIDER_CREDENTIAL_ALGORITHM = "aes-256-gcm" as const;
export const PROVIDER_CREDENTIAL_ENVELOPE_VERSION = 1 as const;
export const MAX_PROVIDER_CREDENTIALS = 256;
export const MAX_PROVIDER_CREDENTIAL_SECRET_BYTES = 4_096;
export const MAX_PROVIDER_CREDENTIAL_FILE_BYTES = 1_048_576;
export const MAX_PROVIDER_CREDENTIAL_MASTER_KEYS = 4;
export const PROVIDER_CREDENTIAL_KEY_BYTES = 32;
export const PROVIDER_CREDENTIAL_IV_BYTES = 12;
export const PROVIDER_CREDENTIAL_TAG_BYTES = 16;
export const CREDENTIAL_ID_PATTERN = /^[a-z0-9-]{1,64}$/;
export const MASTER_KEY_ID_PATTERN = /^[a-z0-9-]{1,64}$/;

export const PROVIDER_CREDENTIALS_FILE_VARIABLE = "PROVIDER_CREDENTIALS_FILE";
export const PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE =
  "PROVIDER_CREDENTIALS_MASTER_KEYS";
export const PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE =
  "PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID";

export type ProviderCredentialVariable =
  | typeof PROVIDER_CREDENTIALS_FILE_VARIABLE
  | typeof PROVIDER_CREDENTIALS_MASTER_KEYS_VARIABLE
  | typeof PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID_VARIABLE;

export interface MasterKeyRing {
  readonly activeKeyId: string;
  readonly keys: ReadonlyMap<string, Buffer>;
}

export interface ProviderCredentialRecord {
  readonly id: string;
  readonly algorithm: typeof PROVIDER_CREDENTIAL_ALGORITHM;
  readonly keyId: string;
  readonly iv: string;
  readonly ciphertext: string;
  readonly tag: string;
}

export interface ProviderCredentialDocument {
  readonly version: typeof PROVIDER_CREDENTIAL_ENVELOPE_VERSION;
  readonly credentials: readonly ProviderCredentialRecord[];
}

export interface ProviderCredentialStore {
  readonly size: number;
  has(credentialId: string): boolean;
  resolve(credentialId: string): ResolvedProviderCredential;
}

export class CredentialResolutionError extends Error {
  constructor() {
    super("Provider credential unavailable");
    this.name = "CredentialResolutionError";
  }
}

export class ProviderCredentialConfigError extends Error {
  readonly variable: ProviderCredentialVariable;
  readonly invalidPaths: readonly string[];

  constructor(
    variable: ProviderCredentialVariable,
    invalidPaths: readonly string[] = [],
  ) {
    const detail =
      invalidPaths.length === 0 ? "" : ` (${invalidPaths.join(", ")})`;
    super(`Invalid runtime configuration: ${variable}${detail}`);
    this.name = "ProviderCredentialConfigError";
    this.variable = variable;
    this.invalidPaths = Object.freeze([...invalidPaths]);
  }
}

const REDACTED = "[REDACTED]";
const DOCUMENT_KEYS = new Set(["version", "credentials"]);
const RECORD_KEYS = new Set([
  "id",
  "algorithm",
  "keyId",
  "iv",
  "ciphertext",
  "tag",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  invalidPaths: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      invalidPaths.push(path.length === 0 ? key : `${path}.${key}`);
    }
  }
}

function decodeBase64Url(
  value: unknown,
  minimumBytes: number,
  maximumBytes: number,
): Buffer | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return undefined;
  }
  if (value.length > Math.ceil((maximumBytes * 4) / 3) + 2) {
    return undefined;
  }
  const decoded = Buffer.from(value, "base64url");
  if (decoded.toString("base64url") !== value) {
    return undefined;
  }
  return decoded.length >= minimumBytes && decoded.length <= maximumBytes
    ? decoded
    : undefined;
}

export function validateProviderCredentialSecret(secret: string): void {
  const byteLength = Buffer.byteLength(secret, "utf8");
  if (
    byteLength < 1 ||
    byteLength > MAX_PROVIDER_CREDENTIAL_SECRET_BYTES ||
    secret !== secret.trim() ||
    secret.includes("\0") ||
    secret.includes("\r") ||
    secret.includes("\n")
  ) {
    throw new DomainValidationError(["secret"]);
  }
}

export function providerCredentialAdditionalData(
  credentialId: string,
  keyId: string,
): Buffer {
  return Buffer.from(
    `provider-credential:v${PROVIDER_CREDENTIAL_ENVELOPE_VERSION}:${credentialId}:${keyId}:${PROVIDER_CREDENTIAL_ALGORITHM}`,
    "utf8",
  );
}

export function parseMasterKeyRing(
  raw: string,
  activeKeyId: string,
): MasterKeyRing {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new DomainValidationError(["json"]);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DomainValidationError(["json"]);
  }

  if (!isRecord(parsed)) {
    throw new DomainValidationError(["masterKeys"]);
  }

  const entries = Object.entries(parsed);
  const invalidPaths: string[] = [];
  if (
    entries.length < 1 ||
    entries.length > MAX_PROVIDER_CREDENTIAL_MASTER_KEYS
  ) {
    invalidPaths.push("masterKeys");
  }

  const keys = new Map<string, Buffer>();
  entries.forEach(([keyId, value], index) => {
    const path = `masterKeys[${index}]`;
    let validId = false;
    if (!MASTER_KEY_ID_PATTERN.test(keyId)) {
      invalidPaths.push(`${path}.id`);
    } else if (keys.has(keyId)) {
      invalidPaths.push(`${path}.id`);
    } else {
      validId = true;
    }

    const decoded = decodeBase64Url(
      value,
      PROVIDER_CREDENTIAL_KEY_BYTES,
      PROVIDER_CREDENTIAL_KEY_BYTES,
    );
    if (decoded === undefined) {
      invalidPaths.push(`${path}.key`);
    } else if (validId) {
      keys.set(keyId, decoded);
    }
  });

  const trimmedActiveKeyId =
    typeof activeKeyId === "string" ? activeKeyId.trim() : "";
  if (
    trimmedActiveKeyId.length === 0 ||
    !MASTER_KEY_ID_PATTERN.test(trimmedActiveKeyId) ||
    !keys.has(trimmedActiveKeyId)
  ) {
    invalidPaths.push("activeMasterKeyId");
  }

  if (invalidPaths.length > 0) {
    throw new DomainValidationError(invalidPaths);
  }

  return Object.freeze({
    activeKeyId: trimmedActiveKeyId,
    keys,
  });
}

export interface EncryptProviderCredentialOptions {
  readonly credentialId: string;
  readonly keyId: string;
  readonly key: Buffer;
  readonly secret: string;
  readonly randomBytes?: (size: number) => Buffer;
}

export function encryptProviderCredential({
  credentialId,
  keyId,
  key,
  secret,
  randomBytes = secureRandomBytes,
}: EncryptProviderCredentialOptions): ProviderCredentialRecord {
  const invalidPaths: string[] = [];
  if (!CREDENTIAL_ID_PATTERN.test(credentialId)) {
    invalidPaths.push("credentialId");
  }
  if (!MASTER_KEY_ID_PATTERN.test(keyId)) {
    invalidPaths.push("keyId");
  }
  try {
    validateProviderCredentialSecret(secret);
  } catch (error) {
    if (error instanceof DomainValidationError) {
      invalidPaths.push(...error.invalidPaths);
    } else {
      throw error;
    }
  }
  if (key.length !== PROVIDER_CREDENTIAL_KEY_BYTES) {
    invalidPaths.push("key");
  }
  if (invalidPaths.length > 0) {
    throw new DomainValidationError(invalidPaths);
  }

  const iv = randomBytes(PROVIDER_CREDENTIAL_IV_BYTES);
  if (iv.length !== PROVIDER_CREDENTIAL_IV_BYTES) {
    throw new DomainValidationError(["iv"]);
  }

  const cipher = createCipheriv(PROVIDER_CREDENTIAL_ALGORITHM, key, iv, {
    authTagLength: PROVIDER_CREDENTIAL_TAG_BYTES,
  });
  cipher.setAAD(providerCredentialAdditionalData(credentialId, keyId), {
    plaintextLength: Buffer.byteLength(secret, "utf8"),
  });
  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return Object.freeze({
    id: credentialId,
    algorithm: PROVIDER_CREDENTIAL_ALGORITHM,
    keyId,
    iv: iv.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
    tag: tag.toString("base64url"),
  });
}

export function decryptProviderCredential(
  record: ProviderCredentialRecord,
  key: Buffer,
): string {
  try {
    if (key.length !== PROVIDER_CREDENTIAL_KEY_BYTES) {
      throw new Error("invalid key");
    }
    const iv = decodeBase64Url(
      record.iv,
      PROVIDER_CREDENTIAL_IV_BYTES,
      PROVIDER_CREDENTIAL_IV_BYTES,
    );
    const ciphertext = decodeBase64Url(
      record.ciphertext,
      1,
      MAX_PROVIDER_CREDENTIAL_SECRET_BYTES,
    );
    const tag = decodeBase64Url(
      record.tag,
      PROVIDER_CREDENTIAL_TAG_BYTES,
      PROVIDER_CREDENTIAL_TAG_BYTES,
    );
    if (iv === undefined || ciphertext === undefined || tag === undefined) {
      throw new Error("invalid record");
    }

    const decipher = createDecipheriv(PROVIDER_CREDENTIAL_ALGORITHM, key, iv, {
      authTagLength: PROVIDER_CREDENTIAL_TAG_BYTES,
    });
    decipher.setAAD(providerCredentialAdditionalData(record.id, record.keyId));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  } catch {
    throw new CredentialResolutionError();
  }
}

export class ResolvedProviderCredential {
  readonly #secret: string;

  constructor(secret: string) {
    this.#secret = secret;
    Object.freeze(this);
  }

  reveal(): string {
    return this.#secret;
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}

export interface ParseProviderCredentialDocumentOptions {
  readonly allowEmpty?: boolean;
}

export function parseProviderCredentialDocument(
  input: unknown,
  ring: MasterKeyRing,
  options: ParseProviderCredentialDocumentOptions = {},
): ProviderCredentialDocument {
  if (!isRecord(input)) {
    throw new DomainValidationError(["credentials"]);
  }

  const invalidPaths: string[] = [];
  rejectUnknownKeys(input, DOCUMENT_KEYS, "", invalidPaths);
  if (input.version !== PROVIDER_CREDENTIAL_ENVELOPE_VERSION) {
    invalidPaths.push("version");
  }

  const candidates = input.credentials;
  const minimum = options.allowEmpty === true ? 0 : 1;
  if (
    !Array.isArray(candidates) ||
    candidates.length < minimum ||
    candidates.length > MAX_PROVIDER_CREDENTIALS
  ) {
    invalidPaths.push("credentials");
    throw new DomainValidationError(invalidPaths);
  }

  const credentialIds = new Set<string>();
  const nonces = new Set<string>();
  const records: ProviderCredentialRecord[] = [];

  candidates.forEach((candidate, index) => {
    const path = `credentials[${index}]`;
    if (!isRecord(candidate)) {
      invalidPaths.push(path);
      return;
    }

    rejectUnknownKeys(candidate, RECORD_KEYS, path, invalidPaths);

    const id = candidate.id;
    if (typeof id !== "string" || !CREDENTIAL_ID_PATTERN.test(id)) {
      invalidPaths.push(`${path}.id`);
    } else if (credentialIds.has(id)) {
      invalidPaths.push(`${path}.id`);
    } else {
      credentialIds.add(id);
    }

    if (candidate.algorithm !== PROVIDER_CREDENTIAL_ALGORITHM) {
      invalidPaths.push(`${path}.algorithm`);
    }

    const keyId = candidate.keyId;
    if (typeof keyId !== "string" || !ring.keys.has(keyId)) {
      invalidPaths.push(`${path}.keyId`);
    }

    const iv = decodeBase64Url(
      candidate.iv,
      PROVIDER_CREDENTIAL_IV_BYTES,
      PROVIDER_CREDENTIAL_IV_BYTES,
    );
    if (iv === undefined) {
      invalidPaths.push(`${path}.iv`);
    } else if (typeof keyId === "string") {
      const nonce = `${keyId}:${candidate.iv as string}`;
      if (nonces.has(nonce)) {
        invalidPaths.push(`${path}.iv`);
      } else {
        nonces.add(nonce);
      }
    }

    const ciphertext = decodeBase64Url(
      candidate.ciphertext,
      1,
      MAX_PROVIDER_CREDENTIAL_SECRET_BYTES,
    );
    if (ciphertext === undefined) {
      invalidPaths.push(`${path}.ciphertext`);
    }

    const tag = decodeBase64Url(
      candidate.tag,
      PROVIDER_CREDENTIAL_TAG_BYTES,
      PROVIDER_CREDENTIAL_TAG_BYTES,
    );
    if (tag === undefined) {
      invalidPaths.push(`${path}.tag`);
    }

    if (
      typeof id === "string" &&
      candidate.algorithm === PROVIDER_CREDENTIAL_ALGORITHM &&
      typeof keyId === "string" &&
      iv !== undefined &&
      ciphertext !== undefined &&
      tag !== undefined
    ) {
      records.push(
        Object.freeze({
          id,
          algorithm: PROVIDER_CREDENTIAL_ALGORITHM,
          keyId,
          iv: candidate.iv as string,
          ciphertext: candidate.ciphertext as string,
          tag: candidate.tag as string,
        }),
      );
    }
  });

  if (invalidPaths.length > 0) {
    throw new DomainValidationError(invalidPaths);
  }

  return Object.freeze({
    version: PROVIDER_CREDENTIAL_ENVELOPE_VERSION,
    credentials: Object.freeze(records),
  });
}

export function serializeProviderCredentialDocument(
  document: ProviderCredentialDocument,
): string {
  return `${JSON.stringify(
    { version: document.version, credentials: document.credentials },
    null,
    2,
  )}\n`;
}

export function createProviderCredentialStore(
  document: ProviderCredentialDocument,
  ring: MasterKeyRing,
): ProviderCredentialStore {
  const records = new Map<string, ProviderCredentialRecord>();
  for (const record of document.credentials) {
    records.set(record.id, record);
  }

  return Object.freeze<ProviderCredentialStore>({
    size: records.size,
    has: (credentialId: string) => records.has(credentialId),
    resolve: (credentialId: string) => {
      const record = records.get(credentialId);
      const key =
        record === undefined ? undefined : ring.keys.get(record.keyId);
      if (record === undefined || key === undefined) {
        throw new CredentialResolutionError();
      }
      return new ResolvedProviderCredential(
        decryptProviderCredential(record, key),
      );
    },
  });
}

async function readCredentialFileBounded(filePath: string): Promise<string> {
  const raw = await readFileBounded(
    filePath,
    MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
  ).catch(() => {
    throw new ProviderCredentialConfigError(
      PROVIDER_CREDENTIALS_FILE_VARIABLE,
      ["file"],
    );
  });
  if (raw === undefined) {
    throw new ProviderCredentialConfigError(
      PROVIDER_CREDENTIALS_FILE_VARIABLE,
      ["file"],
    );
  }
  return raw;
}

export interface InitializeProviderCredentialStoreOptions {
  readonly filePath: string;
  readonly masterKeyRing: MasterKeyRing;
}

export async function initializeProviderCredentialStore({
  filePath,
  masterKeyRing,
}: InitializeProviderCredentialStoreOptions): Promise<ProviderCredentialStore> {
  const raw = await readCredentialFileBounded(filePath);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProviderCredentialConfigError(
      PROVIDER_CREDENTIALS_FILE_VARIABLE,
      ["json"],
    );
  }

  let document: ProviderCredentialDocument;
  try {
    document = parseProviderCredentialDocument(parsed, masterKeyRing);
  } catch (error) {
    if (error instanceof DomainValidationError) {
      throw new ProviderCredentialConfigError(
        PROVIDER_CREDENTIALS_FILE_VARIABLE,
        error.invalidPaths,
      );
    }
    throw error;
  }

  return createProviderCredentialStore(document, masterKeyRing);
}
