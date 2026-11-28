import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { inspect } from "node:util";

import {
  createProviderCredentialStore,
  CredentialResolutionError,
  CREDENTIAL_ID_PATTERN,
  decryptProviderCredential,
  encryptProviderCredential,
  initializeProviderCredentialStore,
  MAX_PROVIDER_CREDENTIALS,
  MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
  parseMasterKeyRing,
  parseProviderCredentialDocument,
  ProviderCredentialConfigError,
  ResolvedProviderCredential,
  serializeProviderCredentialDocument,
  type MasterKeyRing,
  type ProviderCredentialRecord,
} from "../src/domain/provider-credentials.js";
import { DomainValidationError } from "../src/domain/validation.js";

const KEY_A = Buffer.alloc(32, 0xa1);
const KEY_B = Buffer.alloc(32, 0xb2);
const SECRET = "provider-secret-sentinel";

function keyRing(
  entries: ReadonlyArray<readonly [string, Buffer]>,
  activeKeyId = entries[0]?.[0] ?? "mk-a",
): MasterKeyRing {
  return parseMasterKeyRing(
    JSON.stringify(
      Object.fromEntries(
        entries.map(([id, key]) => [id, key.toString("base64url")]),
      ),
    ),
    activeKeyId,
  );
}

const ring = keyRing([
  ["mk-a", KEY_A],
  ["mk-b", KEY_B],
]);

function encrypt(
  credentialId: string,
  secret = SECRET,
  keyId = "mk-a",
  key = KEY_A,
  ivByte = 1,
): ProviderCredentialRecord {
  return encryptProviderCredential({
    credentialId,
    keyId,
    key,
    secret,
    randomBytes: (size) => Buffer.alloc(size, ivByte),
  });
}

function expectInvalid(input: unknown, invalidPaths: readonly string[]): void {
  try {
    parseProviderCredentialDocument(input, ring);
    throw new Error("Expected credential document validation to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(DomainValidationError);
    expect((error as DomainValidationError).invalidPaths).toEqual(invalidPaths);
  }
}

function documentText(records: readonly ProviderCredentialRecord[]): string {
  return serializeProviderCredentialDocument(
    parseProviderCredentialDocument({ version: 1, credentials: records }, ring),
  );
}

async function withTempDir<T>(
  run: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "tokentoll-credentials-"),
  );
  try {
    return await run(directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

describe("provider credential encryption envelope", () => {
  test("round-trips a secret with the matching key and AAD", () => {
    const record = encrypt("cred-primary");

    expect(record).toEqual({
      id: "cred-primary",
      algorithm: "aes-256-gcm",
      keyId: "mk-a",
      iv: Buffer.alloc(12, 1).toString("base64url"),
      ciphertext: expect.any(String),
      tag: expect.any(String),
    });
    expect(decryptProviderCredential(record, KEY_A)).toBe(SECRET);
    expect(record.ciphertext).not.toContain(SECRET);
    expect(Buffer.from(record.tag, "base64url")).toHaveLength(16);
    expect(Buffer.from(record.iv, "base64url")).toHaveLength(12);
  });

  test("uses a fresh random IV per encryption", () => {
    const first = encryptProviderCredential({
      credentialId: "cred-primary",
      keyId: "mk-a",
      key: KEY_A,
      secret: SECRET,
    });
    const second = encryptProviderCredential({
      credentialId: "cred-primary",
      keyId: "mk-a",
      key: KEY_A,
      secret: SECRET,
    });

    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  test.each(["ciphertext", "tag", "iv"] as const)(
    "rejects a tampered %s",
    (field) => {
      const record = encrypt("cred-primary");
      const bytes = Buffer.from(record[field], "base64url");
      bytes[0] = (bytes[0] ?? 0) ^ 0xff;
      const tampered = { ...record, [field]: bytes.toString("base64url") };

      expect(() => decryptProviderCredential(tampered, KEY_A)).toThrow(
        CredentialResolutionError,
      );
    },
  );

  test("rejects swapped credential or master-key metadata", () => {
    const first = encrypt("cred-first", "first-secret", "mk-a", KEY_A, 1);
    const second = encrypt("cred-second", "second-secret", "mk-b", KEY_B, 2);

    expect(() =>
      decryptProviderCredential({ ...first, id: "cred-second" }, KEY_A),
    ).toThrow(CredentialResolutionError);
    expect(() =>
      decryptProviderCredential({ ...first, keyId: "mk-b" }, KEY_A),
    ).toThrow(CredentialResolutionError);
    expect(() =>
      decryptProviderCredential({ ...second, keyId: "mk-a" }, KEY_B),
    ).toThrow(CredentialResolutionError);
  });

  test("rejects a record with an unsupported algorithm", () => {
    expectInvalid(
      {
        version: 1,
        credentials: [{ ...encrypt("cred-primary"), algorithm: "aes-256-cbc" }],
      },
      ["credentials[0].algorithm"],
    );
  });

  test("rejects an unsupported envelope version", () => {
    expectInvalid({ version: 2, credentials: [encrypt("cred-primary")] }, [
      "version",
    ]);
  });

  test("rejects wrong master-key lengths", () => {
    expect(() =>
      encryptProviderCredential({
        credentialId: "cred-primary",
        keyId: "mk-a",
        key: Buffer.alloc(16, 1),
        secret: SECRET,
      }),
    ).toThrow(DomainValidationError);
    expect(() =>
      decryptProviderCredential(encrypt("cred-primary"), Buffer.alloc(16, 1)),
    ).toThrow(CredentialResolutionError);
  });

  test("accepts a 4096-byte secret and rejects invalid secrets", () => {
    const maximum = "x".repeat(4_096);
    expect(decryptProviderCredential(encrypt("cred-max", maximum), KEY_A)).toBe(
      maximum,
    );

    for (const secret of [
      "",
      "x".repeat(4_097),
      " leading",
      "trailing ",
      "line\nbreak",
      "carriage\rreturn",
      "nul\0byte",
    ]) {
      expect(() => encrypt("cred-invalid", secret)).toThrow(
        DomainValidationError,
      );
    }
  });
});

describe("provider credential document validation", () => {
  test("accepts a bounded document with distinct credentials", () => {
    const document = parseProviderCredentialDocument(
      { version: 1, credentials: [encrypt("cred-a", "a", "mk-a", KEY_A, 1)] },
      ring,
    );

    expect(document.credentials.map((record) => record.id)).toEqual(["cred-a"]);
    expect(Object.isFrozen(document)).toBe(true);
    expect(Object.isFrozen(document.credentials)).toBe(true);
  });

  test("accepts the 256-credential boundary", () => {
    const records = Array.from(
      { length: MAX_PROVIDER_CREDENTIALS },
      (_, index) =>
        encrypt(`cred-${index}`, `secret-${index}`, "mk-a", KEY_A, index % 256),
    );

    const document = parseProviderCredentialDocument(
      { version: 1, credentials: records },
      ring,
    );
    expect(document.credentials).toHaveLength(MAX_PROVIDER_CREDENTIALS);
  });

  test("rejects an empty or oversized credential count", () => {
    expectInvalid({ version: 1, credentials: [] }, ["credentials"]);
    expectInvalid(
      {
        version: 1,
        credentials: Array.from({ length: 257 }, (_, index) =>
          encrypt(`cred-${index}`, "secret", "mk-a", KEY_A, index % 256),
        ),
      },
      ["credentials"],
    );
  });

  test("rejects duplicate credential identifiers", () => {
    expectInvalid(
      {
        version: 1,
        credentials: [
          encrypt("cred-a", "a", "mk-a", KEY_A, 1),
          encrypt("cred-a", "b", "mk-a", KEY_A, 2),
        ],
      },
      ["credentials[1].id"],
    );
  });

  test("rejects duplicate (keyId, iv) pairs", () => {
    expectInvalid(
      {
        version: 1,
        credentials: [
          encrypt("cred-a", "a", "mk-a", KEY_A, 7),
          encrypt("cred-b", "b", "mk-a", KEY_A, 7),
        ],
      },
      ["credentials[1].iv"],
    );
  });

  test("accepts the same IV under different master keys", () => {
    const document = parseProviderCredentialDocument(
      {
        version: 1,
        credentials: [
          encrypt("cred-a", "a", "mk-a", KEY_A, 7),
          encrypt("cred-b", "b", "mk-b", KEY_B, 7),
        ],
      },
      ring,
    );

    expect(document.credentials).toHaveLength(2);
  });

  test("rejects a record whose master key is absent from the ring", () => {
    expectInvalid(
      {
        version: 1,
        credentials: [encrypt("cred-a", "a", "mk-missing", KEY_A)],
      },
      ["credentials[0].keyId"],
    );
  });

  test("rejects ciphertext outside the 1-4096 byte bound", () => {
    expectInvalid(
      {
        version: 1,
        credentials: [
          {
            ...encrypt("cred-a"),
            ciphertext: Buffer.alloc(4_097, 1).toString("base64url"),
          },
        ],
      },
      ["credentials[0].ciphertext"],
    );
    expectInvalid(
      {
        version: 1,
        credentials: [{ ...encrypt("cred-a"), ciphertext: "" }],
      },
      ["credentials[0].ciphertext"],
    );
  });

  test("rejects unknown envelope and record fields", () => {
    expectInvalid(
      {
        version: 1,
        credentials: [{ ...encrypt("cred-a"), plaintext: SECRET }],
        extra: true,
      },
      ["extra", "credentials[0].plaintext"],
    );
  });

  test("rejects malformed credential identifiers", () => {
    expectInvalid(
      {
        version: 1,
        credentials: [{ ...encrypt("cred-a"), id: "Cred_A" }],
      },
      ["credentials[0].id"],
    );
  });

  test("allows an empty document only when explicitly requested", () => {
    expect(
      parseProviderCredentialDocument({ version: 1, credentials: [] }, ring, {
        allowEmpty: true,
      }).credentials,
    ).toEqual([]);
  });
});

describe("master-key ring", () => {
  test("parses 1-4 canonical 256-bit keys and the active key", () => {
    expect(ring.activeKeyId).toBe("mk-a");
    expect(ring.keys.get("mk-a")).toEqual(KEY_A);
    expect(ring.keys.get("mk-b")).toEqual(KEY_B);
  });

  test.each([
    ["invalid json", "{", ["json"]],
    ["zero keys", "{}", ["masterKeys", "activeMasterKeyId"]],
    [
      "more than four keys",
      JSON.stringify({
        "mk-a": KEY_A.toString("base64url"),
        "mk-2": KEY_A.toString("base64url"),
        "mk-3": KEY_A.toString("base64url"),
        "mk-4": KEY_A.toString("base64url"),
        "mk-5": KEY_A.toString("base64url"),
      }),
      ["masterKeys"],
    ],
    [
      "malformed key id",
      JSON.stringify({ MK_A: KEY_A.toString("base64url") }),
      ["masterKeys[0].id", "activeMasterKeyId"],
    ],
    [
      "wrong key length",
      JSON.stringify({ "mk-a": Buffer.alloc(16, 1).toString("base64url") }),
      ["masterKeys[0].key", "activeMasterKeyId"],
    ],
    [
      "non-canonical key encoding",
      JSON.stringify({ "mk-a": `${KEY_A.toString("base64url")}=` }),
      ["masterKeys[0].key", "activeMasterKeyId"],
    ],
  ] as const)("rejects %s", (_label, raw, invalidPaths) => {
    try {
      parseMasterKeyRing(raw, "mk-a");
      throw new Error("Expected master-key ring validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(DomainValidationError);
      expect((error as DomainValidationError).invalidPaths).toEqual(
        invalidPaths,
      );
    }
  });

  test("rejects an active key absent from the ring", () => {
    try {
      parseMasterKeyRing(
        JSON.stringify({ "mk-a": KEY_A.toString("base64url") }),
        "mk-b",
      );
      throw new Error("Expected active key validation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(DomainValidationError);
      expect((error as DomainValidationError).invalidPaths).toEqual([
        "activeMasterKeyId",
      ]);
    }
  });
});

describe("provider credential store", () => {
  test("resolves only referenced records and returns a redacted handle", () => {
    const document = parseProviderCredentialDocument(
      {
        version: 1,
        credentials: [
          encrypt("cred-a", "a-secret", "mk-a", KEY_A, 1),
          encrypt("cred-b", "b-secret", "mk-b", KEY_B, 2),
        ],
      },
      ring,
    );
    const store = createProviderCredentialStore(document, ring);

    expect(store.size).toBe(2);
    expect(store.has("cred-a")).toBe(true);
    expect(store.has("missing")).toBe(false);
    expect(store.resolve("cred-a").reveal()).toBe("a-secret");
    expect(store.resolve("cred-b").reveal()).toBe("b-secret");
    expect(() => store.resolve("missing")).toThrow(CredentialResolutionError);
  });

  test("renders a resolved credential as redacted in every representation", () => {
    const handle = new ResolvedProviderCredential(SECRET);

    expect(handle.reveal()).toBe(SECRET);
    expect(handle.toString()).toBe("[REDACTED]");
    expect(handle.toJSON()).toBe("[REDACTED]");
    expect(String(handle)).toBe("[REDACTED]");
    expect(JSON.stringify(handle)).toBe('"[REDACTED]"');
    expect(JSON.stringify({ credential: handle })).toBe(
      '{"credential":"[REDACTED]"}',
    );
    expect(inspect(handle)).toBe("[REDACTED]");
    expect(Object.keys(handle)).toEqual([]);
    expect(Object.isFrozen(handle)).toBe(true);
    expect(JSON.stringify(handle)).not.toContain(SECRET);
  });

  test("fails closed when a stored record no longer authenticates", () => {
    const record = encrypt("cred-a");
    const tampered = {
      ...record,
      tag: Buffer.alloc(16, 9).toString("base64url"),
    };
    const document = parseProviderCredentialDocument(
      { version: 1, credentials: [tampered] },
      ring,
    );
    const store = createProviderCredentialStore(document, ring);

    expect(() => store.resolve("cred-a")).toThrow(CredentialResolutionError);
  });
});

test("the credential identifier pattern matches the specification", () => {
  expect(CREDENTIAL_ID_PATTERN.test("cred-primary")).toBe(true);
  expect(CREDENTIAL_ID_PATTERN.test("a".repeat(64))).toBe(true);
  expect(CREDENTIAL_ID_PATTERN.test("a".repeat(65))).toBe(false);
  expect(CREDENTIAL_ID_PATTERN.test("Cred-primary")).toBe(false);
});

describe("provider credential store loading", () => {
  async function expectConfigError(
    run: () => Promise<unknown>,
    invalidPaths: readonly string[],
  ): Promise<void> {
    try {
      await run();
      throw new Error("Expected credential store loading to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderCredentialConfigError);
      const configError = error as ProviderCredentialConfigError;
      expect(configError.variable).toBe("PROVIDER_CREDENTIALS_FILE");
      expect(configError.invalidPaths).toEqual(invalidPaths);
    }
  }

  test("loads a valid credential file without producing plaintext", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "credentials.json");
      await fs.writeFile(filePath, documentText([encrypt("cred-a")]), {
        mode: 0o600,
      });

      const store = await initializeProviderCredentialStore({
        filePath,
        masterKeyRing: ring,
      });

      expect(store.size).toBe(1);
      expect(store.has("cred-a")).toBe(true);
      expect(store.resolve("cred-a").reveal()).toBe(SECRET);
    });
  });

  test("rejects a missing credential file without disclosing the path", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "missing-credentials.json");

      await expectConfigError(
        () =>
          initializeProviderCredentialStore({ filePath, masterKeyRing: ring }),
        ["file"],
      );
      try {
        await initializeProviderCredentialStore({
          filePath,
          masterKeyRing: ring,
        });
      } catch (error) {
        expect((error as Error).message).not.toContain(filePath);
      }
    });
  });

  test("rejects malformed JSON and an unsupported envelope", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "credentials.json");

      await fs.writeFile(filePath, "{", "utf8");
      await expectConfigError(
        () =>
          initializeProviderCredentialStore({ filePath, masterKeyRing: ring }),
        ["json"],
      );

      await fs.writeFile(
        filePath,
        JSON.stringify({ version: 2, credentials: [encrypt("cred-a")] }),
        "utf8",
      );
      await expectConfigError(
        () =>
          initializeProviderCredentialStore({ filePath, masterKeyRing: ring }),
        ["version"],
      );
    });
  });

  test("rejects a record whose master key is absent from the ring", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "credentials.json");
      await fs.writeFile(
        filePath,
        JSON.stringify({
          version: 1,
          credentials: [encrypt("cred-a", SECRET, "mk-missing")],
        }),
        "utf8",
      );

      await expectConfigError(
        () =>
          initializeProviderCredentialStore({ filePath, masterKeyRing: ring }),
        ["credentials[0].keyId"],
      );
    });
  });

  test("rejects an oversized or non-file credential path", async () => {
    await withTempDir(async (directory) => {
      const filePath = path.join(directory, "credentials.json");
      await fs.writeFile(
        filePath,
        Buffer.alloc(MAX_PROVIDER_CREDENTIAL_FILE_BYTES + 1, 0x20),
      );
      await expectConfigError(
        () =>
          initializeProviderCredentialStore({ filePath, masterKeyRing: ring }),
        ["file"],
      );

      await expectConfigError(
        () =>
          initializeProviderCredentialStore({
            filePath: directory,
            masterKeyRing: ring,
          }),
        ["file"],
      );
    });
  });
});
