import { isSupportedCurrency, type TokenPrices } from "./model-deployment.js";
import type { RequestTokenEstimate } from "./deployment-eligibility.js";
import type { NormalizedUsage } from "./provider-contracts.js";

export interface TokenCost {
  readonly currency: string;
  readonly unit: "micros";
  readonly totalMicros: number;
}

const MICROS_PER_MILLION_TOKENS = 1_000_000n;
const CEILING_OFFSET = MICROS_PER_MILLION_TOKENS - 1n;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isValidPrices(prices: unknown): prices is TokenPrices {
  if (!isRecord(prices)) return false;
  if (!isSupportedCurrency(prices.currency)) return false;
  if (prices.unit !== "micros_per_million_tokens") return false;
  return (
    isSafeNonNegativeInteger(prices.input) &&
    isSafeNonNegativeInteger(prices.output) &&
    isSafeNonNegativeInteger(prices.cacheRead)
  );
}

function isValidUsage(usage: unknown): usage is NormalizedUsage {
  if (!isRecord(usage)) return false;
  if (
    !isSafeNonNegativeInteger(usage.inputTokens) ||
    !isSafeNonNegativeInteger(usage.outputTokens) ||
    !isSafeNonNegativeInteger(usage.cacheReadTokens)
  ) {
    return false;
  }
  return usage.cacheReadTokens <= usage.inputTokens;
}

/**
 * Prices validated usage with the selected deployment's validated rates.
 *
 * Non-cached input is charged at the input rate, cache-read input at the
 * cache-read rate, and output at the output rate. The exact total is rounded up
 * once to whole micros. Any inconsistent descriptor, malformed usage, or
 * unrepresentable total produces no cost rather than a zero or an estimate.
 */
export function calculateTokenCost(
  prices: TokenPrices,
  usage: NormalizedUsage,
): TokenCost | undefined {
  if (!isValidPrices(prices) || !isValidUsage(usage)) return undefined;

  const uncachedInputTokens = usage.inputTokens - usage.cacheReadTokens;
  const numerator =
    BigInt(uncachedInputTokens) * BigInt(prices.input) +
    BigInt(usage.cacheReadTokens) * BigInt(prices.cacheRead) +
    BigInt(usage.outputTokens) * BigInt(prices.output);
  const totalMicros = (numerator + CEILING_OFFSET) / MICROS_PER_MILLION_TOKENS;
  if (totalMicros > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;

  return Object.freeze({
    currency: prices.currency,
    unit: "micros" as const,
    totalMicros: Number(totalMicros),
  });
}

/**
 * Conservative projected cost for a pre-invocation budget reservation.
 *
 * All estimated input tokens are priced at the greater of the input and
 * cache-read rates, so any cache mix within the estimate stays bounded, and
 * estimated output tokens are priced at the output rate. The exact BigInt
 * total rounds up once to whole micros. An inconsistent descriptor, a
 * malformed estimate, or a total above `Number.MAX_SAFE_INTEGER` produces no
 * projection, so the caller fails closed instead of under-reserving. The
 * projection never replaces, alters, or delays post-completion pricing and is
 * pure: no I/O, timers, workers, queues, telemetry, or retained state.
 */
export function calculateProjectedCost(
  prices: TokenPrices,
  estimate: RequestTokenEstimate,
): number | undefined {
  if (!isValidPrices(prices)) return undefined;
  if (
    !isSafeNonNegativeInteger(estimate.inputTokens) ||
    !isSafeNonNegativeInteger(estimate.outputTokens)
  ) {
    return undefined;
  }

  const inputRate = BigInt(Math.max(prices.input, prices.cacheRead));
  const numerator =
    BigInt(estimate.inputTokens) * inputRate +
    BigInt(estimate.outputTokens) * BigInt(prices.output);
  const totalMicros = (numerator + CEILING_OFFSET) / MICROS_PER_MILLION_TOKENS;
  if (totalMicros > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;

  return Number(totalMicros);
}
