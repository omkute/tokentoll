import { describe, expect, test } from "bun:test";
import {
  calculateCostUsd,
  resolveModelPricing,
} from "../src/analytics/pricing.js";

describe("Model Pricing & Cost Calculation Engine", () => {
  test("resolves pricing for known models", () => {
    const gpt4o = resolveModelPricing("gpt-4o");
    expect(gpt4o.promptPerMillion).toBe(2.5);
    expect(gpt4o.completionPerMillion).toBe(10.0);

    const mini = resolveModelPricing("gpt-4o-mini");
    expect(mini.promptPerMillion).toBe(0.15);
    expect(mini.completionPerMillion).toBe(0.6);

    const sonnet = resolveModelPricing("claude-3-5-sonnet-20241022");
    expect(sonnet.promptPerMillion).toBe(3.0);
    expect(sonnet.completionPerMillion).toBe(15.0);
  });

  test("resolves provider-prefixed model names", () => {
    const prefixed = resolveModelPricing("openai/gpt-4o");
    expect(prefixed.promptPerMillion).toBe(2.5);
    expect(prefixed.completionPerMillion).toBe(10.0);

    const anthropicPrefixed = resolveModelPricing(
      "anthropic/claude-3-5-haiku-20241022",
    );
    expect(anthropicPrefixed.promptPerMillion).toBe(0.8);
    expect(anthropicPrefixed.completionPerMillion).toBe(4.0);
  });

  test("zero cost for mock and local ollama models", () => {
    const mock = resolveModelPricing("mock/echo-fast");
    expect(mock.promptPerMillion).toBe(0.0);
    expect(mock.completionPerMillion).toBe(0.0);

    const ollama = resolveModelPricing("ollama/llama3.2");
    expect(ollama.promptPerMillion).toBe(0.0);
    expect(ollama.completionPerMillion).toBe(0.0);
  });

  test("calculates exact USD cost based on token splits", () => {
    // 100,000 prompt tokens on gpt-4o ($2.50/M) = $0.25
    // 50,000 completion tokens on gpt-4o ($10.00/M) = $0.50
    // Total = $0.75
    const cost = calculateCostUsd("gpt-4o", 100_000, 50_000);
    expect(cost).toBe(0.75);
  });

  test("calculates zero cost for mock models", () => {
    const cost = calculateCostUsd("mock/echo-fast", 5000, 2000);
    expect(cost).toBe(0.0);
  });

  test("resolves pricing for NVIDIA Nemotron models", () => {
    const nemotron70b = resolveModelPricing(
      "nvidia/llama-3.1-nemotron-70b-instruct",
    );
    expect(nemotron70b.promptPerMillion).toBe(0.35);
    expect(nemotron70b.completionPerMillion).toBe(0.4);

    const prefixedNemotron = resolveModelPricing(
      "nemotron/nvidia/llama-3.1-nemotron-70b-instruct",
    );
    expect(prefixedNemotron.promptPerMillion).toBe(0.35);
    expect(prefixedNemotron.completionPerMillion).toBe(0.4);

    const nemotronMini = resolveModelPricing(
      "nvidia/nemotron-mini-4b-instruct",
    );
    expect(nemotronMini.promptPerMillion).toBe(0.05);
    expect(nemotronMini.completionPerMillion).toBe(0.1);
  });

  test("falls back to default reasonable pricing for unknown models", () => {
    const fallback = resolveModelPricing("custom-finetuned-model-v1");
    expect(fallback.promptPerMillion).toBe(1.0);
    expect(fallback.completionPerMillion).toBe(3.0);
  });
});
