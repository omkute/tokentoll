import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

interface EncryptedPayload {
  readonly v: 1;
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
}

const VIRTUAL_KEY_PREFIX = "sk-bf-";
const SCRYPT_KEYLEN = 64;

/** Encrypts a sensitive secret using AES-256-GCM with a random 12-byte IV. */
export function encryptSecret(plaintext: string, masterKey: Buffer): string {
  if (masterKey.length !== 32) {
    throw new Error("Master encryption key must be exactly 32 bytes");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const payload: EncryptedPayload = {
    v: 1,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
  return JSON.stringify(payload);
}

/** Decrypts an AES-256-GCM encrypted payload and verifies its auth tag. */
export function decryptSecret(serialized: string, masterKey: Buffer): string {
  if (masterKey.length !== 32) {
    throw new Error("Master encryption key must be exactly 32 bytes");
  }
  const parsed = JSON.parse(serialized) as Partial<EncryptedPayload>;
  if (
    parsed.v !== 1 ||
    typeof parsed.iv !== "string" ||
    typeof parsed.tag !== "string" ||
    typeof parsed.ciphertext !== "string"
  ) {
    throw new Error("Invalid encrypted secret payload");
  }
  const iv = Buffer.from(parsed.iv, "base64");
  const tag = Buffer.from(parsed.tag, "base64");
  const ciphertext = Buffer.from(parsed.ciphertext, "base64");
  const decipher = createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function getSecretLast4(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) {
    return "****";
  }
  return trimmed.slice(-4);
}

/** Computes a SHA-256 hex digest for tokens, sessions, and virtual keys. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Generates a Bifrost-style virtual key (`sk-bf-*`) and its lookup hash. */
export function generateVirtualKey(): {
  readonly rawKey: string;
  readonly prefix: string;
  readonly hash: string;
} {
  const randomPart = randomBytes(24).toString("base64url");
  const rawKey = `${VIRTUAL_KEY_PREFIX}${randomPart}`;
  const prefix = `${VIRTUAL_KEY_PREFIX}${randomPart.slice(0, 6)}...${randomPart.slice(-4)}`;
  return {
    rawKey,
    prefix,
    hash: hashToken(rawKey),
  };
}

export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, "hex");
  const actual = scryptSync(password, salt, expected.length);
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}
