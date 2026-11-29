import { describe, expect, test } from "bun:test";

import { createModelDeployment } from "../src/domain/model-deployment.js";
import { DomainValidationError } from "../src/domain/validation.js";

function validDeployment(overrides: Record<string, unknown> = {}): unknown {
  return {
    deploymentId: "deployment-1",
    adapterId: "mock",
    providerModelId: "model-a",
    capabilities: ["generation"],
    contextWindowTokens: 8_192,
    enabled: true,
    prices: {
      currency: "USD",
      unit: "micros_per_million_tokens",
      input: 100,
      output: 200,
      cacheRead: 10,
    },
    ...overrides,
  };
}

function expectInvalidDeployment(
  input: unknown,
  invalidPaths: readonly string[],
): void {
  try {
    createModelDeployment(input);
    throw new Error("Expected deployment construction to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(DomainValidationError);
    expect((error as DomainValidationError).invalidPaths).toEqual(invalidPaths);
  }
}

describe("createModelDeployment", () => {
  test.each([0, 100, Number.MAX_SAFE_INTEGER])(
    "accepts fixed-unit price %s",
    (rate) => {
      const prices = {
        currency: "USD",
        unit: "micros_per_million_tokens",
        input: rate,
        output: rate,
        cacheRead: rate,
      };
      expect(createModelDeployment(validDeployment({ prices })).prices).toEqual(
        prices,
      );
    },
  );

  test.each(["input", "output", "cacheRead"] as const)(
    "validates every %s rate",
    (key) => {
      for (const value of [
        undefined,
        -1,
        0.5,
        Infinity,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        expectInvalidDeployment(
          validDeployment({
            prices: {
              currency: "USD",
              unit: "micros_per_million_tokens",
              input: 0,
              output: 0,
              cacheRead: 0,
              [key]: value,
            },
          }),
          [`prices.${key}`],
        );
      }
    },
  );

  test("rejects currency, unit, and provider-specific prices", () => {
    expectInvalidDeployment(
      validDeployment({
        prices: {
          currency: "usd",
          unit: "tokens",
          input: 0,
          output: 0,
          cacheRead: 0,
          providerRate: 4,
        },
      }),
      ["prices.providerRate", "prices.currency", "prices.unit"],
    );
  });

  test("rejects an unsupported currency code", () => {
    expectInvalidDeployment(
      validDeployment({
        prices: {
          currency: "FOO",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 0,
          cacheRead: 0,
        },
      }),
      ["prices.currency"],
    );
  });
  test("keeps deployments distinct when adapter and provider model match", () => {
    const first = createModelDeployment(validDeployment());
    const second = createModelDeployment(
      validDeployment({ deploymentId: "deployment-2" }),
    );

    expect(first.adapterId).toBe(second.adapterId);
    expect(first.providerModelId).toBe(second.providerModelId);
    expect(first.deploymentId).not.toBe(second.deploymentId);
  });

  test.each(["deploymentId", "adapterId", "providerModelId"] as const)(
    "rejects a blank %s",
    (field) => {
      expectInvalidDeployment(validDeployment({ [field]: "  " }), [field]);
    },
  );

  test("uses explicit neutral capabilities", () => {
    const deployment = createModelDeployment(
      validDeployment({ capabilities: ["generation", "streaming"] }),
    );

    expect(deployment.capabilities).toEqual(["generation", "streaming"]);
  });

  test.each([
    [[], ["capabilities"]],
    [["vision"], ["capabilities[0]"]],
    [["generation", "generation"], ["capabilities[1]"]],
  ] as const)(
    "rejects invalid capabilities: %j",
    (capabilities, invalidPaths) => {
      expectInvalidDeployment(validDeployment({ capabilities }), invalidPaths);
    },
  );

  test("rejects provider-specific deployment fields", () => {
    expectInvalidDeployment(
      validDeployment({ awsRegion: "us-east-1", openaiOrganization: "org" }),
      ["awsRegion", "openaiOrganization"],
    );
  });

  test.each([0, -1, 1.5, Number.POSITIVE_INFINITY])(
    "rejects invalid context windows: %s",
    (contextWindowTokens) => {
      expectInvalidDeployment(validDeployment({ contextWindowTokens }), [
        "contextWindowTokens",
      ]);
    },
  );

  test.each([undefined, null, "true", 1, 0])(
    "rejects invalid enablement: %j",
    (enabled) => {
      expectInvalidDeployment(validDeployment({ enabled }), ["enabled"]);
    },
  );

  test.each([true, false])("accepts explicit enablement %s", (enabled) => {
    expect(createModelDeployment(validDeployment({ enabled })).enabled).toBe(
      enabled,
    );
  });

  test("accepts the positive context-window boundary", () => {
    expect(
      createModelDeployment(validDeployment({ contextWindowTokens: 1 }))
        .contextWindowTokens,
    ).toBe(1);
  });

  test("accepts an optional deployment-owned credential reference", () => {
    const deployment = createModelDeployment(
      validDeployment({ credentialId: "cred-primary" }),
    );

    expect(deployment.credentialId).toBe("cred-primary");
    expect(Object.isFrozen(deployment)).toBe(true);
  });

  test("accepts a deployment without a credential reference", () => {
    expect(
      createModelDeployment(validDeployment()).credentialId,
    ).toBeUndefined();
  });

  test.each([
    "",
    "Cred-Primary",
    "cred_primary",
    "cred primary",
    "a".repeat(65),
    undefined,
    1,
  ])("rejects a malformed credential reference: %j", (credentialId) => {
    expectInvalidDeployment(validDeployment({ credentialId }), [
      "credentialId",
    ]);
  });

  test.each(["apiKey", "credential", "secret", "token"])(
    "rejects a plaintext credential field named %s",
    (field) => {
      expectInvalidDeployment(
        validDeployment({ [field]: "PLAINTEXT-SENTINEL" }),
        [field],
      );
    },
  );

  test("copies and freezes the deployment and capabilities", () => {
    const capabilities = ["generation"];
    const deployment = createModelDeployment(validDeployment({ capabilities }));

    capabilities.push("streaming");

    expect(deployment.capabilities).toEqual(["generation"]);
    expect(Object.isFrozen(deployment)).toBe(true);
    expect(Object.isFrozen(deployment.capabilities)).toBe(true);
    expect(Object.isFrozen(deployment.prices)).toBe(true);
  });
});
