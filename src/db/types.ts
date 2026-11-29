export type ProviderKind =
  | "openai"
  | "gemini"
  | "ollama"
  | "anthropic"
  | "azure"
  | "bedrock"
  | "nemotron"
  | "mock";
export type BudgetWindow = "daily" | "monthly" | "unlimited";
export type UserStatus = "active" | "disabled";
export type InviteDeliveryStatus =
  "sent_smtp" | "dev_outbox" | "accepted" | "revoked";
export type BudgetRequestStatus = "pending" | "approved" | "denied";

export interface RoleRecord {
  readonly id: string;
  readonly name: string;
  readonly defaultTokenLimit: number | null;
  readonly budgetWindow: BudgetWindow;
  readonly allowedModels: readonly string[];
  readonly rateLimitRpm: number;
  readonly createdAt: string;
}

export interface UserRecord {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly roleId: string;
  readonly isAdmin: boolean;
  readonly status: UserStatus;
  readonly tokenLimitOverride: number | null;
  readonly tokensUsed: number;
  readonly tokensReserved: number;
  readonly windowStartedAt: string;
  readonly createdAt: string;
}

export interface UserWithRole extends UserRecord {
  readonly roleName: string;
  readonly budgetWindow: BudgetWindow;
  readonly effectiveTokenLimit: number | null;
  readonly allowedModels: readonly string[];
  readonly rateLimitRpm: number;
}

export interface SessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface InviteRecord {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly roleId: string;
  readonly roleName: string;
  readonly tokenHash: string;
  readonly inviteUrlPreview: string;
  readonly deliveryStatus: InviteDeliveryStatus;
  readonly invitedBy: string;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly createdAt: string;
}

export interface ProviderConfigRecord {
  readonly id: string;
  readonly provider: ProviderKind;
  readonly displayName: string;
  readonly encryptedApiKey: string | null;
  readonly keyLast4: string | null;
  readonly baseUrl: string | null;
  readonly enabled: boolean;
  readonly priority: number;
  readonly models: readonly string[];
  readonly lastTestStatus: string | null;
  readonly lastTestedAt: string | null;
  readonly updatedAt: string;
}

export interface VirtualKeyRecord {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly keyHash: string;
  readonly enabled: boolean;
  readonly allowedModels: readonly string[] | null;
  readonly rateLimitRpm: number | null;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
}

export interface VirtualKeyContext {
  readonly virtualKey: VirtualKeyRecord;
  readonly user: UserWithRole;
}

export interface BudgetRequestRecord {
  readonly id: string;
  readonly userId: string;
  readonly userEmail: string;
  readonly userName: string;
  readonly roleName: string;
  readonly requestedTokens: number;
  readonly reason: string;
  readonly status: BudgetRequestStatus;
  readonly reviewedBy: string | null;
  readonly reviewedAt: string | null;
  readonly createdAt: string;
}

export interface RequestLogRecord {
  readonly id: string;
  readonly requestId: string;
  readonly traceId: string;
  readonly userId: string;
  readonly userEmail: string;
  readonly roleName: string;
  readonly virtualKeyId: string | null;
  readonly provider: string;
  readonly model: string;
  readonly statusCode: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly latencyMs: number;
  readonly gatewayOverheadMs: number;
  readonly ttftMs: number | null;
  readonly cacheHit: boolean;
  readonly failoverFrom: string | null;
  readonly retryCount: number;
  readonly stream: boolean;
  readonly costUsd: number;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

export interface SmtpSettings {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user: string;
  readonly encryptedPass: string | null;
  readonly from: string;
}

export interface GuardrailsSettings {
  readonly piiRedactionEnabled: boolean;
  readonly promptInjectionFilterEnabled: boolean;
  readonly blockedKeywords: readonly string[];
}

export interface AnalyticsSummary {
  readonly totalRequests: number;
  readonly totalTokens: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalCostUsd: number;
  readonly errorCount: number;
  readonly cacheHitCount: number;
  readonly avgLatencyMs: number;
  readonly avgGatewayOverheadMs: number;
  readonly activeUsers: number;
  readonly byProvider: ReadonlyArray<{
    readonly provider: string;
    readonly requests: number;
    readonly totalTokens: number;
    readonly totalCostUsd: number;
    readonly errorCount: number;
  }>;
  readonly byDay: ReadonlyArray<{
    readonly day: string;
    readonly requests: number;
    readonly totalTokens: number;
    readonly totalCostUsd: number;
  }>;
  readonly topUsers: ReadonlyArray<{
    readonly userId: string;
    readonly email: string;
    readonly name: string;
    readonly roleName: string;
    readonly tokensUsed: number;
    readonly totalCostUsd: number;
    readonly effectiveTokenLimit: number | null;
  }>;
}

export interface LogQueryFilter {
  readonly userId?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly statusGroup?: "2xx" | "4xx" | "5xx";
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}
