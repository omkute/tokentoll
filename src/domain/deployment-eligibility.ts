import type { DeploymentCatalog } from "./deployment-catalog.js";
import type {
  ModelCapability,
  ModelDeployment,
  TokenPrices,
} from "./model-deployment.js";
import type { NormalizedGenerationRequest } from "./provider-contracts.js";
import type { ProviderAdapter } from "./provider-adapter.js";

const DEFAULT_OUTPUT_TOKEN_ALLOWANCE = 8192;
const MESSAGE_FRAMING_TOKENS = 4;

export interface RequestTokenEstimate {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
}

/**
 * Single source of truth for the conservative request estimate.
 *
 * A token encodes at least one UTF-8 byte for accepted text, so content byte
 * length is an upper bound on content tokens. The per-message allowance covers
 * role and delimiter framing. An omitted output limit reserves the endpoint's
 * 8192-byte maximum content bound as a safe token allowance. No cache hit is
 * known before execution, so cache-read tokens are always zero.
 */
export function estimateRequestTokens(
  request: NormalizedGenerationRequest,
): RequestTokenEstimate {
  let inputTokens = 0;
  for (const message of request.messages) {
    inputTokens +=
      Buffer.byteLength(message.content, "utf8") + MESSAGE_FRAMING_TOKENS;
  }
  const outputTokens =
    request.maxOutputTokens ?? DEFAULT_OUTPUT_TOKEN_ALLOWANCE;
  return Object.freeze({
    inputTokens,
    outputTokens,
    cacheReadTokens: 0,
  });
}

/**
 * Conservative context-window requirement for one request, derived from the
 * shared request estimate so the two formulas cannot drift apart.
 */
export function estimateContextTokens(
  request: NormalizedGenerationRequest,
): number {
  const tokens = estimateRequestTokens(request);
  return tokens.inputTokens + tokens.outputTokens;
}

export function estimateRequestCost(
  prices: TokenPrices,
  tokens: RequestTokenEstimate,
): number {
  return (
    prices.input * tokens.inputTokens +
    prices.output * tokens.outputTokens +
    prices.cacheRead * tokens.cacheReadTokens
  );
}

export interface DeploymentRequirements {
  readonly capabilities: readonly ModelCapability[];
  readonly contextTokens: number;
  readonly request?: NormalizedGenerationRequest;
  readonly messages?: readonly NormalizedMessage[];
  readonly maxOutputTokens?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly tokenEstimate?:
    | RequestTokenEstimate
    | {
        readonly inputTokens: number;
        readonly outputTokens: number;
        readonly cacheReadTokens: number;
      };
}

export interface SelectedDeployment {
  readonly deployment: ModelDeployment;
  readonly adapter: ProviderAdapter;
}

export interface DeploymentRouter {
  select(requirements: DeploymentRequirements): SelectedDeployment | undefined;
}

function supportsOperation(
  adapter: ProviderAdapter,
  capability: ModelCapability,
): boolean {
  return capability === "generation"
    ? typeof adapter.generate === "function"
    : typeof adapter.stream === "function";
}

function resolveRequirementTokens(
  requirements: DeploymentRequirements,
): RequestTokenEstimate {
  if (requirements.request !== undefined) {
    return estimateRequestTokens(requirements.request);
  }
  if (requirements.messages !== undefined) {
    const request: NormalizedGenerationRequest = Object.freeze({
      messages: requirements.messages,
      ...(requirements.maxOutputTokens !== undefined
        ? { maxOutputTokens: requirements.maxOutputTokens }
        : {}),
    });
    return estimateRequestTokens(request);
  }
  if (
    requirements.inputTokens !== undefined ||
    requirements.outputTokens !== undefined ||
    requirements.cacheReadTokens !== undefined
  ) {
    return Object.freeze({
      inputTokens: requirements.inputTokens ?? 0,
      outputTokens: requirements.outputTokens ?? DEFAULT_OUTPUT_TOKEN_ALLOWANCE,
      cacheReadTokens: requirements.cacheReadTokens ?? 0,
    });
  }
  if (requirements.tokenEstimate !== undefined) {
    return Object.freeze({
      inputTokens: requirements.tokenEstimate.inputTokens,
      outputTokens: requirements.tokenEstimate.outputTokens,
      cacheReadTokens: requirements.tokenEstimate.cacheReadTokens,
    });
  }
  return Object.freeze({
    inputTokens: 0,
    outputTokens: DEFAULT_OUTPUT_TOKEN_ALLOWANCE,
    cacheReadTokens: 0,
  });
}

export function createDeploymentRouter(
  catalog: DeploymentCatalog,
): DeploymentRouter {
  return Object.freeze<DeploymentRouter>({
    select(requirements: DeploymentRequirements) {
      const tokens = resolveRequirementTokens(requirements);
      let best:
        | {
            deployment: ModelDeployment;
            adapter: ProviderAdapter;
            cost: number;
            index: number;
          }
        | undefined;

      catalog.deployments.forEach((deployment, index) => {
        if (!deployment.enabled) return;
        if (deployment.contextWindowTokens < requirements.contextTokens) return;
        if (
          !requirements.capabilities.every((capability) =>
            deployment.capabilities.includes(capability),
          )
        ) {
          return;
        }

        const adapter = catalog.adapters.get(deployment.adapterId);
        if (adapter === undefined) return;
        if (
          !requirements.capabilities.every((capability) =>
            supportsOperation(adapter, capability),
          )
        ) {
          return;
        }

        // Health, availability, and circuit state are unimplemented in this
        // slice and default to available, healthy, and closed. No eligible
        // deployment is excluded by those signals and no resilience behavior
        // is invoked.
        const cost = estimateRequestCost(deployment.prices, tokens);

        if (best === undefined || cost < best.cost) {
          best = { deployment, adapter, cost, index };
        }
      });

      if (best === undefined) return undefined;
      return Object.freeze({
        deployment: best.deployment,
        adapter: best.adapter,
      });
    },
  });
}
