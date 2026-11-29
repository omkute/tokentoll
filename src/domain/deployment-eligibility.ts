import type { DeploymentCatalog } from "./deployment-catalog.js";
import type { CircuitState } from "./circuit-registry.js";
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
  readonly request: NormalizedGenerationRequest;
  readonly excludedDeploymentIds?: readonly string[];
}

export interface SelectedDeployment {
  readonly deployment: ModelDeployment;
  readonly adapter: ProviderAdapter;
}

export interface DeploymentRouter {
  select(
    requirements: DeploymentRequirements,
    excludedDeploymentIds?: readonly string[],
  ): SelectedDeployment | undefined;
}

function supportsOperation(
  adapter: ProviderAdapter,
  capability: ModelCapability,
): boolean {
  return capability === "generation"
    ? typeof adapter.generate === "function"
    : typeof adapter.stream === "function";
}

function resolveCircuitState(
  circuits: unknown,
  deploymentId: string,
): CircuitState {
  if (circuits === null || circuits === undefined) return "closed";
  if (typeof circuits === "function") {
    try {
      const result = (circuits as (id: string) => unknown)(deploymentId);
      if (result === "open") return "open";
      if (result === "half-open") return "half-open";
      if (result === "closed") return "closed";
      if (result === true) return "open";
    } catch {
      return "closed";
    }
    return "closed";
  }
  const record = circuits as Record<string, unknown>;
  if (typeof record.get === "function") {
    try {
      const breaker = (record.get as (id: string) => unknown)(deploymentId);
      if (breaker !== null && typeof breaker === "object") {
        const breakerRecord = breaker as Record<string, unknown>;
        if (typeof breakerRecord.state === "string") {
          if (breakerRecord.state === "open") return "open";
          if (breakerRecord.state === "half-open") return "half-open";
          if (breakerRecord.state === "closed") return "closed";
        }
        if (typeof breakerRecord.isOpen === "function") {
          return (breakerRecord.isOpen as () => boolean)() ? "open" : "closed";
        }
      }
    } catch {
      return "closed";
    }
  }
  if (typeof record.state === "function") {
    try {
      const result = (record.state as (id: string) => unknown)(deploymentId);
      if (result === "open") return "open";
      if (result === "half-open") return "half-open";
      if (result === "closed") return "closed";
    } catch {
      return "closed";
    }
  }
  if (typeof record.isOpen === "function") {
    try {
      return (record.isOpen as (id: string) => boolean)(deploymentId)
        ? "open"
        : "closed";
    } catch {
      return "closed";
    }
  }
  return "closed";
}

function hasProbeSlot(circuits: unknown, deploymentId: string): boolean {
  if (circuits === null || circuits === undefined) return true;
  const record = circuits as Record<string, unknown>;
  if (typeof record.get === "function") {
    try {
      const breaker = (record.get as (id: string) => unknown)(deploymentId);
      if (breaker !== null && typeof breaker === "object") {
        const breakerRecord = breaker as Record<string, unknown>;
        if (typeof breakerRecord.hasProbeSlot === "function") {
          return !!(breakerRecord.hasProbeSlot as () => boolean)();
        }
        if (typeof breakerRecord.canExecute === "function") {
          // Non-mutating check is unavailable; assume slot exists.
          return true;
        }
      }
    } catch {
      return true;
    }
  }
  if (typeof record.hasProbeSlot === "function") {
    try {
      return !!(record.hasProbeSlot as (id: string) => boolean)(deploymentId);
    } catch {
      return true;
    }
  }
  return true;
}

export function createDeploymentRouter(
  catalog: DeploymentCatalog,
  circuits?: unknown,
): DeploymentRouter {
  return Object.freeze<DeploymentRouter>({
    select(
      requirements: DeploymentRequirements,
      excludedDeploymentIds?: readonly string[],
    ) {
      const tokens = estimateRequestTokens(requirements.request);
      const excluded = new Set<string>([
        ...(excludedDeploymentIds ?? []),
        ...(requirements.excludedDeploymentIds ?? []),
      ]);
      let best:
        | {
            deployment: ModelDeployment;
            adapter: ProviderAdapter;
            cost: number;
            index: number;
          }
        | undefined;

      catalog.deployments.forEach((deployment, index) => {
        if (excluded.has(deployment.deploymentId)) return;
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

        // Health and availability remain neutral defaults. Circuit state is
        // real in this slice: open circuits are ineligible, and half-open
        // deployments require an available probe slot.
        const circuitState = resolveCircuitState(
          circuits,
          deployment.deploymentId,
        );
        if (circuitState === "open") return;
        if (
          circuitState === "half-open" &&
          !hasProbeSlot(circuits, deployment.deploymentId)
        ) {
          return;
        }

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
