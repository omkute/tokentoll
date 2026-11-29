import type { ProviderKind } from "../db/types.js";

export interface ChatMessage {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string;
}

export interface ChatCompletionRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly temperature?: number;
  readonly max_tokens?: number;
  readonly stream?: boolean;
}

export interface TokenUsage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
}

export interface NormalizedChatResponse {
  readonly id: string;
  readonly object: "chat.completion";
  readonly created: number;
  readonly model: string;
  readonly choices: ReadonlyArray<{
    readonly index: number;
    readonly message: {
      readonly role: "assistant";
      readonly content: string;
    };
    readonly finish_reason: string;
  }>;
  readonly usage: TokenUsage;
}

export interface NormalizedStreamChunk {
  readonly id: string;
  readonly object: "chat.completion.chunk";
  readonly created: number;
  readonly model: string;
  readonly choices: ReadonlyArray<{
    readonly index: number;
    readonly delta: {
      readonly role?: "assistant";
      readonly content?: string;
    };
    readonly finish_reason: string | null;
  }>;
  readonly usage?: TokenUsage;
}

export interface ProviderCallContext {
  readonly apiKey: string | null;
  readonly baseUrl: string;
  readonly model: string;
  readonly signal: AbortSignal;
}

export interface ProviderTestResult {
  readonly ok: boolean;
  readonly message: string;
  readonly discoveredModels: readonly string[];
}

export interface ProviderAdapter {
  readonly kind: ProviderKind;
  complete(
    request: ChatCompletionRequest,
    context: ProviderCallContext,
  ): Promise<NormalizedChatResponse>;
  stream(
    request: ChatCompletionRequest,
    context: ProviderCallContext,
  ): AsyncIterable<NormalizedStreamChunk>;
  testConnection(context: {
    readonly apiKey: string | null;
    readonly baseUrl: string;
    readonly signal: AbortSignal;
  }): Promise<ProviderTestResult>;
}

export class UpstreamProviderError extends Error {
  readonly statusCode: number;
  readonly retryable: boolean;
  readonly provider: ProviderKind;

  constructor(
    provider: ProviderKind,
    statusCode: number,
    message: string,
    retryable: boolean,
  ) {
    super(message);
    this.name = "UpstreamProviderError";
    this.provider = provider;
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

export function estimatePromptTokens(messages: readonly ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content?.length ?? 0) + 12;
  }
  return Math.max(8, Math.ceil(chars / 4));
}
