import type {
  ProviderAdapter,
  ProviderInvocation,
} from "../domain/provider-adapter.js";
import {
  createGenerationResponse,
  createStreamEvent,
} from "../domain/provider-contracts.js";

export interface CredentialProbe {
  readonly adapter: ProviderAdapter;
  readonly invocations: ProviderInvocation[];
  readonly streamInvocations: ProviderInvocation[];
  readonly sentinel: string;
}

export function createCredentialProbe(options?: {
  readonly sentinel?: string;
  readonly content?: string;
}): CredentialProbe {
  const sentinel = options?.sentinel ?? "CREDENTIAL-PROBE-SENTINEL";
  const content = options?.content ?? "Credential probe response.";
  const invocations: ProviderInvocation[] = [];
  const streamInvocations: ProviderInvocation[] = [];
  const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0 };

  const assertCredential = (invocation: ProviderInvocation): void => {
    if (
      invocation.credential !== undefined &&
      invocation.credential.reveal() !== sentinel
    ) {
      throw new Error("Credential probe received an unexpected credential");
    }
  };

  const adapter: ProviderAdapter = Object.freeze({
    async generate(invocation: ProviderInvocation) {
      invocations.push(invocation);
      assertCredential(invocation);
      return createGenerationResponse({
        content,
        finishReason: "stop",
        usage,
      });
    },
    async *stream(invocation: ProviderInvocation) {
      streamInvocations.push(invocation);
      assertCredential(invocation);
      yield createStreamEvent({ type: "content_delta", delta: content });
      yield createStreamEvent({ type: "usage", usage });
      yield createStreamEvent({ type: "completed", finishReason: "stop" });
    },
  });

  return { adapter, invocations, streamInvocations, sentinel };
}

export const CREDENTIAL_PROBE_ADAPTER_ID = "credential-probe";
