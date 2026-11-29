import type { NormalizedUsage } from "./provider-contracts.js";

export interface TokenAccountingRecord {
  readonly tenantId: string;
  readonly keyId: string;
  readonly teamId?: string;
  readonly deploymentId: string;
  readonly stream: boolean;
  readonly usage?: NormalizedUsage;
}

export interface CreateTokenAccountingRecordInput {
  readonly tenantId: string;
  readonly keyId: string;
  readonly teamId?: string;
  readonly deploymentId: string;
  readonly stream: boolean;
  readonly usage?: NormalizedUsage;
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

  return Object.freeze({
    tenantId: input.tenantId,
    keyId: input.keyId,
    ...(input.teamId !== undefined ? { teamId: input.teamId } : {}),
    deploymentId: input.deploymentId,
    stream: input.stream,
    ...(usage !== undefined ? { usage } : {}),
  });
}
