import { expect, test } from "bun:test";

import {
  createGenerationResponse,
  NormalizedProviderError,
} from "../src/domain/provider-contracts.js";

import input from "./fixtures/chat-completions/default-request.json";
import { authHeaders, createTestApp as createApp } from "./tenant-fixtures.js";

const success = createGenerationResponse({
  content: "ok",
  finishReason: "stop",
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 },
});

test("retryable failure retries within budget", async () => {
  let calls = 0;
  const app = createApp({
    adapter: {
      async generate() {
        calls++;
        if (calls < 3) {
          throw NormalizedProviderError.create({
            category: "provider_error",
            retryable: true,
            message: "transient",
          });
        }
        return success;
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
    expect(calls).toBe(3);
  } finally {
    await app.close();
  }
});

test("non-retryable failure is not retried", async () => {
  let calls = 0;
  const app = createApp({
    adapter: {
      async generate() {
        calls++;
        throw NormalizedProviderError.create({
          category: "provider_error",
          retryable: false,
          message: "permanent",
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
    expect(response.statusCode).toBe(502);
    expect(calls).toBe(1);
  } finally {
    await app.close();
  }
});

test("invalid_request is never retried", async () => {
  let calls = 0;
  const app = createApp({
    adapter: {
      async generate() {
        calls++;
        throw NormalizedProviderError.create({
          category: "invalid_request",
          retryable: false,
          message: "bad",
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
    expect(response.statusCode).toBe(400);
    expect(calls).toBe(1);
  } finally {
    await app.close();
  }
});

test("fallback to another deployment after exhaustion", async () => {
  const calls: string[] = [];
  const app = createApp({
    deployments: [
      {
        deploymentId: "primary",
        adapterId: "primary",
        providerModelId: "model",
        capabilities: ["generation"],
        contextWindowTokens: 131072,
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 100,
          cacheRead: 0,
        },
        enabled: true,
      },
      {
        deploymentId: "secondary",
        adapterId: "secondary",
        providerModelId: "model",
        capabilities: ["generation"],
        contextWindowTokens: 131072,
        prices: {
          currency: "USD",
          unit: "micros_per_million_tokens",
          input: 0,
          output: 200,
          cacheRead: 0,
        },
        enabled: true,
      },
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
            return success;
          },
        },
      ],
    ]),
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: authHeaders(),
      payload: input,
    });
    expect(response.statusCode).toBe(200);
    // primary retried 3 times then fallback to secondary
    expect(calls.filter((c) => c === "primary").length).toBe(2);
    expect(calls).toContain("secondary");
  } finally {
    await app.close();
  }
});

test("budget caps total attempts", async () => {
  let calls = 0;
  const app = createApp({
    adapter: {
      async generate() {
        calls++;
        throw NormalizedProviderError.create({
          category: "provider_error",
          retryable: true,
          message: "transient",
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
    expect(response.statusCode).toBe(502);
    expect(calls).toBe(3);
  } finally {
    await app.close();
  }
});
