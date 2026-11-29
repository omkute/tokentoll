import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  decryptSecret,
  encryptSecret,
  generateVirtualKey,
  getSecretLast4,
  hashPassword,
  hashToken,
  verifyPassword,
} from "../src/security/crypto.js";

describe("security/crypto", () => {
  test("encrypts and decrypts secrets with AES-256-GCM", () => {
    const masterKey = randomBytes(32);
    const plaintext = "sk-proj-super-secret-provider-key-1234";
    const encrypted = encryptSecret(plaintext, masterKey);

    expect(encrypted).not.toContain(plaintext);
    expect(decryptSecret(encrypted, masterKey)).toBe(plaintext);
    expect(getSecretLast4(plaintext)).toBe("1234");
  });

  test("rejects tampered ciphertext or wrong master key", () => {
    const keyA = randomBytes(32);
    const keyB = randomBytes(32);
    const encrypted = encryptSecret("my-secret", keyA);

    expect(() => decryptSecret(encrypted, keyB)).toThrow();

    const parsed = JSON.parse(encrypted) as {
      v: number;
      iv: string;
      tag: string;
      ciphertext: string;
    };
    const tampered = JSON.stringify({
      ...parsed,
      ciphertext: Buffer.from("tampered").toString("base64"),
    });
    expect(() => decryptSecret(tampered, keyA)).toThrow();
  });

  test("generates Bifrost-formatted virtual keys with matching SHA-256 hash", () => {
    const generated = generateVirtualKey();
    expect(generated.rawKey.startsWith("sk-bf-")).toBe(true);
    expect(generated.prefix.startsWith("sk-bf-")).toBe(true);
    expect(generated.hash).toBe(hashToken(generated.rawKey));
  });

  test("hashes and verifies scrypt passwords", () => {
    const hashed = hashPassword("correct-horse-battery");
    expect(verifyPassword("correct-horse-battery", hashed)).toBe(true);
    expect(verifyPassword("wrong-password", hashed)).toBe(false);
  });
});
