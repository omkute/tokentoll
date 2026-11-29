import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAnthropicAdapter } from "../src/providers/anthropic.js";
import { createAzureOpenAiAdapter } from "../src/providers/azure.js";
import { createBedrockAdapter } from "../src/providers/bedrock.js";
import { createGeminiAdapter } from "../src/providers/gemini.js";
import { createMockAdapter } from "../src/providers/mock.js";
import { createOpenAiCompatibleAdapter } from "../src/providers/openai-compatible.js";

describe("providers adapters", () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = "";

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/chat/completions") {
          return req.json().then((raw) => {
            const body = raw as { stream?: boolean; model: string };
            if (body.stream) {
              const stream = new ReadableStream({
                start(controller) {
                  const enc = new TextEncoder();
                  controller.enqueue(
                    enc.encode(
                      `data: ${JSON.stringify({
                        id: "c1",
                        object: "chat.completion.chunk",
                        created: 1,
                        model: body.model,
                        choices: [
                          {
                            index: 0,
                            delta: { role: "assistant", content: "Hi " },
                            finish_reason: null,
                          },
                        ],
                      })}\n\n`,
                    ),
                  );
                  controller.enqueue(
                    enc.encode(
                      `data: ${JSON.stringify({
                        id: "c1",
                        object: "chat.completion.chunk",
                        created: 1,
                        model: body.model,
                        choices: [
                          {
                            index: 0,
                            delta: { content: "there" },
                            finish_reason: "stop",
                          },
                        ],
                        usage: {
                          prompt_tokens: 5,
                          completion_tokens: 2,
                          total_tokens: 7,
                        },
                      })}\n\n`,
                    ),
                  );
                  controller.enqueue(enc.encode("data: [DONE]\n\n"));
                  controller.close();
                },
              });
              return new Response(stream, {
                headers: { "content-type": "text/event-stream" },
              });
            }
            return Response.json({
              id: "cmpl-1",
              object: "chat.completion",
              created: 1,
              model: body.model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: "Hello from OpenAI",
                  },
                  finish_reason: "stop",
                },
              ],
              usage: {
                prompt_tokens: 8,
                completion_tokens: 4,
                total_tokens: 12,
              },
            });
          });
        }

        if (url.pathname.endsWith(":generateContent")) {
          return Response.json({
            candidates: [
              {
                content: { parts: [{ text: "Hello from Gemini" }] },
                finishReason: "STOP",
              },
            ],
            usageMetadata: {
              promptTokenCount: 6,
              candidatesTokenCount: 3,
              totalTokenCount: 9,
            },
          });
        }

        if (url.pathname.endsWith(":streamGenerateContent")) {
          const stream = new ReadableStream({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(
                enc.encode(
                  `data: ${JSON.stringify({
                    candidates: [
                      {
                        content: { parts: [{ text: "Gem " }] },
                      },
                    ],
                  })}\n\n`,
                ),
              );
              controller.enqueue(
                enc.encode(
                  `data: ${JSON.stringify({
                    candidates: [
                      {
                        content: { parts: [{ text: "SSE" }] },
                        finishReason: "STOP",
                      },
                    ],
                    usageMetadata: {
                      promptTokenCount: 4,
                      candidatesTokenCount: 2,
                      totalTokenCount: 6,
                    },
                  })}\n\n`,
                ),
              );
              controller.close();
            },
          });
          return new Response(stream, {
            headers: { "content-type": "text/event-stream" },
          });
        }

        if (url.pathname === "/api/tags") {
          return Response.json({ models: [{ name: "llama3.2" }] });
        }

        if (url.pathname === "/v1/messages" || url.pathname === "/messages") {
          return req.json().then((raw) => {
            const body = raw as { stream?: boolean; model: string };
            if (body.stream) {
              const stream = new ReadableStream({
                start(controller) {
                  const enc = new TextEncoder();
                  controller.enqueue(
                    enc.encode(
                      `data: ${JSON.stringify({
                        type: "message_start",
                        message: { usage: { input_tokens: 15 } },
                      })}\n\n`,
                    ),
                  );
                  controller.enqueue(
                    enc.encode(
                      `data: ${JSON.stringify({
                        type: "content_block_delta",
                        delta: { text: "Hello Claude" },
                      })}\n\n`,
                    ),
                  );
                  controller.enqueue(
                    enc.encode(
                      `data: ${JSON.stringify({
                        type: "message_delta",
                        delta: { stop_reason: "end_turn" },
                        usage: { output_tokens: 8 },
                      })}\n\n`,
                    ),
                  );
                  controller.close();
                },
              });
              return new Response(stream, {
                headers: { "content-type": "text/event-stream" },
              });
            }
            return Response.json({
              id: "msg-123",
              content: [{ type: "text", text: "Hello from Anthropic" }],
              stop_reason: "end_turn",
              usage: { input_tokens: 10, output_tokens: 5 },
            });
          });
        }

        if (url.pathname.includes("/openai/deployments/")) {
          return Response.json({
            id: "az-123",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "Hello from Azure" },
                finish_reason: "stop",
              },
            ],
            usage: {
              prompt_tokens: 7,
              completion_tokens: 4,
              total_tokens: 11,
            },
          });
        }

        if (url.pathname.includes("/converse")) {
          return Response.json({
            output: {
              message: {
                content: [{ text: "Hello from Bedrock" }],
              },
            },
            stopReason: "end_turn",
            usage: { inputTokens: 12, outputTokens: 6, totalTokens: 18 },
          });
        }

        return new Response("Not Found", { status: 404 });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  test("OpenAI-compatible & Ollama adapters support JSON and SSE", async () => {
    const openai = createOpenAiCompatibleAdapter({
      kind: "openai",
      requireKey: true,
    });
    const res = await openai.complete(
      { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] },
      {
        apiKey: "sk-test",
        baseUrl,
        model: "gpt-4o",
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(res.choices[0]?.message.content).toBe("Hello from OpenAI");
    expect(res.usage.total_tokens).toBe(12);

    const ollama = createOpenAiCompatibleAdapter({
      kind: "ollama",
      requireKey: false,
    });
    const probe = await ollama.testConnection({
      apiKey: null,
      baseUrl,
      signal: AbortSignal.timeout(5000),
    });
    expect(probe.ok).toBe(true);
    expect(probe.discoveredModels).toContain("llama3.2");

    let streamedText = "";
    for await (const chunk of ollama.stream(
      {
        model: "llama3.2",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      },
      {
        apiKey: null,
        baseUrl,
        model: "llama3.2",
        signal: AbortSignal.timeout(5000),
      },
    )) {
      streamedText += chunk.choices[0]?.delta.content ?? "";
    }
    expect(streamedText).toBe("Hi there");
  });

  test("Google Gemini adapter translates JSON and SSE responses", async () => {
    const gemini = createGeminiAdapter();
    const res = await gemini.complete(
      {
        model: "gemini-2.5-flash",
        messages: [
          { role: "system", content: "Be concise" },
          { role: "user", content: "hi" },
        ],
      },
      {
        apiKey: "gem-test",
        baseUrl,
        model: "gemini-2.5-flash",
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(res.choices[0]?.message.content).toBe("Hello from Gemini");
    expect(res.usage.total_tokens).toBe(9);

    let streamed = "";
    let finalUsage = 0;
    for await (const chunk of gemini.stream(
      {
        model: "gemini-2.5-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      },
      {
        apiKey: "gem-test",
        baseUrl,
        model: "gemini-2.5-flash",
        signal: AbortSignal.timeout(5000),
      },
    )) {
      streamed += chunk.choices[0]?.delta.content ?? "";
      if (chunk.usage) {
        finalUsage = chunk.usage.total_tokens;
      }
    }
    expect(streamed).toBe("Gem SSE");
    expect(finalUsage).toBe(6);
  });

  test("Mock adapter handles completion and streaming cleanly", async () => {
    const mock = createMockAdapter();
    const res = await mock.complete(
      {
        model: "mock/echo-fast",
        messages: [{ role: "user", content: "ping" }],
      },
      {
        apiKey: null,
        baseUrl: "mock://local",
        model: "mock/echo-fast",
        signal: AbortSignal.timeout(1000),
      },
    );
    expect(res.choices[0]?.message.content).toContain("ping");
  });

  test("Anthropic adapter translates Messages API and streaming chunks", async () => {
    const anthropic = createAnthropicAdapter();
    const res = await anthropic.complete(
      {
        model: "claude-3-5-sonnet-20241022",
        messages: [
          { role: "system", content: "system instructions" },
          { role: "user", content: "hello claude" },
        ],
      },
      {
        apiKey: "ant-test-key",
        baseUrl: `${baseUrl}/v1`,
        model: "claude-3-5-sonnet-20241022",
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(res.choices[0]?.message.content).toBe("Hello from Anthropic");
    expect(res.usage.total_tokens).toBe(15);

    let streamed = "";
    let finalUsage = 0;
    for await (const chunk of anthropic.stream(
      {
        model: "claude-3-5-sonnet-20241022",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      },
      {
        apiKey: "ant-test-key",
        baseUrl: `${baseUrl}/v1`,
        model: "claude-3-5-sonnet-20241022",
        signal: AbortSignal.timeout(5000),
      },
    )) {
      streamed += chunk.choices[0]?.delta.content ?? "";
      if (chunk.usage) {
        finalUsage = chunk.usage.total_tokens;
      }
    }
    expect(streamed).toBe("Hello Claude");
    expect(finalUsage).toBe(23);
  });

  test("Azure OpenAI and AWS Bedrock adapters handle completions", async () => {
    const azure = createAzureOpenAiAdapter();
    const azRes = await azure.complete(
      {
        model: "gpt-4o",
        messages: [{ role: "user", content: "azure hello" }],
      },
      {
        apiKey: "az-key",
        baseUrl,
        model: "gpt-4o",
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(azRes.choices[0]?.message.content).toBe("Hello from Azure");
    expect(azRes.usage.total_tokens).toBe(11);

    const bedrock = createBedrockAdapter();
    const bedRes = await bedrock.complete(
      {
        model: "anthropic.claude-3-5-sonnet",
        messages: [{ role: "user", content: "bedrock hello" }],
      },
      {
        apiKey: "bed-key",
        baseUrl,
        model: "anthropic.claude-3-5-sonnet",
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(bedRes.choices[0]?.message.content).toBe("Hello from Bedrock");
    expect(bedRes.usage.total_tokens).toBe(18);
  });

  test("NVIDIA Nemotron adapter completes OpenAI-compatible chat requests", async () => {
    const nemotron = createOpenAiCompatibleAdapter({
      kind: "nemotron",
      requireKey: true,
    });
    const res = await nemotron.complete(
      {
        model: "nvidia/llama-3.1-nemotron-70b-instruct",
        messages: [{ role: "user", content: "hi nemotron" }],
      },
      {
        apiKey: "nvapi-test",
        baseUrl,
        model: "nvidia/llama-3.1-nemotron-70b-instruct",
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(res.choices[0]?.message.content).toBe("Hello from OpenAI");
    expect(res.usage.total_tokens).toBe(12);
  });
});
