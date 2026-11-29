import type { ProviderKind } from "../db/types.js";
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

function normalizeBaseUrl(raw: string): string {
  return raw.replace(/\/+$/, "");
}

function buildHeaders(apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.slice(0, 400) || response.statusText;
  } catch {
    return response.statusText || "Upstream error";
  }
}

export function createOpenAiCompatibleAdapter(options: {
  readonly kind: "openai" | "ollama" | "nemotron";
  readonly requireKey: boolean;
}): ProviderAdapter {
  const { kind, requireKey } = options;

  function chatEndpoint(baseUrl: string): string {
    const clean = normalizeBaseUrl(baseUrl);
    if (kind === "ollama") {
      return clean.endsWith("/v1")
        ? `${clean}/chat/completions`
        : `${clean}/v1/chat/completions`;
    }
    return clean.endsWith("/v1")
      ? `${clean}/chat/completions`
      : `${clean}/v1/chat/completions`;
  }

  return {
    kind,

    async complete(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): Promise<NormalizedChatResponse> {
      if (requireKey && !context.apiKey) {
        throw new UpstreamProviderError(
          kind,
          401,
          `${kind} API key is not configured`,
          false,
        );
      }
      const response = await fetch(chatEndpoint(context.baseUrl), {
        method: "POST",
        headers: buildHeaders(context.apiKey),
        body: JSON.stringify({
          model: context.model,
          messages: request.messages,
          ...(request.temperature !== undefined
            ? { temperature: request.temperature }
            : {}),
          ...(request.max_tokens !== undefined
            ? { max_tokens: request.max_tokens }
            : {}),
          stream: false,
        }),
        signal: context.signal,
      });

      if (!response.ok) {
        const message = await readErrorBody(response);
        throw new UpstreamProviderError(
          kind,
          response.status,
          message,
          isRetryableHttpStatus(response.status),
        );
      }

      const data = (await response.json()) as Partial<NormalizedChatResponse>;
      const fallbackPrompt = estimatePromptTokens(request.messages);
      const choiceText = data.choices?.[0]?.message?.content ?? "";
      const fallbackCompletion = Math.max(1, Math.ceil(choiceText.length / 4));
      const usage = data.usage ?? {
        prompt_tokens: fallbackPrompt,
        completion_tokens: fallbackCompletion,
        total_tokens: fallbackPrompt + fallbackCompletion,
      };

      return {
        id: data.id ?? `chatcmpl-${crypto.randomUUID().slice(0, 12)}`,
        object: "chat.completion",
        created: data.created ?? Math.floor(Date.now() / 1000),
        model: data.model ?? context.model,
        choices: data.choices ?? [
          {
            index: 0,
            message: { role: "assistant", content: choiceText },
            finish_reason: "stop",
          },
        ],
        usage,
      };
    },

    async *stream(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): AsyncIterable<NormalizedStreamChunk> {
      if (requireKey && !context.apiKey) {
        throw new UpstreamProviderError(
          kind,
          401,
          `${kind} API key is not configured`,
          false,
        );
      }
      const response = await fetch(chatEndpoint(context.baseUrl), {
        method: "POST",
        headers: buildHeaders(context.apiKey),
        body: JSON.stringify({
          model: context.model,
          messages: request.messages,
          ...(request.temperature !== undefined
            ? { temperature: request.temperature }
            : {}),
          ...(request.max_tokens !== undefined
            ? { max_tokens: request.max_tokens }
            : {}),
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal: context.signal,
      });

      if (!response.ok || !response.body) {
        const message = await readErrorBody(response);
        throw new UpstreamProviderError(
          kind,
          response.status,
          message,
          isRetryableHttpStatus(response.status),
        );
      }

      for await (const payload of iterateSseDataPayloads(
        response.body,
        context.signal,
      )) {
        try {
          const chunk = JSON.parse(payload) as NormalizedStreamChunk;
          yield chunk;
        } catch {
          // Ignore malformed keepalive fragments
        }
      }
    },

    async testConnection(context): Promise<ProviderTestResult> {
      if (requireKey && !context.apiKey) {
        return {
          ok: false,
          message: "Missing API key",
          discoveredModels: [],
        };
      }
      const clean = normalizeBaseUrl(context.baseUrl);
      const url =
        kind === "ollama"
          ? `${clean.replace(/\/v1$/, "")}/api/tags`
          : clean.endsWith("/v1")
            ? `${clean}/models`
            : `${clean}/v1/models`;

      try {
        const response = await fetch(url, {
          method: "GET",
          headers: context.apiKey
            ? { authorization: `Bearer ${context.apiKey}` }
            : {},
          signal: context.signal,
        });
        if (!response.ok) {
          const msg = await readErrorBody(response);
          return {
            ok: false,
            message: `HTTP ${response.status}: ${msg}`,
            discoveredModels: [],
          };
        }
        const json = (await response.json()) as {
          data?: Array<{ id?: string }>;
          models?: Array<{ name?: string }>;
        };
        const discoveredModels =
          kind === "ollama"
            ? (json.models ?? [])
                .map((m) => m.name)
                .filter((m): m is string => typeof m === "string")
            : (json.data ?? [])
                .map((m) => m.id)
                .filter((m): m is string => typeof m === "string")
                .slice(0, 25);

        return {
          ok: true,
          message: `Connected (${discoveredModels.length} models found)`,
          discoveredModels,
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

export function isProviderKind(value: string): value is ProviderKind {
  return (
    value === "openai" ||
    value === "gemini" ||
    value === "ollama" ||
    value === "anthropic" ||
    value === "azure" ||
    value === "bedrock" ||
    value === "mock"
  );
}
