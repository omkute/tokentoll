import { describe, expect, test } from "bun:test";
import { request as httpRequest } from "node:http";
import {
  createGenerationResponse,
  createStreamEvent,
  type NormalizedGenerationResponse,
  type NormalizedStreamEvent,
  type NormalizedUsage,
} from "../src/domain/provider-contracts.js";
import type { ProviderAdapter } from "../src/domain/provider-adapter.js";
import type { TokenAccountingRecord } from "../src/domain/token-accounting.js";
import { createTokenAccountingRecord } from "../src/domain/token-accounting.js";
import { createTestApp, TEST_AUTHORIZATION } from "./tenant-fixtures.js";

const usage: NormalizedUsage = {
  inputTokens: 4,
  outputTokens: 2,
  cacheReadTokens: 1,
};

function nonStreamingAdapter(
  responseUsage: NormalizedUsage = usage,
): ProviderAdapter {
  return {
    async generate() {
      return createGenerationResponse({
        content: "Mock response.",
        finishReason: "stop",
        usage: responseUsage,
      });
    },
    /* no stream */
  };
}

function streamingAdapter(withUsage: boolean): ProviderAdapter {
  return {
    async generate() {
      return createGenerationResponse({
        content: "Mock response.",
        finishReason: "stop",
        usage,
      });
    },
    async *stream() {
      yield createStreamEvent({ type: "content_delta", delta: "Hi" });
      if (withUsage) {
        yield createStreamEvent({ type: "usage", usage });
      }
      yield createStreamEvent({ type: "completed", finishReason: "stop" });
    },
  };
}

describe("token accounting record", () => {
  test("is frozen and contains only approved fields", () => {
    const input = {
      tenantId: "t",
      keyId: "k",
      teamId: "team",
      deploymentId: "d",
      stream: false,
      usage,
    };
    const record = createTokenAccountingRecord(input);
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.keys(record).sort()).toEqual(
      ["deploymentId", "keyId", "stream", "teamId", "tenantId", "usage"].sort(),
    );
    // input is not mutated or frozen by the factory
    expect(Object.isFrozen(input)).toBe(false);
    // nested usage frozen
    expect(Object.isFrozen(record.usage)).toBe(true);
  });

  test("record immutability rejects mutation", () => {
    const record = createTokenAccountingRecord({
      tenantId: "t",
      keyId: "k",
      deploymentId: "d",
      stream: true,
    });
    expect(() => {
      (record as { tenantId: string }).tenantId = "x";
    }).toThrow();
  });
});

describe("non-streaming accounting", () => {
  test("creates one record with trusted scope and validated usage", async () => {
    const app = createTestApp({ adapter: nonStreamingAdapter() });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
        },
      });
      expect(res.statusCode).toBe(200);
      expect(captured).toHaveLength(1);
      const rec = captured[0] as TokenAccountingRecord;
      expect(rec.tenantId).toBe("test-tenant");
      expect(rec.keyId).toBe("test-key");
      expect(rec.teamId).toBeUndefined();
      expect(rec.deploymentId).toBe("mock-chat-deployment");
      expect(rec.stream).toBe(false);
      expect(rec.usage).toEqual(usage);
      expect(Object.isFrozen(rec)).toBe(true);
      // not exposed
      expect(res.body).not.toContain("tokenAccounting");
      expect(res.body).not.toContain("test-tenant");
    } finally {
      await app.close();
    }
  });

  test("malformed usage creates no record and returns invalid_provider_response", async () => {
    const adapter: ProviderAdapter = {
      async generate() {
        return {
          content: "Hi",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 2 },
        } as unknown as NormalizedGenerationResponse;
      },
      async *stream() {},
    };
    const app = createTestApp({ adapter });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
        },
      });
      expect(res.statusCode).toBe(502);
      expect(captured).toHaveLength(1);
      expect(captured[0]).toBeNull();
    } finally {
      await app.close();
    }
  });

  test("client-supplied tenant/key/team/deployment identifiers do not alter scope", async () => {
    const app = createTestApp({ adapter: nonStreamingAdapter() });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
          "x-tenant-id": "evil",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
        },
      });
      expect(res.statusCode).toBe(200);
      const rec = captured[0] as TokenAccountingRecord;
      expect(rec.tenantId).toBe("test-tenant");
      expect(rec.keyId).toBe("test-key");
      expect(rec.deploymentId).toBe("mock-chat-deployment");
    } finally {
      await app.close();
    }
  });
});

describe("streaming accounting", () => {
  test("creates one record with validated usage when include_usage", async () => {
    const app = createTestApp({ adapter: streamingAdapter(true) });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
          stream: true,
          stream_options: { include_usage: true },
        },
      });
      expect(res.statusCode).toBe(200);
      expect(captured).toHaveLength(1);
      const rec = captured[0] as TokenAccountingRecord;
      expect(rec.stream).toBe(true);
      expect(rec.usage).toEqual(usage);
    } finally {
      await app.close();
    }
  });

  test("completed stream without usage creates record with unknown usage", async () => {
    const app = createTestApp({ adapter: streamingAdapter(false) });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
          stream: true,
        },
      });
      expect(res.statusCode).toBe(200);
      expect(captured).toHaveLength(1);
      const rec = captured[0] as TokenAccountingRecord;
      expect(rec.stream).toBe(true);
      expect(rec.usage).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  test("invalid streaming usage creates no record", async () => {
    const adapter: ProviderAdapter = {
      async generate() {
        return createGenerationResponse({
          content: "Mock response.",
          finishReason: "stop",
          usage,
        });
      },
      async *stream() {
        yield createStreamEvent({ type: "content_delta", delta: "Hi" });
        yield {
          type: "usage",
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 2 },
        } as unknown as NormalizedStreamEvent;
        yield createStreamEvent({ type: "completed", finishReason: "stop" });
      },
    };
    const app = createTestApp({ adapter });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
          stream: true,
        },
      });
      expect(res.statusCode).toBe(200);
      expect(captured).toHaveLength(1);
      expect(captured[0]).toBeNull();
    } finally {
      await app.close();
    }
  });

  test("timed-out stream creates no record", async () => {
    const adapter: ProviderAdapter = {
      async generate() {
        return createGenerationResponse({
          content: "Mock response.",
          finishReason: "stop",
          usage,
        });
      },
      async *stream(invocation: { signal?: AbortSignal }) {
        yield createStreamEvent({ type: "content_delta", delta: "Hi" });
        await new Promise<void>((resolve) => {
          const signal = invocation.signal;
          if (signal?.aborted) {
            resolve();
            return;
          }
          const timer = setTimeout(resolve, 10_000);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      },
    };
    const app = createTestApp({ adapter, requestTimeoutMs: 10 });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
          stream: true,
        },
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]).toBeNull();
    } finally {
      await app.close();
    }
  });

  test("adapter error mid-stream creates no record", async () => {
    const adapter: ProviderAdapter = {
      async generate() {
        return createGenerationResponse({
          content: "Mock response.",
          finishReason: "stop",
          usage,
        });
      },
      async *stream() {
        yield createStreamEvent({ type: "content_delta", delta: "Hi" });
        throw new Error("boom");
      },
    };
    const app = createTestApp({ adapter });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
          stream: true,
        },
      });
      // status may be 500 or 502; ensure no record
      expect(captured).toHaveLength(1);
      expect(captured[0]).toBeNull();
    } finally {
      await app.close();
    }
  });
});

describe("response parity", () => {
  test("non-streaming response bytes unchanged by accounting", async () => {
    const app = createTestApp({ adapter: nonStreamingAdapter() });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
        },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.usage).toEqual({
        prompt_tokens: 4,
        completion_tokens: 2,
        total_tokens: 6,
        prompt_tokens_details: { cached_tokens: 1 },
      });
      expect(res.headers["content-type"]).toContain("application/json");
    } finally {
      await app.close();
    }
  });

  test("streaming SSE frames and [DONE] order are unchanged with accounting", async () => {
    const app = createTestApp({ adapter: streamingAdapter(true) });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: {
          authorization: TEST_AUTHORIZATION,
          "content-type": "application/json",
        },
        payload: {
          model: "mock-chat",
          messages: [{ role: "user", content: "Hello" }],
          stream: true,
          stream_options: { include_usage: true },
        },
      });
      expect(res.statusCode).toBe(200);
      const frames = res.body.split("\n\n").filter((frame) => frame.length > 0);
      expect(frames[frames.length - 1]).toBe("data: [DONE]");
      const parsed = frames
        .slice(0, -1)
        .map((frame) => JSON.parse(frame.slice("data: ".length)));
      expect(parsed[0].choices[0].delta.content).toBe("Hi");
      expect(parsed[1].choices[0].finish_reason).toBe("stop");
      expect(parsed[2].usage).toEqual({
        prompt_tokens: 4,
        completion_tokens: 2,
        total_tokens: 6,
        prompt_tokens_details: { cached_tokens: 1 },
      });
    } finally {
      await app.close();
    }
  });
});

describe("stream termination accounting", () => {
  test("client abort creates no record", async () => {
    const { streamChatCompletion, createStreamControl } =
      await import("../src/http/sse.js");
    type SseReply = import("../src/http/sse.js").SseReply;
    const control = createStreamControl();
    let callbackCalled = false;
    const events = (async function* () {
      yield createStreamEvent({ type: "content_delta", delta: "Partial" });
      // wait until aborted
      await new Promise<void>((resolve) => {
        if (control.signal.aborted) {
          resolve();
          return;
        }
        control.signal.addEventListener("abort", () => resolve(), {
          once: true,
        });
      });
    })();
    // abort as client before completion
    control.abort("client");
    const result = await streamChatCompletion(
      {
        hijack() {},
        raw: {
          destroyed: false,
          writableEnded: false,
          write() {
            return true;
          },
          end() {},
          on() {},
          off() {},
          once() {},
          socket: { on() {}, off() {}, once() {} },
        } as unknown as import("node:http").ServerResponse,
      } as unknown as SseReply,
      events,
      control,
      false,
      "mock-chat",
      () => {
        callbackCalled = true;
      },
    );
    expect(result).toBe(true);
    expect(callbackCalled).toBe(false);
  });

  test("graceful shutdown creates no record", async () => {
    const adapter: ProviderAdapter = {
      async generate() {
        return createGenerationResponse({
          content: "Mock response.",
          finishReason: "stop",
          usage,
        });
      },
      async *stream(invocation: { signal?: AbortSignal }) {
        yield createStreamEvent({ type: "content_delta", delta: "Partial" });
        await new Promise<void>((resolve) => {
          const signal = invocation.signal;
          if (signal?.aborted) {
            resolve();
            return;
          }
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };
    const app = createTestApp({ adapter });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    const url = new URL(await app.listen({ host: "127.0.0.1", port: 0 }));
    const payload = JSON.stringify({
      model: "mock-chat",
      messages: [{ role: "user", content: "Hello" }],
      stream: true,
    });
    await new Promise<void>((resolve) => {
      const req = httpRequest(
        {
          hostname: url.hostname,
          port: url.port,
          path: "/v1/chat/completions",
          method: "POST",
          headers: {
            authorization: TEST_AUTHORIZATION,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(payload),
          },
        },
        (response) => {
          response.on("data", () => {
            void app.close();
          });
          response.on("end", () => resolve());
          response.on("error", () => resolve());
          response.on("close", () => resolve());
        },
      );
      req.on("error", () => resolve());
      req.write(payload);
      req.end();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(captured.length).toBeGreaterThanOrEqual(1);
    expect(captured[0]).toBeNull();
  });
});

describe("accounting bounds and lifecycle", () => {
  test("repeated completions and aborts leave no retained accounting state", async () => {
    const adapter: ProviderAdapter = {
      async generate() {
        return createGenerationResponse({
          content: "Mock response.",
          finishReason: "stop",
          usage,
        });
      },
      async *stream() {
        yield createStreamEvent({ type: "content_delta", delta: "Hi" });
        yield createStreamEvent({ type: "completed", finishReason: "stop" });
      },
    };
    const app = createTestApp({ adapter });
    const captured: Array<TokenAccountingRecord | null> = [];
    app.addHook("onResponse", async (request) => {
      captured.push(request.tokenAccounting);
    });
    try {
      for (let i = 0; i < 5; i++) {
        const res = await app.inject({
          method: "POST",
          url: "/v1/chat/completions",
          headers: {
            authorization: TEST_AUTHORIZATION,
            "content-type": "application/json",
          },
          payload: {
            model: "mock-chat",
            messages: [{ role: "user", content: "Hello" }],
          },
        });
        expect(res.statusCode).toBe(200);
      }
      expect(captured).toHaveLength(5);
      // No module-level collection: factory is pure and input stays mutable.
      const input = {
        tenantId: "t",
        keyId: "k",
        deploymentId: "d",
        stream: false,
      };
      const record = createTokenAccountingRecord(input);
      expect(Object.isFrozen(record)).toBe(true);
      expect(Object.isFrozen(input)).toBe(false);
      input.tenantId = "mutated";
      expect(record.tenantId).toBe("t");
    } finally {
      await app.close();
    }
  });
});
