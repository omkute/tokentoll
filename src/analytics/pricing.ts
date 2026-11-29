export interface ModelPricing {
  readonly promptPerMillion: number;
  readonly completionPerMillion: number;
}

export const MODEL_PRICING_TABLE: Record<string, ModelPricing> = {
  // OpenAI
  "gpt-4o": { promptPerMillion: 2.5, completionPerMillion: 10.0 },
  "gpt-4o-mini": { promptPerMillion: 0.15, completionPerMillion: 0.6 },
  "gpt-4.1-mini": { promptPerMillion: 0.2, completionPerMillion: 0.8 },
  o1: { promptPerMillion: 15.0, completionPerMillion: 60.0 },
  "o3-mini": { promptPerMillion: 1.1, completionPerMillion: 4.4 },

  // Google Gemini
  "gemini-2.5-flash": { promptPerMillion: 0.075, completionPerMillion: 0.3 },
  "gemini-2.5-pro": { promptPerMillion: 1.25, completionPerMillion: 5.0 },
  "gemini-1.5-flash": { promptPerMillion: 0.075, completionPerMillion: 0.3 },
  "gemini-1.5-pro": { promptPerMillion: 1.25, completionPerMillion: 5.0 },

  // Anthropic Claude
  "claude-3-7-sonnet-20250219": {
    promptPerMillion: 3.0,
    completionPerMillion: 15.0,
  },
  "claude-3-5-sonnet-20241022": {
    promptPerMillion: 3.0,
    completionPerMillion: 15.0,
  },
  "claude-3-5-haiku-20241022": {
    promptPerMillion: 0.8,
    completionPerMillion: 4.0,
  },

  // Bedrock
  "anthropic.claude-3-5-sonnet-20241022-v2:0": {
    promptPerMillion: 3.0,
    completionPerMillion: 15.0,
  },
  "amazon.nova-lite-v1:0": {
    promptPerMillion: 0.06,
    completionPerMillion: 0.24,
  },

  // NVIDIA Nemotron
  "nvidia/llama-3.1-nemotron-70b-instruct": {
    promptPerMillion: 0.35,
    completionPerMillion: 0.4,
  },
  "llama-3.1-nemotron-70b-instruct": {
    promptPerMillion: 0.35,
    completionPerMillion: 0.4,
  },
  "nvidia/nemotron-4-340b-instruct": {
    promptPerMillion: 1.0,
    completionPerMillion: 2.0,
  },
  "nemotron-4-340b-instruct": {
    promptPerMillion: 1.0,
    completionPerMillion: 2.0,
  },
  "nvidia/nemotron-mini-4b-instruct": {
    promptPerMillion: 0.05,
    completionPerMillion: 0.1,
  },
  "nemotron-mini-4b-instruct": {
    promptPerMillion: 0.05,
    completionPerMillion: 0.1,
  },

  // Self-hosted / Free
  "llama3.2": { promptPerMillion: 0.0, completionPerMillion: 0.0 },
  "qwen2.5:7b": { promptPerMillion: 0.0, completionPerMillion: 0.0 },
  "mock/echo-fast": { promptPerMillion: 0.0, completionPerMillion: 0.0 },
};

const DEFAULT_PRICING: ModelPricing = {
  promptPerMillion: 1.0,
  completionPerMillion: 3.0,
};

export function resolveModelPricing(modelName: string): ModelPricing {
  const clean = modelName.trim().toLowerCase();
  if (MODEL_PRICING_TABLE[clean]) {
    return MODEL_PRICING_TABLE[clean]!;
  }
  const stripped = clean.replace(
    /^(openai|gemini|anthropic|azure|bedrock|ollama|nemotron|nvidia|mock)\//,
    "",
  );
  if (MODEL_PRICING_TABLE[stripped]) {
    return MODEL_PRICING_TABLE[stripped]!;
  }
  if (stripped.startsWith("mock") || stripped.startsWith("ollama")) {
    return { promptPerMillion: 0.0, completionPerMillion: 0.0 };
  }
  return DEFAULT_PRICING;
}

export function calculateCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const pricing = resolveModelPricing(model);
  const promptCost = (promptTokens / 1_000_000) * pricing.promptPerMillion;
  const completionCost =
    (completionTokens / 1_000_000) * pricing.completionPerMillion;
  const total = promptCost + completionCost;
  return Math.round(total * 1_000_000) / 1_000_000;
}
