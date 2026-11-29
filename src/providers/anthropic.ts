import { isRetryableHttpStatus } from "../reliability/retry.js";
import { iterateSseDataPayloads } from "./sse.js";
import {
  UpstreamProviderError,
  estimatePromptTokens,
  type ChatCompletionRequest,
  type NormalizedChatResponse,
  type NormalizedStreamChunk,
  type ProviderAdapter,
  type ProviderCallContext,
  type ProviderTestResult,
} from "./types.js";

interface AnthropicMessagePayload {
  readonly id?: string;
  readonly type?: string;
  readonly role?: string;
  readonly content?: Array<{ type: string; text?: string }>;
  readonly stop_reason?: string;
  readonly usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

interface AnthropicStreamEvent {
  readonly type: string;
  readonly message?: {
    id?: string;
    model?: string;
    usage?: { input_tokens?: number };
  };
  readonly delta?: {
    text?: string;
    stop_reason?: string;
  };
  readonly usage?: {
    output_tokens?: number;
  };
}

function buildAnthropicHeaders(apiKey: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
  };
}

function buildAnthropicBody(request: ChatCompletionRequest, model: string) {
  let systemText = "";
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [];

  for (const m of request.messages) {
    if (m.role === "system") {
      systemText = systemText ? `${systemText}\n\n${m.content}` : m.content;
    } else {
      messages.push({
        role: m.role === "assistant" ? "assistant" : "user",
        content: m.content,
      });
    }
  }

  // Ensure at least one message
  if (messages.length === 0) {
    messages.push({ role: "user", content: " " });
  }

  return {
    model,
    messages,
    max_tokens: request.max_tokens ?? 4096,
    ...(systemText ? { system: systemText } : {}),
    ...(request.temperature !== undefined
      ? { temperature: request.temperature }
      : {}),
  };
}

function mapStopReason(reason: string | undefined): string {
  if (!reason || reason === "end_turn" || reason === "stop_sequence") {
    return "stop";
  }
  if (reason === "max_tokens") {
    return "length";
  }
  return reason;
}

export function createAnthropicAdapter(): ProviderAdapter {
  return {
    kind: "anthropic",

    async complete(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): Promise<NormalizedChatResponse> {
      if (!context.apiKey) {
        throw new UpstreamProviderError(
          "anthropic",
          401,
          "Anthropic API key is not configured",
          false,
        );
      }

      const base = context.baseUrl.replace(/\/+$/, "");
      const url = base.endsWith("/v1")
        ? `${base}/messages`
        : `${base}/v1/messages`;

      const response = await fetch(url, {
        method: "POST",
        headers: buildAnthropicHeaders(context.apiKey),
        body: JSON.stringify({
          ...buildAnthropicBody(request, context.model),
          stream: false,
        }),
        signal: context.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => response.statusText);
        throw new UpstreamProviderError(
          "anthropic",
          response.status,
          errText.slice(0, 400),
          isRetryableHttpStatus(response.status),
        );
      }

      const data = (await response.json()) as AnthropicMessagePayload;
      const text =
        data.content
          ?.filter((c) => c.type === "text")
          .map((c) => c.text ?? "")
          .join("") ?? "";

      const promptTokens =
        data.usage?.input_tokens ?? estimatePromptTokens(request.messages);
      const completionTokens =
        data.usage?.output_tokens ?? Math.max(1, Math.ceil(text.length / 4));
      const totalTokens = promptTokens + completionTokens;

      return {
        id: data.id ?? `msg-${crypto.randomUUID().slice(0, 12)}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: context.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: text },
            finish_reason: mapStopReason(data.stop_reason),
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: totalTokens,
        },
      };
    },

    async *stream(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): AsyncIterable<NormalizedStreamChunk> {
      if (!context.apiKey) {
        throw new UpstreamProviderError(
          "anthropic",
          401,
          "Anthropic API key is not configured",
          false,
        );
      }

      const base = context.baseUrl.replace(/\/+$/, "");
      const url = base.endsWith("/v1")
        ? `${base}/messages`
        : `${base}/v1/messages`;

      const response = await fetch(url, {
        method: "POST",
        headers: buildAnthropicHeaders(context.apiKey),
        body: JSON.stringify({
          ...buildAnthropicBody(request, context.model),
          stream: true,
        }),
        signal: context.signal,
      });

      if (!response.ok || !response.body) {
        const errText = await response.text().catch(() => response.statusText);
        throw new UpstreamProviderError(
          "anthropic",
          response.status,
          errText.slice(0, 400),
          isRetryableHttpStatus(response.status),
        );
      }

      const id = `msg-${crypto.randomUUID().slice(0, 12)}`;
      const created = Math.floor(Date.now() / 1000);
      let sentRole = false;
      let promptTokens = estimatePromptTokens(request.messages);
      let completionTokens = 0;

      for await (const payload of iterateSseDataPayloads(
        response.body,
        context.signal,
      )) {
        let event: AnthropicStreamEvent;
        try {
          event = JSON.parse(payload) as AnthropicStreamEvent;
        } catch {
          continue;
        }

        if (
          event.type === "message_start" &&
          event.message?.usage?.input_tokens
        ) {
          promptTokens = event.message.usage.input_tokens;
        }

        if (event.type === "content_block_delta" && event.delta?.text) {
          yield {
            id,
            object: "chat.completion.chunk",
            created,
            model: context.model,
            choices: [
              {
                index: 0,
                delta: {
                  ...(!sentRole ? { role: "assistant" as const } : {}),
                  content: event.delta.text,
                },
                finish_reason: null,
              },
            ],
          };
          sentRole = true;
        }

        if (event.type === "message_delta") {
          if (event.usage?.output_tokens) {
            completionTokens = event.usage.output_tokens;
          }
          const finishReason = mapStopReason(event.delta?.stop_reason);
          yield {
            id,
            object: "chat.completion.chunk",
            created,
            model: context.model,
            choices: [
              {
                index: 0,
                delta: {},
                finish_reason: finishReason,
              },
            ],
            usage: {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: promptTokens + completionTokens,
            },
          };
        }
      }
    },

    async testConnection(context): Promise<ProviderTestResult> {
      if (!context.apiKey) {
        return {
          ok: false,
          message: "Missing Anthropic API key",
          discoveredModels: [],
        };
      }
      const base = context.baseUrl.replace(/\/+$/, "");
      const url = base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;

      try {
        const response = await fetch(url, {
          method: "GET",
          headers: buildAnthropicHeaders(context.apiKey),
          signal: context.signal,
        });

        if (response.ok) {
          const data = (await response.json()) as {
            data?: Array<{ id?: string }>;
          };
          const discoveredModels = (data.data ?? [])
            .map((m) => m.id ?? "")
            .filter(Boolean);
          return {
            ok: true,
            message: `Connected (${discoveredModels.length} models found)`,
            discoveredModels:
              discoveredModels.length > 0
                ? discoveredModels
                : [
                    "claude-3-7-sonnet-20250219",
                    "claude-3-5-sonnet-20241022",
                    "claude-3-5-haiku-20241022",
                  ],
          };
        }

        // Fallback: models endpoint might not be available or 404 on some tiers, test with minimal message
        const testRes = await fetch(
          base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`,
          {
            method: "POST",
            headers: buildAnthropicHeaders(context.apiKey),
            body: JSON.stringify({
              model: "claude-3-5-haiku-20241022",
              max_tokens: 1,
              messages: [{ role: "user", content: "hi" }],
            }),
            signal: context.signal,
          },
        );

        if (testRes.ok || testRes.status === 400) {
          return {
            ok: true,
            message: "Connected to Anthropic API",
            discoveredModels: [
              "claude-3-7-sonnet-20250219",
              "claude-3-5-sonnet-20241022",
              "claude-3-5-haiku-20241022",
              "claude-3-opus-20240229",
            ],
          };
        }

        const msg = await testRes.text().catch(() => testRes.statusText);
        return {
          ok: false,
          message: `HTTP ${testRes.status}: ${msg.slice(0, 200)}`,
          discoveredModels: [],
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error ? error.message : "Connection test failed",
          discoveredModels: [],
        };
      }
    },
  };
}
