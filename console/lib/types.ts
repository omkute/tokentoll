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

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  roleId: string;
  roleName: string;
  isAdmin: boolean;
  status: "active" | "disabled";
  tokenLimitOverride: number | null;
  effectiveTokenLimit: number | null;
  tokensUsed: number;
  tokensReserved: number;
  budgetWindow: BudgetWindow;
  allowedModels: string[];
  rateLimitRpm: number;
  windowStartedAt: string;
  createdAt: string;
}

export interface RoleRecord {
  id: string;
  name: string;
  defaultTokenLimit: number | null;
  budgetWindow: BudgetWindow;
  allowedModels: string[];
  rateLimitRpm: number;
  createdAt: string;
}

export interface ProviderConfig {
  id: string;
  provider: ProviderKind;
  displayName: string;
  hasApiKey: boolean;
  keyLast4: string | null;
  baseUrl: string | null;
  enabled: boolean;
  priority: number;
  models: string[];
  lastTestStatus: string | null;
  lastTestedAt: string | null;
  updatedAt: string;
}

export interface VirtualKey {
  id: string;
  userId: string;
  name: string;
  keyPrefix: string;
  enabled: boolean;
  allowedModels: string[] | null;
  rateLimitRpm: number | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface InviteRecord {
  id: string;
  email: string;
  name: string;
  roleId: string;
  roleName: string;
  inviteUrlPreview: string;
  deliveryStatus: "sent_smtp" | "dev_outbox" | "accepted" | "revoked";
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
}

export interface BudgetRequest {
  id: string;
  userId: string;
  userEmail: string;
  userName: string;
  roleName: string;
  requestedTokens: number;
  reason: string;
  status: "pending" | "approved" | "denied";
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface RequestLog {
  id: string;
  requestId: string;
  traceId: string;
  userId: string;
  userEmail: string;
  roleName: string;
  virtualKeyId: string | null;
  provider: string;
  model: string;
  statusCode: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  gatewayOverheadMs: number;
  ttftMs: number | null;
  cacheHit: boolean;
  failoverFrom: string | null;
  retryCount: number;
  stream: boolean;
  costUsd?: number;
  errorMessage: string | null;
  createdAt: string;
}

export interface GuardrailsSettings {
  piiRedactionEnabled: boolean;
  promptInjectionFilterEnabled: boolean;
  blockedKeywords: string[];
}

export interface AnalyticsSummary {
  totalRequests: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  totalCostUsd?: number;
  errorCount: number;
  cacheHitCount: number;
  avgLatencyMs: number;
  avgGatewayOverheadMs: number;
  activeUsers: number;
  byProvider: Array<{
    provider: string;
    requests: number;
    totalTokens: number;
    totalCostUsd?: number;
    errorCount: number;
  }>;
  byDay: Array<{
    day: string;
    requests: number;
    totalTokens: number;
    totalCostUsd?: number;
  }>;
  topUsers: Array<{
    userId: string;
    email: string;
    name: string;
    roleName: string;
    tokensUsed: number;
    totalCostUsd?: number;
    effectiveTokenLimit: number | null;
  }>;
}

export interface BenchmarkReport {
  model: string;
  totalRequests: number;
  concurrency: number;
  durationMs: number;
  rps: number;
  okCount: number;
  errorCount: number;
  errorRatePct: number;
  latencyMs: {
    min: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  resources: {
    rssMb: number;
    heapUsedMb: number;
  };
}
