import {
  estimatePromptTokens,
  type ChatCompletionRequest,
  type NormalizedChatResponse,
  type NormalizedStreamChunk,
  type ProviderAdapter,
  type ProviderCallContext,
  type ProviderTestResult,
} from "./types.js";

export function createMockAdapter(): ProviderAdapter {
  return {
    kind: "mock",

    async complete(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): Promise<NormalizedChatResponse> {
      const lastUser =
        [...request.messages].reverse().find((m) => m.role === "user")
          ?.content ?? "ping";
      const content = `[mock:${context.model}] ${lastUser.slice(0, 120)}`;
      const promptTokens = estimatePromptTokens(request.messages);
      const completionTokens = Math.max(4, Math.ceil(content.length / 4));

      return {
        id: `chatcmpl-mock-${crypto.randomUUID().slice(0, 8)}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: context.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      };
    },

    async *stream(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): AsyncIterable<NormalizedStreamChunk> {
      const lastUser =
        [...request.messages].reverse().find((m) => m.role === "user")
          ?.content ?? "ping";
      const reply = `[mock:${context.model}] ${lastUser.slice(0, 120)}`;
      const mid = Math.ceil(reply.length / 2);
      const parts = [reply.slice(0, mid), reply.slice(mid)];
      const id = `chatcmpl-mock-${crypto.randomUUID().slice(0, 8)}`;
      const created = Math.floor(Date.now() / 1000);
      const promptTokens = estimatePromptTokens(request.messages);
      const completionTokens = Math.max(4, Math.ceil(reply.length / 4));

      yield {
        id,
        object: "chat.completion.chunk",
        created,
        model: context.model,
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: parts[0] ?? "" },
            finish_reason: null,
          },
        ],
      };
      yield {
        id,
        object: "chat.completion.chunk",
        created,
        model: context.model,
        choices: [
          {
            index: 0,
            delta: { content: parts[1] ?? "" },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      };
    },

    async testConnection(): Promise<ProviderTestResult> {
      return {
        ok: true,
        message: "Mock adapter ready",
        discoveredModels: ["mock/echo-fast"],
      };
    },
  };
}
