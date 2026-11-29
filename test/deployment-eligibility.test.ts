import { describe, expect, test } from "bun:test";

import { createDeploymentCatalog } from "../src/domain/deployment-catalog.js";
import {
  createDeploymentRouter,
  estimateContextTokens,
  estimateRequestTokens,
} from "../src/domain/deployment-eligibility.js";
import type { ProviderAdapter } from "../src/domain/provider-adapter.js";
import { createGenerationRequest } from "../src/domain/provider-contracts.js";

function request(content: string, maxOutputTokens?: number) {
  return createGenerationRequest({
    messages: [{ role: "user", content }],
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
  });
}

function deployment(
  deploymentId: string,
  overrides: Record<string, unknown> = {},
): unknown {
  return {
    deploymentId,
    adapterId: "mock",
    providerModelId: "model",
    capabilities: ["generation", "streaming"],
    contextWindowTokens: 100_000,
    prices: {
      currency: "USD",
      unit: "micros_per_million_tokens",
      input: 0,
      output: 0,
      cacheRead: 0,
    },
    enabled: true,
    ...overrides,
  };
}

function adapter(options: { stream?: boolean } = {}): ProviderAdapter {
  const base: ProviderAdapter = {
    async generate() {
      throw new Error("not invoked in eligibility tests");
    },
  };
  if (options.stream === false) return base;
  return {
    ...base,
    async *stream() {
      // Selection tests never iterate.
    },
  };
}

function router(
  deployments: readonly unknown[],
  adapters: ReadonlyMap<string, ProviderAdapter> = new Map([
    ["mock", adapter()],
  ]),
) {
  return createDeploymentRouter(
    createDeploymentCatalog({ deployments, adapters }),
  );
}

const generation = {
  capabilities: ["generation"],
  contextTokens: 100,
  request: request("Hello"),
} as const;
const streaming = {
  capabilities: ["generation", "streaming"],
  contextTokens: 100,
  request: request("Hello"),
} as const;

describe("estimateContextTokens", () => {
  test("counts content bytes, message framing, and the supplied output limit", () => {
    expect(estimateContextTokens(request("Hello", 100))).toBe(109);
  });

  test("uses UTF-8 byte length for multi-byte content", () => {
    expect(estimateContextTokens(request("é", 10))).toBe(16);
  });

  test("counts framing for every message", () => {
    const input = createGenerationRequest({
      messages: [
        { role: "system", content: "a" },
        { role: "user", content: "b" },
      ],
      maxOutputTokens: 10,
    });

    expect(estimateContextTokens(input)).toBe(20);
  });

  test("reserves 8192 output tokens when the limit is omitted", () => {
    expect(estimateContextTokens(request("Hello"))).toBe(8_201);
  });
});

describe("estimateRequestTokens", () => {
  test("uses UTF-8 byte length for multi-byte content", () => {
    const tokens = estimateRequestTokens(request("é"));

    expect(tokens.inputTokens).toBe(6);
    expect(tokens.outputTokens).toBe(8_192);
  });

  test("uses the supplied output limit and reserves nothing extra", () => {
    const tokens = estimateRequestTokens(request("Hello", 16));

    expect(tokens.outputTokens).toBe(16);
    expect(tokens.inputTokens).toBe(9);
  });

  test("reports zero cache-read tokens when no cache hit is known", () => {
    expect(estimateRequestTokens(request("Hello")).cacheReadTokens).toBe(0);
  });
});

describe("createDeploymentRouter", () => {
  test("selects the first eligible deployment in catalog order", () => {
    const selected = router([deployment("first"), deployment("second")]).select(
      generation,
    );

    expect(selected?.deployment.deploymentId).toBe("first");
    expect(selected?.adapter).toBeDefined();
  });

  test("skips a disabled deployment", () => {
    const selected = router([
      deployment("disabled", { enabled: false }),
      deployment("enabled"),
    ]).select(generation);

    expect(selected?.deployment.deploymentId).toBe("enabled");
  });

  test("requires the declared streaming capability", () => {
    expect(
      router([
        deployment("text-only", { capabilities: ["generation"] }),
      ]).select(streaming),
    ).toBeUndefined();
  });

  test("requires the adapter streaming operation", () => {
    expect(
      router(
        [deployment("declared")],
        new Map([["mock", adapter({ stream: false })]]),
      ).select(streaming),
    ).toBeUndefined();
  });

  test("requires the generation capability", () => {
    expect(
      router([
        deployment("no-generation", { capabilities: ["streaming"] }),
      ]).select(generation),
    ).toBeUndefined();
  });

  test("accepts the exact context boundary", () => {
    const input = request("Hello", 100);
    const selected = router([
      deployment("exact", {
        contextWindowTokens: estimateContextTokens(input),
      }),
    ]).select({
      capabilities: ["generation"],
      contextTokens: estimateContextTokens(input),
      request: input,
    });

    expect(selected?.deployment.deploymentId).toBe("exact");
  });

  test("rejects one token over the context boundary", () => {
    const input = request("Hello", 100);
    const estimate = estimateContextTokens(input);
    expect(
      router([
        deployment("too-small", { contextWindowTokens: estimate - 1 }),
      ]).select({
        capabilities: ["generation"],
        contextTokens: estimate,
        request: input,
      }),
    ).toBeUndefined();
  });

  test("reserves 8192 tokens when the output limit is omitted", () => {
    const input = request("Hello");
    const estimate = estimateContextTokens(input);

    expect(
      router([deployment("exact", { contextWindowTokens: estimate })]).select({
        capabilities: ["generation"],
        contextTokens: estimate,
        request: input,
      })?.deployment.deploymentId,
    ).toBe("exact");
    expect(
      router([
        deployment("too-small", { contextWindowTokens: estimate - 1 }),
      ]).select({
        capabilities: ["generation"],
        contextTokens: estimate,
        request: input,
      }),
    ).toBeUndefined();
  });

  test("reports no eligible deployment", () => {
    expect(
      router([
        deployment("disabled", { enabled: false }),
        deployment("small", { contextWindowTokens: 1 }),
      ]).select(generation),
    ).toBeUndefined();
  });

  test("selects the eligible deployment with the lowest estimated cost", () => {
    const selected = router([
      deployment("expensive", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 200,
          cacheRead: 0,
        },
      }),
      deployment("cheap", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 100,
          cacheRead: 0,
        },
      }),
    ]).select(generation);

    expect(selected?.deployment.deploymentId).toBe("cheap");
  });

  test("does not select an ineligible cheaper deployment", () => {
    const selected = router([
      deployment("cheap-disabled", {
        enabled: false,
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 1,
          cacheRead: 0,
        },
      }),
      deployment("eligible", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 100,
          cacheRead: 0,
        },
      }),
    ]).select(generation);

    expect(selected?.deployment.deploymentId).toBe("eligible");
  });

  test("breaks equal estimated cost by catalog position", () => {
    const selected = router([deployment("first"), deployment("second")]).select(
      generation,
    );

    expect(selected?.deployment.deploymentId).toBe("first");
  });

  test("does not use provider identity to break cost ties", () => {
    const selected = router(
      [
        deployment("first", { adapterId: "z-provider" }),
        deployment("second", { adapterId: "a-provider" }),
      ],
      new Map([
        ["z-provider", adapter()],
        ["a-provider", adapter()],
      ]),
    ).select(generation);

    expect(selected?.deployment.deploymentId).toBe("first");
  });

  test("request content makes the lower input-rate deployment win", () => {
    const requestInput = createGenerationRequest({
      messages: [{ role: "user", content: "hello" }],
    });
    const selected = router([
      deployment("input-expensive", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 10,
          output: 0,
          cacheRead: 0,
        },
      }),
      deployment("input-cheap", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 1,
          output: 0,
          cacheRead: 0,
        },
      }),
    ]).select({
      capabilities: ["generation"],
      contextTokens: estimateContextTokens(requestInput),
      request: requestInput,
    });

    expect(selected?.deployment.deploymentId).toBe("input-cheap");
  });

  test("supplied output limit flips the cost winner", () => {
    const cheapOutput = createGenerationRequest({
      messages: [{ role: "user", content: "hi" }],
      maxOutputTokens: 1,
    });
    const expensiveOutput = createGenerationRequest({
      messages: [{ role: "user", content: "hi" }],
      maxOutputTokens: 1000,
    });

    const first = router([
      deployment("input-cheap-output-expensive", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 1,
          output: 100,
          cacheRead: 0,
        },
      }),
      deployment("input-expensive-output-cheap", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 100,
          output: 1,
          cacheRead: 0,
        },
      }),
    ]);

    expect(
      first.select({
        capabilities: ["generation"],
        contextTokens: estimateContextTokens(cheapOutput),
        request: cheapOutput,
      })?.deployment.deploymentId,
    ).toBe("input-cheap-output-expensive");
    expect(
      first.select({
        capabilities: ["generation"],
        contextTokens: estimateContextTokens(expensiveOutput),
        request: expensiveOutput,
      })?.deployment.deploymentId,
    ).toBe("input-expensive-output-cheap");
  });

  test("selection invokes no adapter methods", () => {
    let generateCalls = 0;
    let streamCalls = 0;
    const countingAdapter: ProviderAdapter = {
      async generate() {
        generateCalls += 1;
        throw new Error("not invoked");
      },
      async *stream() {
        streamCalls += 1;
        yield* [];
      },
    };
    const selected = createDeploymentRouter(
      createDeploymentCatalog({
        deployments: [deployment("only")],
        adapters: new Map([["mock", countingAdapter]]),
      }),
    ).select(generation);

    expect(selected?.deployment.deploymentId).toBe("only");
    expect(generateCalls).toBe(0);
    expect(streamCalls).toBe(0);
  });

  test("streaming and non-streaming requirements select the same deployment", () => {
    const deployments = [
      deployment("expensive", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 200,
          cacheRead: 0,
        },
      }),
      deployment("cheap", {
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 100,
          cacheRead: 0,
        },
      }),
    ];
    const subject = router(deployments);

    expect(subject.select(generation)?.deployment.deploymentId).toBe("cheap");
    expect(subject.select(streaming)?.deployment.deploymentId).toBe("cheap");
  });
});
