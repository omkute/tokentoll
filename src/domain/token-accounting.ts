import type { TokenCost } from "./deployment-pricing.js";
import type { NormalizedUsage } from "./provider-contracts.js";

export interface TokenAccountingRecord {
  readonly tenantId: string;
  readonly keyId: string;
  readonly teamId?: string;
  readonly deploymentId: string;
  readonly stream: boolean;
  readonly usage?: NormalizedUsage;
  readonly cost?: TokenCost;
}

export interface CreateTokenAccountingRecordInput {
  readonly tenantId: string;
  readonly keyId: string;
  readonly teamId?: string;
  readonly deploymentId: string;
  readonly stream: boolean;
  readonly usage?: NormalizedUsage;
  readonly cost?: TokenCost;
}

export function createTokenAccountingRecord(
  input: CreateTokenAccountingRecordInput,
): TokenAccountingRecord {
  const usage =
    input.usage === undefined
      ? undefined
      : Object.freeze({
          inputTokens: input.usage.inputTokens,
          outputTokens: input.usage.outputTokens,
          cacheReadTokens: input.usage.cacheReadTokens,
        });

  const cost =
    input.cost === undefined
      ? undefined
      : Object.freeze({
          currency: input.cost.currency,
          unit: input.cost.unit,
          totalMicros: input.cost.totalMicros,
        });

  return Object.freeze({
    tenantId: input.tenantId,
    keyId: input.keyId,
    ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
    deploymentId: input.deploymentId,
    stream: input.stream,
    ...(usage !== undefined ? { usage } : {}),
    ...(cost !== undefined ? { cost } : {}),
  });
}
