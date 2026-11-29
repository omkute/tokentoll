import type { ProviderConfigRecord, ProviderKind } from "../db/types.js";
import { createAnthropicAdapter } from "./anthropic.js";
import { createAzureOpenAiAdapter } from "./azure.js";
import { createBedrockAdapter } from "./bedrock.js";
import { createGeminiAdapter } from "./gemini.js";
import { createMockAdapter } from "./mock.js";
import { createOpenAiCompatibleAdapter } from "./openai-compatible.js";
import type { ProviderAdapter } from "./types.js";

export type AdapterRegistry = ReadonlyMap<ProviderKind, ProviderAdapter>;

export interface RouteCandidate {
  readonly config: ProviderConfigRecord;
  readonly model: string;
}

export function createAdapterRegistry(): AdapterRegistry {
  return new Map<ProviderKind, ProviderAdapter>([
    [
      "openai",
      createOpenAiCompatibleAdapter({ kind: "openai", requireKey: true }),
    ],
    [
      "ollama",
      createOpenAiCompatibleAdapter({ kind: "ollama", requireKey: false }),
    ],
    ["gemini", createGeminiAdapter()],
    ["anthropic", createAnthropicAdapter()],
    ["azure", createAzureOpenAiAdapter()],
    ["bedrock", createBedrockAdapter()],
    [
      "nemotron",
      createOpenAiCompatibleAdapter({ kind: "nemotron", requireKey: true }),
    ],
    ["mock", createMockAdapter()],
  ]);
}

function matchPattern(value: string, pattern: string): boolean {
  if (pattern === "*") {
    return true;
  }
  if (pattern.endsWith("*")) {
    return value.startsWith(pattern.slice(0, -1));
  }
  return value === pattern;
}

/**
 * Checks whether a requested model matches any allowlist pattern from a role
 * or virtual key (e.g. "*", "ollama/*", "gemini-2.5-flash").
 */
export function isModelAllowed(
  requestedModel: string,
  allowedPatterns: readonly string[],
): boolean {
  const normalized = requestedModel.trim();
  const bare = normalized.includes("/")
    ? normalized.slice(normalized.indexOf("/") + 1)
    : normalized;
  return allowedPatterns.some(
    (pattern) =>
      matchPattern(normalized, pattern) || matchPattern(bare, pattern),
  );
}

/**
 * Resolves ordered primary + failover provider candidates for a requested model.
 * Supports explicit prefixes (`openai/gpt-4o`, `gemini/gemini-2.5-flash`,
 * `ollama/llama3.2`, `mock/echo-fast`) or bare model matching.
 */
export function resolveCandidateProviders(
  requestedModel: string,
  providers: readonly ProviderConfigRecord[],
): RouteCandidate[] {
  const enabled = providers
    .filter((p) => p.enabled)
    .sort((a, b) => a.priority - b.priority);

  const slashIdx = requestedModel.indexOf("/");
  const explicitPrefix =
    slashIdx > 0 ? requestedModel.slice(0, slashIdx) : null;
  const bareModel =
    slashIdx > 0 ? requestedModel.slice(slashIdx + 1) : requestedModel;

  if (explicitPrefix === "mock") {
    const mockProv = enabled.find((p) => p.provider === "mock");
    return mockProv ? [{ config: mockProv, model: requestedModel }] : [];
  }

  const realEnabled = enabled.filter((p) => p.provider !== "mock");
  const candidates: RouteCandidate[] = [];
  const used = new Set<ProviderKind>();

  if (explicitPrefix) {
    const exactProv = realEnabled.find((p) => p.provider === explicitPrefix);
    if (exactProv) {
      candidates.push({ config: exactProv, model: bareModel });
      used.add(exactProv.provider);
    }
  } else {
    const owner = realEnabled.find((p) => p.models.includes(bareModel));
    if (owner) {
      candidates.push({ config: owner, model: bareModel });
      used.add(owner.provider);
    } else if (bareModel.startsWith("gpt-") || bareModel.startsWith("o")) {
      const openai = realEnabled.find((p) => p.provider === "openai");
      if (openai) {
        candidates.push({ config: openai, model: bareModel });
        used.add("openai");
      }
    } else if (bareModel.startsWith("gemini")) {
      const gemini = realEnabled.find((p) => p.provider === "gemini");
      if (gemini) {
        candidates.push({ config: gemini, model: bareModel });
        used.add("gemini");
      }
    } else if (bareModel.startsWith("claude-")) {
      const anthropic = realEnabled.find((p) => p.provider === "anthropic");
      if (anthropic) {
        candidates.push({ config: anthropic, model: bareModel });
        used.add("anthropic");
      }
    } else if (
      bareModel.startsWith("amazon.") ||
      bareModel.startsWith("meta.")
    ) {
      const bedrock = realEnabled.find((p) => p.provider === "bedrock");
      if (bedrock) {
        candidates.push({ config: bedrock, model: bareModel });
        used.add("bedrock");
      }
    } else {
      const ollama = realEnabled.find((p) => p.provider === "ollama");
      if (ollama) {
        candidates.push({ config: ollama, model: bareModel });
        used.add("ollama");
      }
    }
  }

  // Append remaining enabled real providers as ordered automatic failover targets
  for (const prov of realEnabled) {
    if (!used.has(prov.provider)) {
      const fallbackModel = prov.models[0] ?? bareModel;
      candidates.push({ config: prov, model: fallbackModel });
      used.add(prov.provider);
    }
  }

  return candidates;
}
