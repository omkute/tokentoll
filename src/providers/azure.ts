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

function resolveAzureUrl(baseUrl: string, model: string): string {
  const clean = baseUrl.replace(/\/+$/, "");
  // If baseUrl already contains a full chat/completions path
  if (clean.includes("/chat/completions")) {
    return clean;
  }
  // If deployment placeholder or model path
  const apiVersion = "api-version=2024-02-15-preview";
  if (clean.includes("/deployments/")) {
    return clean.includes("?")
      ? `${clean}&${apiVersion}`
      : `${clean}/chat/completions?${apiVersion}`;
  }
  return `${clean}/openai/deployments/${encodeURIComponent(model)}/chat/completions?${apiVersion}`;
}

export function createAzureOpenAiAdapter(): ProviderAdapter {
  return {
    kind: "azure",

    async complete(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): Promise<NormalizedChatResponse> {
      if (!context.apiKey) {
        throw new UpstreamProviderError(
          "azure",
          401,
          "Azure OpenAI API key is not configured",
          false,
        );
      }

      const url = resolveAzureUrl(context.baseUrl, context.model);
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "api-key": context.apiKey,
        },
        body: JSON.stringify({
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
        const errText = await response.text().catch(() => response.statusText);
        throw new UpstreamProviderError(
          "azure",
          response.status,
          errText.slice(0, 400),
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
        id: data.id ?? `chatcmpl-az-${crypto.randomUUID().slice(0, 10)}`,
        object: "chat.completion",
        created: data.created ?? Math.floor(Date.now() / 1000),
        model: context.model,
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
      if (!context.apiKey) {
        throw new UpstreamProviderError(
          "azure",
          401,
          "Azure OpenAI API key is not configured",
          false,
        );
      }

      const url = resolveAzureUrl(context.baseUrl, context.model);
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "api-key": context.apiKey,
        },
        body: JSON.stringify({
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
        const errText = await response.text().catch(() => response.statusText);
        throw new UpstreamProviderError(
          "azure",
          response.status,
          errText.slice(0, 400),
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
          // ignore keepalive/partial frames
        }
      }
    },

    async testConnection(context): Promise<ProviderTestResult> {
      if (!context.apiKey) {
        return {
          ok: false,
          message: "Missing Azure API key",
          discoveredModels: [],
        };
      }
      try {
        const clean = context.baseUrl.replace(/\/+$/, "");
        const url = `${clean}/openai/models?api-version=2024-02-15-preview`;
        const response = await fetch(url, {
          method: "GET",
          headers: { "api-key": context.apiKey },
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
            message: `Connected (${discoveredModels.length} models)`,
            discoveredModels,
          };
        }

        return {
          ok: false,
          message: `HTTP ${response.status}: ${response.statusText}`,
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
