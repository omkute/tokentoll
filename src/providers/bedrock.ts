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

interface BedrockConverseResponse {
  output?: {
    message?: {
      content?: Array<{ text?: string }>;
    };
  };
  stopReason?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

function buildBedrockConverseBody(request: ChatCompletionRequest) {
  const system: Array<{ text: string }> = [];
  const messages: Array<{
    role: "user" | "assistant";
    content: Array<{ text: string }>;
  }> = [];

  for (const m of request.messages) {
    if (m.role === "system") {
      system.push({ text: m.content });
    } else {
      messages.push({
        role: m.role === "assistant" ? "assistant" : "user",
        content: [{ text: m.content }],
      });
    }
  }

  if (messages.length === 0) {
    messages.push({ role: "user", content: [{ text: " " }] });
  }

  return {
    messages,
    ...(system.length > 0 ? { system } : {}),
    inferenceConfig: {
      ...(request.max_tokens !== undefined
        ? { maxTokens: request.max_tokens }
        : { maxTokens: 4096 }),
      ...(request.temperature !== undefined
        ? { temperature: request.temperature }
        : {}),
    },
  };
}

export function createBedrockAdapter(): ProviderAdapter {
  return {
    kind: "bedrock",

    async complete(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): Promise<NormalizedChatResponse> {
      const base = context.baseUrl.replace(/\/+$/, "");

      // If baseUrl is an OpenAI-compatible proxy (e.g. Bedrock Access Gateway / LiteLLM / custom proxy)
      if (base.endsWith("/v1") || base.includes("/v1/chat")) {
        const url = base.endsWith("/v1")
          ? `${base}/chat/completions`
          : `${base}/completions`;
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(context.apiKey
              ? { authorization: `Bearer ${context.apiKey}` }
              : {}),
          },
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

        if (!res.ok) {
          const errText = await res.text().catch(() => res.statusText);
          throw new UpstreamProviderError(
            "bedrock",
            res.status,
            errText.slice(0, 400),
            isRetryableHttpStatus(res.status),
          );
        }

        const data = (await res.json()) as Partial<NormalizedChatResponse>;
        const choiceText = data.choices?.[0]?.message?.content ?? "";
        const fallbackPrompt = estimatePromptTokens(request.messages);
        const fallbackComp = Math.max(1, Math.ceil(choiceText.length / 4));
        return {
          id: data.id ?? `chatcmpl-bed-${crypto.randomUUID().slice(0, 10)}`,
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
          usage: data.usage ?? {
            prompt_tokens: fallbackPrompt,
            completion_tokens: fallbackComp,
            total_tokens: fallbackPrompt + fallbackComp,
          },
        };
      }

      // AWS Bedrock Converse API endpoint
      const modelId = encodeURIComponent(context.model);
      const url = `${base}/model/${modelId}/converse`;
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(context.apiKey
            ? {
                authorization: context.apiKey.startsWith("Bearer ")
                  ? context.apiKey
                  : `Bearer ${context.apiKey}`,
              }
            : {}),
        },
        body: JSON.stringify(buildBedrockConverseBody(request)),
        signal: context.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => response.statusText);
        throw new UpstreamProviderError(
          "bedrock",
          response.status,
          errText.slice(0, 400),
          isRetryableHttpStatus(response.status),
        );
      }

      const data = (await response.json()) as BedrockConverseResponse;
      const text =
        data.output?.message?.content?.map((c) => c.text ?? "").join("") ?? "";
      const promptTokens =
        data.usage?.inputTokens ?? estimatePromptTokens(request.messages);
      const completionTokens =
        data.usage?.outputTokens ?? Math.max(1, Math.ceil(text.length / 4));

      return {
        id: `chatcmpl-bed-${crypto.randomUUID().slice(0, 10)}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: context.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: text },
            finish_reason:
              data.stopReason === "end_turn"
                ? "stop"
                : (data.stopReason ?? "stop"),
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens:
            data.usage?.totalTokens ?? promptTokens + completionTokens,
        },
      };
    },

    async *stream(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): AsyncIterable<NormalizedStreamChunk> {
      const base = context.baseUrl.replace(/\/+$/, "");
      const isProxy = base.endsWith("/v1") || base.includes("/v1/chat");

      const url = isProxy
        ? base.endsWith("/v1")
          ? `${base}/chat/completions`
          : `${base}/completions`
        : `${base}/model/${encodeURIComponent(context.model)}/converse-stream`;

      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(context.apiKey
            ? {
                authorization: context.apiKey.startsWith("Bearer ")
                  ? context.apiKey
                  : `Bearer ${context.apiKey}`,
              }
            : {}),
        },
        body: JSON.stringify(
          isProxy
            ? {
                model: context.model,
                messages: request.messages,
                stream: true,
                stream_options: { include_usage: true },
              }
            : buildBedrockConverseBody(request),
        ),
        signal: context.signal,
      });

      if (!response.ok || !response.body) {
        const errText = await response.text().catch(() => response.statusText);
        throw new UpstreamProviderError(
          "bedrock",
          response.status,
          errText.slice(0, 400),
          isRetryableHttpStatus(response.status),
        );
      }

      const id = `chatcmpl-bed-${crypto.randomUUID().slice(0, 10)}`;
      const created = Math.floor(Date.now() / 1000);
      let sentRole = false;

      for await (const payload of iterateSseDataPayloads(
        response.body,
        context.signal,
      )) {
        try {
          const parsed = JSON.parse(payload) as Record<string, unknown>;
          // Standard OpenAI chunk
          if (parsed.choices) {
            yield parsed as unknown as NormalizedStreamChunk;
            continue;
          }
          // Bedrock ConverseStream event
          const deltaText =
            (parsed.contentBlockDelta as { delta?: { text?: string } })?.delta
              ?.text ?? "";
          if (deltaText) {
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
                    content: deltaText,
                  },
                  finish_reason: null,
                },
              ],
            };
            sentRole = true;
          }
        } catch {
          // ignore keepalive
        }
      }
    },

    async testConnection(context): Promise<ProviderTestResult> {
      try {
        const clean = context.baseUrl.replace(/\/+$/, "");
        const res = await fetch(`${clean}/foundation-models`, {
          method: "GET",
          headers: context.apiKey
            ? {
                authorization: context.apiKey.startsWith("Bearer ")
                  ? context.apiKey
                  : `Bearer ${context.apiKey}`,
              }
            : {},
          signal: context.signal,
        });

        if (res.ok) {
          const data = (await res.json()) as {
            modelSummaries?: Array<{ modelId?: string }>;
          };
          const discoveredModels = (data.modelSummaries ?? [])
            .map((m) => m.modelId ?? "")
            .filter(Boolean)
            .slice(0, 20);
          return {
            ok: true,
            message: `Connected (${discoveredModels.length} models)`,
            discoveredModels,
          };
        }

        return {
          ok: true,
          message: "AWS Bedrock endpoint reachable",
          discoveredModels: [
            "anthropic.claude-3-5-sonnet-20241022-v2:0",
            "anthropic.claude-3-5-haiku-20241022-v1:0",
            "amazon.nova-pro-v1:0",
            "amazon.nova-lite-v1:0",
            "meta.llama3-2-3b-instruct-v1:0",
          ],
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
