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

interface GeminiPart {
  text?: string;
}

interface GeminiResponsePayload {
  candidates?: Array<{
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

function buildGeminiBody(request: ChatCompletionRequest) {
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{
    role: "user" | "model";
    parts: Array<{ text: string }>;
  }> = [];

  for (const msg of request.messages) {
    if (msg.role === "system") {
      systemParts.push({ text: msg.content });
    } else {
      contents.push({
        role: msg.role === "assistant" ? "model" : "user",
        parts: [{ text: msg.content }],
      });
    }
  }

  return {
    ...(systemParts.length > 0
      ? { systemInstruction: { parts: systemParts } }
      : {}),
    contents,
    generationConfig: {
      ...(request.temperature !== undefined
        ? { temperature: request.temperature }
        : {}),
      ...(request.max_tokens !== undefined
        ? { maxOutputTokens: request.max_tokens }
        : {}),
    },
  };
}

function extractText(payload: GeminiResponsePayload): string {
  const parts = payload.candidates?.[0]?.content?.parts ?? [];
  return parts.map((p) => p.text ?? "").join("");
}

function normalizeFinishReason(reason: string | undefined): string {
  if (!reason || reason === "STOP") {
    return "stop";
  }
  if (reason === "MAX_TOKENS") {
    return "length";
  }
  return reason.toLowerCase();
}

export function createGeminiAdapter(): ProviderAdapter {
  return {
    kind: "gemini",

    async complete(
      request: ChatCompletionRequest,
      context: ProviderCallContext,
    ): Promise<NormalizedChatResponse> {
      if (!context.apiKey) {
        throw new UpstreamProviderError(
          "gemini",
          401,
          "Google Gemini API key is not configured",
          false,
        );
      }
      const base = context.baseUrl.replace(/\/+$/, "");
      const url = `${base}/models/${encodeURIComponent(context.model)}:generateContent`;
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": context.apiKey,
        },
        body: JSON.stringify(buildGeminiBody(request)),
        signal: context.signal,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => response.statusText);
        throw new UpstreamProviderError(
          "gemini",
          response.status,
          errText.slice(0, 400),
          isRetryableHttpStatus(response.status),
        );
      }

      const data = (await response.json()) as GeminiResponsePayload;
      const content = extractText(data);
      const promptTokens =
        data.usageMetadata?.promptTokenCount ??
        estimatePromptTokens(request.messages);
      const completionTokens =
        data.usageMetadata?.candidatesTokenCount ??
        Math.max(1, Math.ceil(content.length / 4));
      const totalTokens =
        data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens;

      return {
        id: `chatcmpl-gem-${crypto.randomUUID().slice(0, 10)}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: context.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: normalizeFinishReason(
              data.candidates?.[0]?.finishReason,
            ),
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
          "gemini",
          401,
          "Google Gemini API key is not configured",
          false,
        );
      }
      const base = context.baseUrl.replace(/\/+$/, "");
      const url = `${base}/models/${encodeURIComponent(context.model)}:streamGenerateContent?alt=sse`;
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": context.apiKey,
        },
        body: JSON.stringify(buildGeminiBody(request)),
        signal: context.signal,
      });

      if (!response.ok || !response.body) {
        const errText = await response.text().catch(() => response.statusText);
        throw new UpstreamProviderError(
          "gemini",
          response.status,
          errText.slice(0, 400),
          isRetryableHttpStatus(response.status),
        );
      }

      const id = `chatcmpl-gem-${crypto.randomUUID().slice(0, 10)}`;
      const created = Math.floor(Date.now() / 1000);
      let sentRole = false;

      for await (const payload of iterateSseDataPayloads(
        response.body,
        context.signal,
      )) {
        let parsed: GeminiResponsePayload;
        try {
          parsed = JSON.parse(payload) as GeminiResponsePayload;
        } catch {
          continue;
        }
        const deltaText = extractText(parsed);
        const finishRaw = parsed.candidates?.[0]?.finishReason;
        const usageMeta = parsed.usageMetadata;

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
                ...(deltaText ? { content: deltaText } : {}),
              },
              finish_reason: finishRaw
                ? normalizeFinishReason(finishRaw)
                : null,
            },
          ],
          ...(usageMeta
            ? {
                usage: {
                  prompt_tokens: usageMeta.promptTokenCount ?? 0,
                  completion_tokens: usageMeta.candidatesTokenCount ?? 0,
                  total_tokens:
                    usageMeta.totalTokenCount ??
                    (usageMeta.promptTokenCount ?? 0) +
                      (usageMeta.candidatesTokenCount ?? 0),
                },
              }
            : {}),
        };
        sentRole = true;
      }
    },

    async testConnection(context): Promise<ProviderTestResult> {
      if (!context.apiKey) {
        return {
          ok: false,
          message: "Missing Google Gemini API key",
          discoveredModels: [],
        };
      }
      const base = context.baseUrl.replace(/\/+$/, "");
      try {
        const response = await fetch(`${base}/models`, {
          method: "GET",
          headers: { "x-goog-api-key": context.apiKey },
          signal: context.signal,
        });
        if (!response.ok) {
          const text = await response.text().catch(() => response.statusText);
          return {
            ok: false,
            message: `HTTP ${response.status}: ${text.slice(0, 200)}`,
            discoveredModels: [],
          };
        }
        const data = (await response.json()) as {
          models?: Array<{ name?: string }>;
        };
        const discoveredModels = (data.models ?? [])
          .map((m) => m.name?.replace(/^models\//, "") ?? "")
          .filter((name) => name.startsWith("gemini"))
          .slice(0, 20);
        return {
          ok: true,
          message: `Connected (${discoveredModels.length} Gemini models)`,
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
