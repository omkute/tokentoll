import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  calculateProjectedCost,
  calculateTokenCost,
  type TokenCost,
} from "../src/domain/deployment-pricing.js";
import {
  estimateRequestTokens,
  type RequestTokenEstimate,
} from "../src/domain/deployment-eligibility.js";
import {
  createModelDeployment,
  type ModelDeployment,
  type TokenPrices,
} from "../src/domain/model-deployment.js";
import type { ProviderAdapter } from "../src/domain/provider-adapter.js";
import {
  createGenerationRequest,
  createGenerationResponse,
  createStreamEvent,
  NormalizedProviderError,
  type NormalizedStreamEvent,
  type NormalizedUsage,
} from "../src/domain/provider-contracts.js";
import type { TokenAccountingRecord } from "../src/domain/token-accounting.js";
import { createTokenAccountingRecord } from "../src/domain/token-accounting.js";
import { createTestApp, TEST_AUTHORIZATION } from "./tenant-fixtures.js";

const MOCK_DEPLOYMENT_PRICES: TokenPrices = Object.freeze({
  currency: "USD",
  unit: "micros_per_million_tokens",
  input: 1_000_000,
  output: 2_000_000,
  cacheRead: 250_000,
});

const USAGE: NormalizedUsage = Object.freeze({
  inputTokens: 1_000,
  outputTokens: 100,
  cacheReadTokens: 400,
});

function prices(overrides: Partial<TokenPrices> = {}): TokenPrices {
  return Object.freeze({ ...MOCK_DEPLOYMENT_PRICES, ...overrides });
}

function usage(overrides: Partial<NormalizedUsage> = {}): NormalizedUsage {
  return Object.freeze({ ...USAGE, ...overrides });
}

function costOf(
  priceInput: TokenPrices,
  usageInput: NormalizedUsage,
): TokenCost | undefined {
  return calculateTokenCost(priceInput, usageInput);
}

describe("configured cost for completed usage", () => {
  test("prices non-cached input, cache-read input, and output at their own rates", () => {
    const cost = costOf(prices(), usage());

    expect(cost).toEqual({
      currency: "USD",
      unit: "micros",
      totalMicros: 900,
    });
    expect(Object.isFrozen(cost)).toBe(true);
  });

  test("does not double charge cache-read input at the input rate", () => {
    const cost = costOf(
      prices(),
      usage({ inputTokens: 1_000, cacheReadTokens: 400 }),
    );

    // 600 * 1,000,000 + 400 * 250,000 + 100 * 2,000,000 = 900,000,000.
    expect(cost?.totalMicros).toBe(900);
    // Charging all input at the input rate would be 1,300 micros.
    expect(cost?.totalMicros).not.toBe(1_300);
  });

  test("charges all input at the cache-read rate when every input token is cached", () => {
    const cost = costOf(
      prices(),
      usage({ inputTokens: 1_000, cacheReadTokens: 1_000, outputTokens: 100 }),
    );

    expect(cost?.totalMicros).toBe(450);
  });

  test("charges all input at the input rate when no input token is cached", () => {
    const cost = costOf(
      prices(),
      usage({ inputTokens: 1_000, cacheReadTokens: 0, outputTokens: 100 }),
    );

    expect(cost?.totalMicros).toBe(1_200);
  });

  test("repeated computation is identical and provider-independent", () => {
    const first = costOf(prices(), usage());
    const second = costOf(prices(), usage());

    expect(first).toEqual(second);
    expect(first).not.toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(second)).toBe(true);
  });
});

describe("ceiling rounding to whole micros", () => {
  test("leaves an exact whole micro unchanged", () => {
    const cost = costOf(prices({ input: 1_000_000, output: 0, cacheRead: 0 }), {
      inputTokens: 1,
      outputTokens: 0,
      cacheReadTokens: 0,
    });

    expect(cost?.totalMicros).toBe(1);
  });

  test("rounds a fractional micro up once on the total", () => {
    const cost = costOf(prices({ input: 1_500_000, output: 0, cacheRead: 0 }), {
      inputTokens: 1,
      outputTokens: 0,
      cacheReadTokens: 0,
    });

    expect(cost?.totalMicros).toBe(2);
  });

  test("rounds a sub-micro cost up to one micro", () => {
    const cost = costOf(prices({ input: 1, output: 0, cacheRead: 0 }), {
      inputTokens: 1,
      outputTokens: 0,
      cacheReadTokens: 0,
    });

    expect(cost?.totalMicros).toBe(1);
  });

  test("keeps a computed zero present for zero rates", () => {
    const cost = costOf(prices({ input: 0, output: 0, cacheRead: 0 }), usage());

    expect(cost).toEqual({
      currency: "USD",
      unit: "micros",
      totalMicros: 0,
    });
  });

  test("keeps a computed zero present for zero tokens", () => {
    const cost = costOf(prices(), {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
    });

    expect(cost?.totalMicros).toBe(0);
  });
});

describe("integer-safe computation and bounds", () => {
  test("produces the safe maximum total exactly", () => {
    const cost = costOf(
      prices({
        input: Number.MAX_SAFE_INTEGER,
        output: 0,
        cacheRead: 0,
      }),
      { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0 },
    );

    expect(cost?.totalMicros).toBe(Number.MAX_SAFE_INTEGER);
  });

  test("produces no cost when the total exceeds the safe maximum", () => {
    const cost = costOf(
      prices({
        input: Number.MAX_SAFE_INTEGER,
        output: 0,
        cacheRead: 0,
      }),
      { inputTokens: 1_000_001, outputTokens: 0, cacheReadTokens: 0 },
    );

    expect(cost).toBeUndefined();
  });

  test("keeps precision when an intermediate product exceeds the safe range", () => {
    const cost = costOf(
      prices({ input: 9_000_000_000, output: 0, cacheRead: 0 }),
      { inputTokens: 9_000_000_000, outputTokens: 0, cacheReadTokens: 0 },
    );

    // 9e9 * 9e9 / 1e6 = 8.1e13, exact and representable.
    expect(cost?.totalMicros).toBe(81_000_000_000_000);
  });

  test.each([
    ["negative rate", { input: -1 }],
    ["fractional rate", { input: 0.5 }],
    ["unsafe rate", { input: Number.MAX_SAFE_INTEGER + 1 }],
  ])("produces no cost for a %s", (_label, overrides) => {
    expect(
      costOf(prices(overrides as Partial<TokenPrices>), usage()),
    ).toBeUndefined();
  });

  test.each([
    ["negative tokens", { inputTokens: -1 }],
    ["fractional tokens", { outputTokens: 0.5 }],
    ["unsafe tokens", { inputTokens: Number.MAX_SAFE_INTEGER + 1 }],
    ["cache-read above input", { inputTokens: 1, cacheReadTokens: 2 }],
  ])("produces no cost for %s", (_label, overrides) => {
    expect(
      costOf(prices(), usage(overrides as Partial<NormalizedUsage>)),
    ).toBeUndefined();
  });
});

describe("conservative projected cost", () => {
  function estimateOf(
    overrides: Partial<RequestTokenEstimate> = {},
  ): RequestTokenEstimate {
    return Object.freeze({
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 0,
      ...overrides,
    }) as RequestTokenEstimate;
  }

  test("prices estimated input at the greater of the input and cache-read rates", () => {
    expect(
      calculateProjectedCost(
        prices({ input: 100_000, cacheRead: 900_000 }),
        estimateOf({ inputTokens: 1_000, outputTokens: 0 }),
      ),
    ).toBe(900);

    expect(
      calculateProjectedCost(
        prices({ input: 900_000, cacheRead: 100_000 }),
        estimateOf({ inputTokens: 1_000, outputTokens: 0 }),
      ),
    ).toBe(900);
  });

  test("ignores cache-read tokens in the estimate and prices every input token at the input-side maximum", () => {
    expect(
      calculateProjectedCost(
        prices(),
        estimateOf({
          inputTokens: 1_000,
          cacheReadTokens: 1_000,
          outputTokens: 0,
        }),
      ),
    ).toBe(1_000);
  });

  test("prices estimated output at the output rate", () => {
    expect(
      calculateProjectedCost(
        prices({ input: 0, cacheRead: 0, output: 2_000_000 }),
        estimateOf({ inputTokens: 0, outputTokens: 100 }),
      ),
    ).toBe(200);
  });

  test("reserves the omitted output limit of 8192 tokens", () => {
    const estimate = estimateRequestTokens(
      createGenerationRequest({
        messages: [{ role: "user", content: "Hello" }],
      }),
    );

    expect(estimate.outputTokens).toBe(8_192);
    expect(
      calculateProjectedCost(
        prices({ input: 0, cacheRead: 0, output: 1_000_000 }),
        estimate,
      ),
    ).toBe(8_192);
  });

  test("projects zero when every rate is zero", () => {
    expect(
      calculateProjectedCost(
        prices({ input: 0, output: 0, cacheRead: 0 }),
        estimateOf(),
      ),
    ).toBe(0);
  });

  test("projects zero for a zero-token estimate at any rate", () => {
    expect(
      calculateProjectedCost(
        prices(),
        estimateOf({ inputTokens: 0, outputTokens: 0 }),
      ),
    ).toBe(0);
  });

  test("rounds fractional micros up once across both legs", () => {
    expect(
      calculateProjectedCost(
        prices({ input: 1_500_000, cacheRead: 0, output: 3_000_000 }),
        estimateOf({ inputTokens: 1, outputTokens: 1 }),
      ),
    ).toBe(5);
  });

  test("rounds a sub-micro projection up to one micro", () => {
    expect(
      calculateProjectedCost(
        prices({ input: 1, cacheRead: 0, output: 0 }),
        estimateOf({ inputTokens: 1, outputTokens: 0 }),
      ),
    ).toBe(1);
  });

  test("produces no projection above the safe integer range", () => {
    expect(
      calculateProjectedCost(
        prices({ input: Number.MAX_SAFE_INTEGER, output: 0, cacheRead: 0 }),
        estimateOf({ inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0 }),
      ),
    ).toBeUndefined();

    expect(
      calculateProjectedCost(
        prices({ input: Number.MAX_SAFE_INTEGER, output: 0, cacheRead: 0 }),
        estimateOf({ inputTokens: 2_000_000, outputTokens: 0 }),
      ),
    ).toBeUndefined();
  });

  test.each([
    ["negative input", { inputTokens: -1 }],
    ["fractional input", { inputTokens: 0.5 }],
    ["unsafe output", { outputTokens: Number.MAX_SAFE_INTEGER + 1 }],
    ["negative output", { outputTokens: -1 }],
    ["a missing token count", { inputTokens: undefined }],
  ])("produces no projection for %s", (_label, overrides) => {
    expect(
      calculateProjectedCost(
        prices(),
        estimateOf(overrides as Partial<RequestTokenEstimate>),
      ),
    ).toBeUndefined();
  });

  test.each([
    ["missing prices", undefined],
    ["null prices", null],
    ["array prices", []],
    ["an unsupported currency", { currency: "FOO" }],
    ["a negative rate", { input: -1 }],
  ])("produces no projection for %s", (_label, malformed) => {
    expect(
      calculateProjectedCost(malformed as unknown as TokenPrices, estimateOf()),
    ).toBeUndefined();
  });

  test("is pure: repeated calls agree and leave both inputs untouched", () => {
    const priceInput = prices();
    const estimate = estimateOf();
    const priceSnapshot = { ...priceInput };
    const estimateSnapshot = { ...estimate };

    const first = calculateProjectedCost(priceInput, estimate);
    const second = calculateProjectedCost(priceInput, estimate);

    expect(first).toBe(1_200);
    expect(first).toBe(second);
    expect(priceInput).toEqual(priceSnapshot);
    expect(estimate).toEqual(estimateSnapshot);
    expect(Object.isFrozen(priceInput)).toBe(true);
    expect(Object.isFrozen(estimate)).toBe(true);
  });
});

describe("currency and unit consistency", () => {
  test("reports the descriptor currency and micros unit", () => {
    expect(costOf(prices({ currency: "EUR" }), usage())).toMatchObject({
      currency: "EUR",
      unit: "micros",
    });
  });

  test.each([
    ["unsupported currency", { currency: "FOO" }],
    ["empty currency", { currency: "" }],
    ["missing currency", { currency: undefined }],
    ["unsupported unit", { unit: "tokens" }],
    ["missing unit", { unit: undefined }],
  ])("produces no cost for %s", (_label, overrides) => {
    expect(
      costOf(prices(overrides as unknown as Partial<TokenPrices>), usage()),
    ).toBeUndefined();
  });

  test.each([
    ["missing prices", undefined],
    ["null prices", null],
    ["array prices", []],
  ])("produces no cost for %s", (_label, malformed) => {
    expect(
      costOf(malformed as unknown as TokenPrices, usage()),
    ).toBeUndefined();
  });

  test.each([
    ["missing usage", undefined],
    ["null usage", null],
    ["array usage", []],
    ["missing tokens", {}],
  ])("produces no cost for %s", (_label, malformed) => {
    expect(
      costOf(prices(), malformed as unknown as NormalizedUsage),
    ).toBeUndefined();
  });
});

describe("optional computed cost on accounting records", () => {
  test("carries one frozen cost when validated usage produced a cost", () => {
    const cost = costOf(prices(), usage());
    const input = {
      tenantId: "t",
      keyId: "k",
      deploymentId: "d",
      stream: false,
      usage: usage(),
      cost,
    };
    const record = createTokenAccountingRecord(input);

    expect(record.cost).toEqual(cost);
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.cost)).toBe(true);
    expect(Object.keys(record).sort()).toEqual(
      ["cost", "deploymentId", "keyId", "stream", "tenantId", "usage"].sort(),
    );
    expect(Object.isFrozen(input)).toBe(false);
  });

  test("omits cost when none was computed and keeps usage", () => {
    const record = createTokenAccountingRecord({
      tenantId: "t",
      keyId: "k",
      deploymentId: "d",
      stream: false,
      usage: usage(),
    });

    expect(record.usage).toEqual(USAGE);
    expect(record.cost).toBeUndefined();
    expect(Object.hasOwn(record, "cost")).toBe(false);
  });

  test("keeps a computed zero cost present and immutable", () => {
    const cost = costOf(prices({ input: 0, output: 0, cacheRead: 0 }), usage());
    const record = createTokenAccountingRecord({
      tenantId: "t",
      keyId: "k",
      deploymentId: "d",
      stream: false,
      usage: usage(),
      cost,
    });

    expect(record.cost).toEqual({
      currency: "USD",
      unit: "micros",
      totalMicros: 0,
    });
    expect(() => {
      (record.cost as { totalMicros: number }).totalMicros = 1;
    }).toThrow();
  });
});

function deployment(
  deploymentId: string,
  priceInput: TokenPrices,
  adapterId = "mock",
  capabilities: readonly ("generation" | "streaming")[] = [
    "generation",
    "streaming",
  ],
): ModelDeployment {
  return createModelDeployment({
    deploymentId,
    adapterId,
    providerModelId: "mock-chat-model",
    capabilities,
    contextWindowTokens: 131_072,
    prices: priceInput,
    enabled: true,
  });
}

function nonStreamingAdapter(
  responseUsage: NormalizedUsage = USAGE,
): ProviderAdapter {
  return {
    async generate() {
      return createGenerationResponse({
        content: "Mock response.",
        finishReason: "stop",
        usage: responseUsage,
      });
    },
  };
}

function streamingAdapter(withUsage: boolean): ProviderAdapter {
  return {
    async generate() {
      return createGenerationResponse({
        content: "Mock response.",
        finishReason: "stop",
        usage: USAGE,
      });
    },
    async *stream() {
      yield createStreamEvent({ type: "content_delta", delta: "Hi" });
      if (withUsage) {
        yield createStreamEvent({ type: "usage", usage: USAGE });
      }
      yield createStreamEvent({ type: "completed", finishReason: "stop" });
    },
  };
}

function captureAccounting(
  app: ReturnType<typeof createTestApp>,
): Array<TokenAccountingRecord | null> {
  const captured: Array<TokenAccountingRecord | null> = [];
  app.addHook("onResponse", async (request) => {
    captured.push(request.tokenAccounting);
  });
  return captured;
}

const CHAT_PAYLOAD = Object.freeze({
  model: "mock-chat",
  messages: [{ role: "user", content: "Hello" }],
});

function chatHeaders(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return {
    authorization: TEST_AUTHORIZATION,
    "content-type": "application/json",
    ...extra,
  };
}

describe("priced accounting attribution", () => {
  test("non-streaming record carries the selected deployment cost and response is unchanged", async () => {
    const app = createTestApp({
      adapter: nonStreamingAdapter(),
      deployments: [deployment("priced-deployment", prices())],
    });
    const captured = captureAccounting(app);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: CHAT_PAYLOAD,
      });

      expect(response.statusCode).toBe(200);
      expect(captured).toHaveLength(1);
      const record = captured[0] as TokenAccountingRecord;
      expect(record.deploymentId).toBe("priced-deployment");
      expect(record.usage).toEqual(USAGE);
      expect(record.cost).toEqual({
        currency: "USD",
        unit: "micros",
        totalMicros: 900,
      });
      expect(JSON.parse(response.body).usage).toEqual({
        prompt_tokens: 1_000,
        completion_tokens: 100,
        total_tokens: 1_100,
        prompt_tokens_details: { cached_tokens: 400 },
      });
      expect(response.body).not.toContain("cost");
      expect(response.body).not.toContain("micros");
      expect(response.body).not.toContain("USD");
    } finally {
      await app.close();
    }
  });
});

describe("streaming pricing attribution", () => {
  test("streaming usage records the same cost as the equivalent non-streaming fixture", async () => {
    const app = createTestApp({
      adapter: streamingAdapter(true),
      deployments: [deployment("priced-deployment", prices())],
    });
    const captured = captureAccounting(app);
    try {
      const nonStreaming = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: CHAT_PAYLOAD,
      });
      const streaming = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: {
          ...CHAT_PAYLOAD,
          stream: true,
          stream_options: { include_usage: true },
        },
      });

      expect(nonStreaming.statusCode).toBe(200);
      expect(streaming.statusCode).toBe(200);
      expect(captured).toHaveLength(2);
      const nonStreamingRecord = captured[0] as TokenAccountingRecord;
      const streamingRecord = captured[1] as TokenAccountingRecord;
      expect(streamingRecord.stream).toBe(true);
      expect(streamingRecord.usage).toEqual(nonStreamingRecord.usage);
      expect(streamingRecord.cost).toEqual(nonStreamingRecord.cost);
      expect(streamingRecord.cost).toEqual({
        currency: "USD",
        unit: "micros",
        totalMicros: 900,
      });
    } finally {
      await app.close();
    }
  });

  test("a completed stream without usage records no cost", async () => {
    const app = createTestApp({
      adapter: streamingAdapter(false),
      deployments: [deployment("priced-deployment", prices())],
    });
    const captured = captureAccounting(app);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: { ...CHAT_PAYLOAD, stream: true },
      });

      expect(response.statusCode).toBe(200);
      expect(captured).toHaveLength(1);
      const record = captured[0] as TokenAccountingRecord;
      expect(record.usage).toBeUndefined();
      expect(record.cost).toBeUndefined();
      expect(Object.hasOwn(record, "cost")).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe("pricing follows the completed selection", () => {
  test("retry winner is priced with its deployment rates", async () => {
    let calls = 0;
    const adapter: ProviderAdapter = {
      async generate() {
        calls++;
        if (calls < 3) {
          throw NormalizedProviderError.create({
            category: "provider_error",
            retryable: true,
            message: "transient",
          });
        }
        return createGenerationResponse({
          content: "Mock response.",
          finishReason: "stop",
          usage: USAGE,
        });
      },
    };
    const app = createTestApp({
      adapter,
      deployments: [deployment("retry-deployment", prices())],
    });
    const captured = captureAccounting(app);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: CHAT_PAYLOAD,
      });

      expect(response.statusCode).toBe(200);
      expect(calls).toBe(3);
      expect(captured).toHaveLength(1);
      const record = captured[0] as TokenAccountingRecord;
      expect(record.deploymentId).toBe("retry-deployment");
      expect(record.cost?.totalMicros).toBe(900);
    } finally {
      await app.close();
    }
  });

  test("fallback winner is priced and the initial selection is not", async () => {
    const calls: string[] = [];
    const app = createTestApp({
      deployments: [
        deployment(
          "primary",
          prices({ input: 0, output: 0, cacheRead: 0 }),
          "primary",
          ["generation"],
        ),
        deployment(
          "secondary",
          prices({ input: 0, output: 1_000_000, cacheRead: 0 }),
          "secondary",
          ["generation"],
        ),
      ],
      adapters: new Map([
        [
          "primary",
          {
            async generate() {
              calls.push("primary");
              throw NormalizedProviderError.create({
                category: "provider_error",
                retryable: true,
                message: "primary down",
              });
            },
          },
        ],
        [
          "secondary",
          {
            async generate() {
              calls.push("secondary");
              return createGenerationResponse({
                content: "Mock response.",
                finishReason: "stop",
                usage: {
                  inputTokens: 0,
                  outputTokens: 100,
                  cacheReadTokens: 0,
                },
              });
            },
          },
        ],
      ]),
    });
    const captured = captureAccounting(app);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: CHAT_PAYLOAD,
      });

      expect(response.statusCode).toBe(200);
      expect(calls).toContain("primary");
      expect(calls).toContain("secondary");
      expect(captured).toHaveLength(1);
      const record = captured[0] as TokenAccountingRecord;
      expect(record.deploymentId).toBe("secondary");
      expect(record.cost?.totalMicros).toBe(100);
      expect(record.cost?.totalMicros).not.toBe(0);
    } finally {
      await app.close();
    }
  });

  test("streaming fallback winner is priced and the initial selection is not", async () => {
    const calls: string[] = [];
    const app = createTestApp({
      deployments: [
        deployment(
          "primary",
          prices({ input: 0, output: 0, cacheRead: 0 }),
          "primary",
        ),
        deployment(
          "secondary",
          prices({ input: 0, output: 1_000_000, cacheRead: 0 }),
          "secondary",
        ),
      ],
      adapters: new Map([
        [
          "primary",
          {
            async generate() {
              throw new Error("unused");
            },
            async *stream() {
              calls.push("primary");
              yield* [] as NormalizedStreamEvent[];
              throw NormalizedProviderError.create({
                category: "provider_error",
                retryable: true,
                message: "primary down",
              });
            },
          },
        ],
        [
          "secondary",
          {
            async generate() {
              throw new Error("unused");
            },
            async *stream() {
              calls.push("secondary");
              yield createStreamEvent({ type: "content_delta", delta: "Hi" });
              yield createStreamEvent({ type: "usage", usage: USAGE });
              yield createStreamEvent({
                type: "completed",
                finishReason: "stop",
              });
            },
          },
        ],
      ]),
    });
    const captured = captureAccounting(app);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: {
          ...CHAT_PAYLOAD,
          stream: true,
          stream_options: { include_usage: true },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(calls).toContain("primary");
      expect(calls).toContain("secondary");
      expect(captured).toHaveLength(1);
      const record = captured[0] as TokenAccountingRecord;
      expect(record.deploymentId).toBe("secondary");
      expect(record.cost?.totalMicros).toBe(100);
      expect(record.cost?.totalMicros).not.toBe(0);
    } finally {
      await app.close();
    }
  });
});

describe("trusted pricing scope", () => {
  test("client headers cannot alter tenant, deployment, currency, or rates", async () => {
    const app = createTestApp({
      adapter: nonStreamingAdapter(),
      deployments: [deployment("priced-deployment", prices())],
    });
    const captured = captureAccounting(app);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders({
          "x-tenant-id": "evil-tenant",
          "x-key-id": "evil-key",
          "x-deployment-id": "evil-deployment",
          "x-currency": "EUR",
          "x-input-rate": "0",
          "x-cost": "0",
        }),
        payload: CHAT_PAYLOAD,
      });

      expect(response.statusCode).toBe(200);
      const record = captured[0] as TokenAccountingRecord;
      expect(record.tenantId).toBe("test-tenant");
      expect(record.keyId).toBe("test-key");
      expect(record.deploymentId).toBe("priced-deployment");
      expect(record.cost).toEqual({
        currency: "USD",
        unit: "micros",
        totalMicros: 900,
      });
    } finally {
      await app.close();
    }
  });

  test("client-supplied pricing fields are rejected before pricing", async () => {
    const app = createTestApp({
      adapter: nonStreamingAdapter(),
      deployments: [deployment("priced-deployment", prices())],
    });
    const captured = captureAccounting(app);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: {
          ...CHAT_PAYLOAD,
          deploymentId: "evil-deployment",
          currency: "EUR",
          prices: { input: 0, output: 0, cacheRead: 0 },
        },
      });

      expect(response.statusCode).toBe(400);
      expect(captured).toHaveLength(1);
      expect(captured[0]).toBeNull();
      expect(response.body).not.toContain("cost");
      expect(response.body).not.toContain("micros");
    } finally {
      await app.close();
    }
  });
});

describe("in-memory, bounded, I/O-free pricing", () => {
  test("pricing performs no filesystem, network, timer, worker, queue, telemetry, or global-collection operation", () => {
    const globals = globalThis as unknown as Record<string, unknown>;
    const names = [
      "fetch",
      "setTimeout",
      "setInterval",
      "setImmediate",
      "queueMicrotask",
    ] as const;
    const originals = new Map<string, unknown>();
    const calls: string[] = [];
    for (const name of names) {
      originals.set(name, globals[name]);
      globals[name] = () => {
        calls.push(name);
        throw new Error(`pricing attempted ${name}`);
      };
    }

    const globalKeysBefore = Reflect.ownKeys(globalThis).length;
    try {
      for (let index = 0; index < 1_000; index++) {
        expect(costOf(prices(), usage())?.totalMicros).toBe(900);
      }
    } finally {
      for (const name of names) globals[name] = originals.get(name);
    }

    expect(calls).toEqual([]);
    expect(Reflect.ownKeys(globalThis).length).toBe(globalKeysBefore);
  });

  test("pricing source has no I/O, timer, worker, queue, telemetry, or global collection", () => {
    const source = readFileSync(
      new URL("../src/domain/deployment-pricing.ts", import.meta.url),
      "utf8",
    );
    const forbidden = [
      /\bfrom\s+["']node:/,
      /\brequire\s*\(/,
      /\bfetch\s*\(/,
      /\bsetTimeout\s*\(/,
      /\bsetInterval\s*\(/,
      /\bsetImmediate\s*\(/,
      /\bqueueMicrotask\s*\(/,
      /\bnew\s+Worker\b/,
      /\bnew\s+(?:Map|Set|WeakMap|WeakSet)\b/,
      /\bMath\.random\b/,
      /\bDate\b/,
      /\bconsole\./,
      /\bprocess\./,
      /\bBun\b/,
      /\bDeno\b/,
    ];
    for (const pattern of forbidden) {
      expect(source).not.toMatch(pattern);
    }
  });

  test("pricing introduces no new production dependency", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(["fastify"]);
  });
});

function normalizeJsonBody(body: string): Record<string, unknown> {
  const parsed = JSON.parse(body) as Record<string, unknown>;
  delete parsed.id;
  delete parsed.created;
  return parsed;
}

function normalizeSseBody(
  body: string,
): Array<Record<string, unknown> | string> {
  return body
    .split("\n\n")
    .filter((frame) => frame.length > 0)
    .map((frame) => {
      if (frame === "data: [DONE]") return frame;
      const parsed = JSON.parse(frame.slice("data: ".length)) as Record<
        string,
        unknown
      >;
      delete parsed.id;
      delete parsed.created;
      return parsed;
    });
}

describe("pricing response parity", () => {
  test("non-streaming response bytes, status, and headers are unchanged", async () => {
    const unpriced = createTestApp({ adapter: nonStreamingAdapter() });
    const priced = createTestApp({
      adapter: nonStreamingAdapter(),
      deployments: [deployment("priced-deployment", prices())],
    });
    try {
      const before = await unpriced.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: CHAT_PAYLOAD,
      });
      const after = await priced.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: CHAT_PAYLOAD,
      });

      expect(after.statusCode).toBe(before.statusCode);
      expect(normalizeJsonBody(after.body)).toEqual(
        normalizeJsonBody(before.body),
      );
      expect(after.headers["content-type"]).toBe(
        before.headers["content-type"],
      );
      expect(Object.keys(after.headers).sort()).toEqual(
        Object.keys(before.headers).sort(),
      );
      expect(after.body).not.toContain("cost");
      expect(after.body).not.toContain("micros");
      expect(after.body).not.toContain("USD");
      for (const [name, value] of Object.entries(after.headers)) {
        expect(name).not.toContain("cost");
        expect(String(value)).not.toContain("micros");
        expect(String(value)).not.toContain("USD");
      }
    } finally {
      await unpriced.close();
      await priced.close();
    }
  });

  test("streaming SSE frames and their order are unchanged", async () => {
    const unpriced = createTestApp({ adapter: streamingAdapter(true) });
    const priced = createTestApp({
      adapter: streamingAdapter(true),
      deployments: [deployment("priced-deployment", prices())],
    });
    try {
      const payload = {
        ...CHAT_PAYLOAD,
        stream: true,
        stream_options: { include_usage: true },
      };
      const before = await unpriced.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload,
      });
      const after = await priced.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload,
      });

      expect(after.statusCode).toBe(before.statusCode);
      expect(normalizeSseBody(after.body)).toEqual(
        normalizeSseBody(before.body),
      );
      expect(normalizeSseBody(after.body).at(-1)).toBe("data: [DONE]");
      expect(after.body).not.toContain("cost");
      expect(after.body).not.toContain("micros");
      expect(after.body).not.toContain("USD");
      expect(Object.keys(after.headers).sort()).toEqual(
        Object.keys(before.headers).sort(),
      );
    } finally {
      await unpriced.close();
      await priced.close();
    }
  });

  test("error envelopes, status, and headers are unchanged", async () => {
    const failingAdapter: ProviderAdapter = {
      async generate() {
        throw NormalizedProviderError.create({
          category: "provider_error",
          retryable: false,
          message: "permanent",
        });
      },
    };
    const unpriced = createTestApp({ adapter: failingAdapter });
    const priced = createTestApp({
      adapter: failingAdapter,
      deployments: [deployment("priced-deployment", prices())],
    });
    try {
      const before = await unpriced.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: CHAT_PAYLOAD,
      });
      const after = await priced.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: chatHeaders(),
        payload: CHAT_PAYLOAD,
      });

      expect(after.statusCode).toBe(before.statusCode);
      expect(after.body).toBe(before.body);
      expect(Object.keys(after.headers).sort()).toEqual(
        Object.keys(before.headers).sort(),
      );
      expect(after.body).not.toContain("cost");
      expect(after.body).not.toContain("micros");
      expect(after.body).not.toContain("USD");
    } finally {
      await unpriced.close();
      await priced.close();
    }
  });
});

describe("pricing failure behavior", () => {
  test("keeps validated usage and omits cost when pricing fails closed", () => {
    const failedCost = costOf(prices({ currency: "FOO" }), usage());
    const record = createTokenAccountingRecord({
      tenantId: "t",
      keyId: "k",
      deploymentId: "d",
      stream: false,
      usage: usage(),
      ...(failedCost !== undefined ? { cost: failedCost } : {}),
    });

    expect(failedCost).toBeUndefined();
    expect(record.usage).toEqual(USAGE);
    expect(record.cost).toBeUndefined();
    expect(Object.hasOwn(record, "cost")).toBe(false);
  });

  test("keeps validated usage and omits cost when the total is unrepresentable", () => {
    const failedCost = costOf(
      prices({
        input: Number.MAX_SAFE_INTEGER,
        output: 0,
        cacheRead: 0,
      }),
      { inputTokens: 1_000_001, outputTokens: 0, cacheReadTokens: 0 },
    );
    const record = createTokenAccountingRecord({
      tenantId: "t",
      keyId: "k",
      deploymentId: "d",
      stream: false,
      usage: { inputTokens: 1_000_001, outputTokens: 0, cacheReadTokens: 0 },
      ...(failedCost !== undefined ? { cost: failedCost } : {}),
    });

    expect(failedCost).toBeUndefined();
    expect(record.usage).toEqual({
      inputTokens: 1_000_001,
      outputTokens: 0,
      cacheReadTokens: 0,
    });
    expect(record.cost).toBeUndefined();
  });
});
