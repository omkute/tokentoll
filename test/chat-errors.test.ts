import { expect, spyOn, test } from "bun:test";
import {
  createApp as createRawApp,
  type CreateAppOptions,
} from "../src/app.js";
import {
  createGenerationResponse,
  NormalizedProviderError,
  type NormalizedGenerationResponse,
} from "../src/domain/provider-contracts.js";
import { createModelDeployment } from "../src/domain/model-deployment.js";
import {
  loadTenantRegistry,
  PERMISSION_CHAT_COMPLETIONS_CREATE,
} from "../src/domain/tenant-identity.js";
import { ProxyError } from "../src/http/proxy-errors.js";
import input from "./fixtures/chat-completions/default-request.json";
import errors from "./fixtures/chat-completions/adapter-errors.json";
import variants from "./fixtures/chat-completions/response-variants.json";
import {
  authHeaders,
  createTestApp as createApp,
  TEST_KEY_HASH,
  TEST_KEY_ID,
  TEST_ROLE_ID,
} from "./tenant-fixtures.js";

test.each(errors)(
  "HTTP mapping for $category ignores diagnostic text and retryability",
  async (fixture) => {
    for (const retryable of fixture.category === "invalid_request"
      ? [false]
      : [false, true]) {
      let calls = 0;
      const app = createApp({
        adapter: {
          async generate() {
            calls++;
            throw NormalizedProviderError.create({
              category: fixture.category,
              retryable,
              message: "SECRET-DIAGNOSTIC",
            });
          },
        },
      });
      try {
        const response = await app.inject({
          method: "POST",
          url: "/v1/chat/completions",
          headers: authHeaders(),
          payload: input,
        });
        expect(response.statusCode).toBe(fixture.status);
        expect(response.json()).toEqual({
          error: {
            message: fixture.message,
            type: fixture.type,
            code: fixture.code,
            param: null,
          },
        });
        expect(response.headers["retry-after"]).toBeUndefined();
        expect(calls).toBe(retryable ? 3 : 1);
      } finally {
        await app.close();
      }
    }
  },
);

test.each(variants)(
  "HTTP output fixture with $finishReason",
  async (variant) => {
    const app = createApp({
      adapter: {
        async generate() {
          return createGenerationResponse(variant);
        },
      },
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: authHeaders(),
        payload: input,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().choices).toEqual([
        {
          index: 0,
          message: { role: "assistant", content: variant.content },
          finish_reason: variant.finishReason,
        },
      ]);
      expect(response.json().usage).toEqual({
        prompt_tokens: variant.usage.inputTokens,
        completion_tokens: variant.usage.outputTokens,
        total_tokens: variant.usage.inputTokens + variant.usage.outputTokens,
        prompt_tokens_details: { cached_tokens: variant.usage.cacheReadTokens },
      });
    } finally {
      await app.close();
    }
  },
);

test("unexpected throws and invalid output have exact safe HTTP envelopes", async () => {
  const cases = [
    {
      generate: async () => {
        throw new ProxyError("model_not_found");
      },
      code: "internal_error",
    },
    {
      generate: () => {
        throw new Error("SECRET");
      },
      code: "internal_error",
    },
    {
      generate: async () => {
        throw "SECRET";
      },
      code: "internal_error",
    },
    { generate: async () => undefined, code: "invalid_provider_response" },
    {
      generate: async () => ({
        content: "a".repeat(8193),
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
      }),
      code: "invalid_provider_response",
    },
    {
      generate: async () => ({
        content: "SECRET",
        finishReason: "stop",
        usage: {
          inputTokens: Number.MAX_SAFE_INTEGER,
          outputTokens: 1,
          cacheReadTokens: 0,
        },
      }),
      code: "invalid_provider_response",
    },
  ] as const;
  for (const scenario of cases) {
    const app = createApp({
      adapter: {
        generate: async () =>
          (await scenario.generate()) as NormalizedGenerationResponse,
      },
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: authHeaders(),
        payload: input,
      });
      const expected = new ProxyError(scenario.code);
      expect(response.statusCode).toBe(expected.statusCode);
      expect(response.json()).toEqual(expected.body);
      expect(response.headers["retry-after"]).toBeUndefined();
    } finally {
      await app.close();
    }
  }
});

test("sensitive request, response, headers and exception data never enter logs", async () => {
  const sentinel = "UNIQUE-SENSITIVE-SENTINEL";
  const stdout = spyOn(process.stdout, "write");
  const stderr = spyOn(process.stderr, "write");
  const consoles = [
    spyOn(console, "log"),
    spyOn(console, "error"),
    spyOn(console, "warn"),
  ];
  try {
    for (const outcome of ["success", "provider_error", "exception"]) {
      const app = createApp({
        adapter: {
          async generate() {
            if (outcome === "provider_error")
              throw NormalizedProviderError.create({
                category: "provider_error",
                retryable: true,
                message: sentinel,
              });
            if (outcome === "exception") throw new Error(sentinel);
            return createGenerationResponse({
              content: sentinel,
              finishReason: "stop",
              usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
            });
          },
        },
      });
      try {
        const valid = JSON.stringify({
          ...input,
          messages: [{ role: "user", content: sentinel }],
        });
        for (const payload of [
          valid,
          JSON.stringify({ ...input, [sentinel]: true }),
          `{"${sentinel}":`,
          valid + " ".repeat(65_536),
        ]) {
          const response = await app.inject({
            method: "POST",
            url: "/v1/chat/completions",
            headers: authHeaders({ "content-type": "application/json" }),
            payload,
          });
          if (response.statusCode !== 200)
            expect(response.body).not.toContain(sentinel);
        }

        const unauthenticated = await app.inject({
          method: "POST",
          url: "/v1/chat/completions",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${sentinel}`,
          },
          payload: valid,
        });
        expect(unauthenticated.statusCode).toBe(401);
        expect(unauthenticated.body).not.toContain(sentinel);
      } finally {
        await app.close();
      }
    }
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    for (const log of consoles) expect(log).not.toHaveBeenCalled();
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    consoles.forEach((log) => log.mockRestore());
  }
});

/** A registry with a single budgeted tenant whose limit is already spent. */
function createBudgetedApp(
  options: Omit<CreateAppOptions, "tenantRegistry" | "deployments"> = {},
) {
  const tenantRegistry = loadTenantRegistry(
    JSON.stringify({
      tenants: [
        {
          id: "budget-tenant",
          name: "Budget Tenant",
          enabled: true,
          roles: [
            {
              id: TEST_ROLE_ID,
              enabled: true,
              permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
            },
          ],
          keys: [
            {
              id: TEST_KEY_ID,
              hash: TEST_KEY_HASH,
              enabled: true,
              roles: [TEST_ROLE_ID],
            },
          ],
          budget: { currency: "USD", limitMicros: 0 },
        },
      ],
    }),
  );
  return createRawApp({
    ...options,
    tenantRegistry,
    deployments: [
      createModelDeployment({
        deploymentId: "budget-mock",
        adapterId: "mock",
        providerModelId: "budget-mock-model",
        capabilities: ["generation", "streaming"],
        contextWindowTokens: 131_072,
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 1_000_000,
          output: 1_000_000,
          cacheRead: 0,
        },
        enabled: true,
      }),
    ],
  });
}

test("budget denial returns the exact fixed envelope with no budget detail", async () => {
  let calls = 0;
  const app = createBudgetedApp({
    adapter: {
      async generate() {
        calls++;
        return createGenerationResponse({
          content: "ok",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
        });
      },
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: authHeaders({ "content-type": "application/json" }),
      payload: input,
    });

    expect(response.statusCode).toBe(429);
    expect(response.json()).toEqual({
      error: {
        message: "Tenant budget exhausted.",
        type: "insufficient_quota",
        param: null,
        code: "budget_exhausted",
      },
    });
    expect(response.headers["retry-after"]).toBeUndefined();
    expect(calls).toBe(0);

    // The body carries no digits at all, and no amount, currency, tenant,
    // key, team, or deployment identifier reaches the wire.
    expect(response.body).not.toMatch(/\d/);
    const wire = response.body + JSON.stringify(response.headers);
    for (const detail of [
      "USD",
      "micros",
      "budget-tenant",
      TEST_KEY_ID,
      "limitMicros",
      "budget-mock",
    ]) {
      expect(wire).not.toContain(detail);
    }
  } finally {
    await app.close();
  }
});
