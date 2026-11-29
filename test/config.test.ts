import { describe, expect, test } from "bun:test";

import {
  loadRuntimeConfig,
  RuntimeConfigError,
  type RuntimeEnvironment,
} from "../src/config.js";

function expectInvalid(
  environment: RuntimeEnvironment,
  invalidVariables: readonly string[],
): void {
  try {
    loadRuntimeConfig(environment);
    throw new Error("Expected runtime configuration to be rejected");
  } catch (error) {
    expect(error).toBeInstanceOf(RuntimeConfigError);
    expect((error as RuntimeConfigError).invalidVariables).toEqual(
      invalidVariables,
    );
  }
}

describe("loadRuntimeConfig", () => {
  test("uses defaults when supported variables are absent", () => {
    const config = loadRuntimeConfig({});

    expect(config).toEqual({
      host: "0.0.0.0",
      port: 3000,
      shutdownGraceMs: 10_000,
      requestTimeoutMs: 30_000,
      resilience: {
        maxAttempts: 3,
        failureThreshold: 5,
        failureWindowMs: 60_000,
        resetTimeoutMs: 30_000,
        halfOpenProbeLimit: 1,
      },
    });
    expect(Object.isFrozen(config)).toBe(true);
  });

  test("loads valid overrides including TENANT_KEYS_FILE", () => {
    expect(
      loadRuntimeConfig({
        HOST: "127.0.0.1",
        PORT: "8080",
        SHUTDOWN_GRACE_MS: "2500",
        REQUEST_TIMEOUT_MS: "45000",
        TENANT_KEYS_FILE: "./data/tenant-keys.json",
      }),
    ).toEqual({
      host: "127.0.0.1",
      port: 8080,
      shutdownGraceMs: 2500,
      requestTimeoutMs: 45_000,
      tenantKeysFile: "./data/tenant-keys.json",
      resilience: {
        maxAttempts: 3,
        failureThreshold: 5,
        failureWindowMs: 60_000,
        resetTimeoutMs: 30_000,
        halfOpenProbeLimit: 1,
      },
    });
  });

  test("trims supported values before validation", () => {
    expect(
      loadRuntimeConfig({
        HOST: "  localhost  ",
        PORT: " 3001 ",
        SHUTDOWN_GRACE_MS: " 5000\t",
        REQUEST_TIMEOUT_MS: " 20000\t",
        TENANT_KEYS_FILE: "  /var/lib/tokentoll/keys.json \n",
      }),
    ).toEqual({
      host: "localhost",
      port: 3001,
      shutdownGraceMs: 5000,
      requestTimeoutMs: 20_000,
      tenantKeysFile: "/var/lib/tokentoll/keys.json",
      resilience: {
        maxAttempts: 3,
        failureThreshold: 5,
        failureWindowMs: 60_000,
        resetTimeoutMs: 30_000,
        halfOpenProbeLimit: 1,
      },
    });
  });

  test.each([
    ["PORT", "1", 1],
    ["PORT", "65535", 65_535],
    ["SHUTDOWN_GRACE_MS", "1", 1],
    ["SHUTDOWN_GRACE_MS", "60000", 60_000],
    ["REQUEST_TIMEOUT_MS", "1", 1],
    ["REQUEST_TIMEOUT_MS", "300000", 300_000],
  ] as const)("accepts the %s boundary %s", (variable, value, expected) => {
    const config = loadRuntimeConfig({ [variable]: value });
    const actual =
      variable === "PORT"
        ? config.port
        : variable === "SHUTDOWN_GRACE_MS"
          ? config.shutdownGraceMs
          : config.requestTimeoutMs;

    expect(actual).toBe(expected);
  });

  test.each([
    ["PORT", "0"],
    ["PORT", "65536"],
    ["SHUTDOWN_GRACE_MS", "0"],
    ["SHUTDOWN_GRACE_MS", "60001"],
    ["REQUEST_TIMEOUT_MS", "0"],
    ["REQUEST_TIMEOUT_MS", "300001"],
  ] as const)("rejects the %s out-of-range boundary %s", (variable, value) => {
    expectInvalid({ [variable]: value }, [variable]);
  });

  test.each([
    ["PORT", "not-a-number"],
    ["PORT", "1.5"],
    ["PORT", "-1"],
    ["PORT", "+1"],
    ["PORT", "1e3"],
    ["PORT", "0x10"],
    ["SHUTDOWN_GRACE_MS", "not-a-number"],
    ["SHUTDOWN_GRACE_MS", "1.5"],
    ["SHUTDOWN_GRACE_MS", "-1"],
    ["SHUTDOWN_GRACE_MS", "+1"],
    ["SHUTDOWN_GRACE_MS", "1e3"],
    ["SHUTDOWN_GRACE_MS", "0x10"],
    ["REQUEST_TIMEOUT_MS", "not-a-number"],
    ["REQUEST_TIMEOUT_MS", "1.5"],
    ["REQUEST_TIMEOUT_MS", "-1"],
    ["REQUEST_TIMEOUT_MS", "+1"],
    ["REQUEST_TIMEOUT_MS", "1e3"],
    ["REQUEST_TIMEOUT_MS", "0x10"],
    ["REQUEST_TIMEOUT_MS", ""],
  ] as const)(
    "rejects invalid integer syntax for %s: %s",
    (variable, value) => {
      expectInvalid({ [variable]: value }, [variable]);
    },
  );

  test.each(["", " ", "\t\n"])("rejects an empty host: %j", (host) => {
    expectInvalid({ HOST: host }, ["HOST"]);
  });

  test.each(["", " ", "\t\n", "/tmp/keys\0.json"])(
    "rejects an empty or NUL-containing TENANT_KEYS_FILE: %j",
    (filePath) => {
      try {
        loadRuntimeConfig({ TENANT_KEYS_FILE: filePath });
        throw new Error("Expected runtime configuration to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(RuntimeConfigError);
        const configError = error as RuntimeConfigError;
        expect(configError.invalidVariables).toEqual(["TENANT_KEYS_FILE"]);
        expect(configError.message).toBe(
          "Invalid runtime configuration: TENANT_KEYS_FILE",
        );
        expect(configError.message).not.toContain("/tmp/keys");
      }
    },
  );

  test("loads and trims USAGE_TELEMETRY_FILE", () => {
    const config = loadRuntimeConfig({
      USAGE_TELEMETRY_FILE: "  ./data/usage.jsonl \n",
    });

    expect(config.usageTelemetryFile).toBe("./data/usage.jsonl");
    expect(Object.isFrozen(config)).toBe(true);
  });

  test("telemetry is disabled when USAGE_TELEMETRY_FILE is absent", () => {
    const config = loadRuntimeConfig({});

    expect("usageTelemetryFile" in config).toBe(false);
  });

  test.each(["", " ", "\t\n", "/tmp/usage\0.jsonl"])(
    "rejects an empty or NUL-containing USAGE_TELEMETRY_FILE: %j",
    (filePath) => {
      try {
        loadRuntimeConfig({ USAGE_TELEMETRY_FILE: filePath });
        throw new Error("Expected runtime configuration to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(RuntimeConfigError);
        const configError = error as RuntimeConfigError;
        expect(configError.invalidVariables).toEqual(["USAGE_TELEMETRY_FILE"]);
        expect(configError.message).toBe(
          "Invalid runtime configuration: USAGE_TELEMETRY_FILE",
        );
        expect(configError.message).not.toContain("/tmp/usage");
      }
    },
  );

  test("reports multiple invalid supported variables together", () => {
    expectInvalid(
      {
        HOST: " ",
        PORT: "65536",
        SHUTDOWN_GRACE_MS: "1.5",
        TENANT_KEYS_FILE: "   ",
      },
      ["HOST", "PORT", "SHUTDOWN_GRACE_MS", "TENANT_KEYS_FILE"],
    );
  });

  test("configuration diagnostics omit environment keys and values", () => {
    const unrelatedKey = "UNRELATED_SECRET";
    const unrelatedValue = "do-not-disclose";

    try {
      loadRuntimeConfig({
        PORT: "invalid-port-value",
        [unrelatedKey]: unrelatedValue,
      });
      throw new Error("Expected runtime configuration to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(RuntimeConfigError);

      const configError = error as RuntimeConfigError;
      expect(configError.invalidVariables).toEqual(["PORT"]);
      expect(configError.message).toBe("Invalid runtime configuration: PORT");
      expect(configError.message).not.toContain("invalid-port-value");
      expect(configError.message).not.toContain(unrelatedKey);
      expect(configError.message).not.toContain(unrelatedValue);
    }
  });

  test("the structured invalid-variable list cannot be mutated", () => {
    try {
      loadRuntimeConfig({ PORT: "0" });
      throw new Error("Expected runtime configuration to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(RuntimeConfigError);
      expect(
        Object.isFrozen((error as RuntimeConfigError).invalidVariables),
      ).toBe(true);
    }
  });

  describe("provider credentials", () => {
    const masterKey = Buffer.alloc(32, 7).toString("base64url");
    const validEnvironment = {
      PROVIDER_CREDENTIALS_FILE: "./data/provider-credentials.json",
      PROVIDER_CREDENTIALS_MASTER_KEYS: JSON.stringify({ "mk-a": masterKey }),
      PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID: "mk-a",
    } as const;

    test("are disabled when all three variables are absent", () => {
      expect(loadRuntimeConfig({}).providerCredentials).toBeUndefined();
    });

    test("loads a valid file path, key ring, and active key", () => {
      const config = loadRuntimeConfig({
        ...validEnvironment,
        PROVIDER_CREDENTIALS_FILE: "  ./data/provider-credentials.json  ",
        PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID: "  mk-a  ",
      });

      expect(config.providerCredentials?.file).toBe(
        "./data/provider-credentials.json",
      );
      expect(config.providerCredentials?.masterKeyRing.activeKeyId).toBe(
        "mk-a",
      );
      expect(
        config.providerCredentials?.masterKeyRing.keys.get("mk-a"),
      ).toEqual(Buffer.alloc(32, 7));
      expect(Object.isFrozen(config.providerCredentials)).toBe(true);
    });

    test.each([
      [["PROVIDER_CREDENTIALS_FILE"]],
      [["PROVIDER_CREDENTIALS_MASTER_KEYS"]],
      [["PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID"]],
      [["PROVIDER_CREDENTIALS_FILE", "PROVIDER_CREDENTIALS_MASTER_KEYS"]],
      [
        [
          "PROVIDER_CREDENTIALS_FILE",
          "PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID",
        ],
      ],
      [
        [
          "PROVIDER_CREDENTIALS_MASTER_KEYS",
          "PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID",
        ],
      ],
    ] as const)("reject partial configuration %j", (variables) => {
      const environment: Record<string, string> = {};
      for (const variable of variables) {
        environment[variable] = validEnvironment[variable];
      }

      expectInvalid(environment, variables);
    });

    test("reject invalid master-key JSON", () => {
      expectInvalid(
        {
          ...validEnvironment,
          PROVIDER_CREDENTIALS_MASTER_KEYS: "{",
        },
        ["PROVIDER_CREDENTIALS_MASTER_KEYS"],
      );
    });

    test.each([
      JSON.stringify({ MK_A: masterKey }),
      JSON.stringify({ "mk-a": Buffer.alloc(16, 1).toString("base64url") }),
      JSON.stringify({}),
      JSON.stringify({
        "mk-a": masterKey,
        "mk-b": masterKey,
        "mk-c": masterKey,
        "mk-d": masterKey,
        "mk-e": masterKey,
      }),
    ])("reject an invalid master-key ring: %s", (masterKeys) => {
      expectInvalid(
        {
          ...validEnvironment,
          PROVIDER_CREDENTIALS_MASTER_KEYS: masterKeys,
        },
        ["PROVIDER_CREDENTIALS_MASTER_KEYS"],
      );
    });

    test("rejects an active key absent from the ring", () => {
      expectInvalid(
        {
          ...validEnvironment,
          PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID: "mk-missing",
        },
        ["PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID"],
      );
    });

    test.each(["", " ", "\t\n", "/tmp/credentials\0.json"])(
      "rejects an invalid credential file path: %j",
      (file) => {
        expectInvalid(
          { ...validEnvironment, PROVIDER_CREDENTIALS_FILE: file },
          ["PROVIDER_CREDENTIALS_FILE"],
        );
      },
    );

    test("diagnostics omit key values and file paths", () => {
      const sentinel = "MASTER-KEY-SENTINEL";
      const secretPath = "/sentinel-path/credentials.json";

      try {
        loadRuntimeConfig({
          ...validEnvironment,
          PROVIDER_CREDENTIALS_FILE: secretPath,
          PROVIDER_CREDENTIALS_MASTER_KEYS: JSON.stringify({
            "mk-a": sentinel,
          }),
        });
        throw new Error("Expected runtime configuration to be rejected");
      } catch (error) {
        expect(error).toBeInstanceOf(RuntimeConfigError);
        const configError = error as RuntimeConfigError;
        expect(configError.invalidVariables).toEqual([
          "PROVIDER_CREDENTIALS_MASTER_KEYS",
        ]);
        expect(configError.message).not.toContain(sentinel);
        expect(configError.message).not.toContain(secretPath);
        expect(configError.message).not.toContain("credentials.json");
      }
    });
  });
});
