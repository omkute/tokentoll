import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SCHEMA_SQL } from "./schema.js";
import type {
  AnalyticsSummary,
  BudgetRequestRecord,
  BudgetRequestStatus,
  BudgetWindow,
  GuardrailsSettings,
  InviteDeliveryStatus,
  InviteRecord,
  LogQueryFilter,
  ProviderConfigRecord,
  ProviderKind,
  RequestLogRecord,
  RoleRecord,
  SessionRecord,
  SmtpSettings,
  UserStatus,
  UserWithRole,
  VirtualKeyContext,
  VirtualKeyRecord,
} from "./types.js";

export class BudgetExceededError extends Error {
  readonly remainingTokens: number;
  readonly limitTokens: number;

  constructor(remainingTokens: number, limitTokens: number) {
    super(
      `Token budget exceeded (remaining: ${remainingTokens}, limit: ${limitTokens})`,
    );
    this.name = "BudgetExceededError";
    this.remainingTokens = remainingTokens;
    this.limitTokens = limitTokens;
  }
}

interface RoleRow {
  id: string;
  name: string;
  default_token_limit: number | null;
  budget_window: BudgetWindow;
  allowed_models_json: string;
  rate_limit_rpm: number;
  created_at: string;
}

interface UserJoinedRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role_id: string;
  is_admin: number;
  status: UserStatus;
  token_limit_override: number | null;
  tokens_used: number;
  tokens_reserved: number;
  window_started_at: string;
  created_at: string;
  role_name: string;
  default_token_limit: number | null;
  budget_window: BudgetWindow;
  allowed_models_json: string;
  rate_limit_rpm: number;
}

interface ProviderRow {
  id: string;
  provider: ProviderKind;
  display_name: string;
  encrypted_api_key: string | null;
  key_last4: string | null;
  base_url: string | null;
  enabled: number;
  priority: number;
  models_json: string;
  last_test_status: string | null;
  last_tested_at: string | null;
  updated_at: string;
}

interface VirtualKeyRow {
  id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  enabled: number;
  allowed_models_json: string | null;
  rate_limit_rpm: number | null;
  last_used_at: string | null;
  created_at: string;
}

interface InviteRow {
  id: string;
  email: string;
  name: string;
  role_id: string;
  role_name: string;
  token_hash: string;
  invite_url_preview: string;
  delivery_status: InviteDeliveryStatus;
  invited_by: string;
  expires_at: string;
  accepted_at: string | null;
  created_at: string;
}

interface BudgetRequestRow {
  id: string;
  user_id: string;
  user_email: string;
  user_name: string;
  role_name: string;
  requested_tokens: number;
  reason: string;
  status: BudgetRequestStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
}

interface RequestLogRow {
  id: string;
  request_id: string;
  trace_id: string;
  user_id: string;
  user_email: string;
  role_name: string;
  virtual_key_id: string | null;
  provider: string;
  model: string;
  status_code: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  latency_ms: number;
  gateway_overhead_ms: number;
  ttft_ms: number | null;
  cache_hit: number;
  failover_from: string | null;
  retry_count: number;
  stream: number;
  error_message: string | null;
  created_at: string;
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

function mapRole(row: RoleRow): RoleRecord {
  return {
    id: row.id,
    name: row.name,
    defaultTokenLimit: row.default_token_limit,
    budgetWindow: row.budget_window,
    allowedModels: parseJsonArray(row.allowed_models_json),
    rateLimitRpm: row.rate_limit_rpm,
    createdAt: row.created_at,
  };
}

function mapUserWithRole(row: UserJoinedRow): UserWithRole {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    roleId: row.role_id,
    isAdmin: row.is_admin === 1,
    status: row.status,
    tokenLimitOverride: row.token_limit_override,
    tokensUsed: row.tokens_used,
    tokensReserved: row.tokens_reserved,
    windowStartedAt: row.window_started_at,
    createdAt: row.created_at,
    roleName: row.role_name,
    budgetWindow: row.budget_window,
    effectiveTokenLimit:
      row.token_limit_override !== null
        ? row.token_limit_override
        : row.default_token_limit,
    allowedModels: parseJsonArray(row.allowed_models_json),
    rateLimitRpm: row.rate_limit_rpm,
  };
}

function mapProvider(row: ProviderRow): ProviderConfigRecord {
  return {
    id: row.id,
    provider: row.provider,
    displayName: row.display_name,
    encryptedApiKey: row.encrypted_api_key,
    keyLast4: row.key_last4,
    baseUrl: row.base_url,
    enabled: row.enabled === 1,
    priority: row.priority,
    models: parseJsonArray(row.models_json),
    lastTestStatus: row.last_test_status,
    lastTestedAt: row.last_tested_at,
    updatedAt: row.updated_at,
  };
}

function mapVirtualKey(row: VirtualKeyRow): VirtualKeyRecord {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    keyHash: row.key_hash,
    enabled: row.enabled === 1,
    allowedModels:
      row.allowed_models_json !== null
        ? parseJsonArray(row.allowed_models_json)
        : null,
    rateLimitRpm: row.rate_limit_rpm,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  };
}

function mapInvite(row: InviteRow): InviteRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    roleId: row.role_id,
    roleName: row.role_name,
    tokenHash: row.token_hash,
    inviteUrlPreview: row.invite_url_preview,
    deliveryStatus: row.delivery_status,
    invitedBy: row.invited_by,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    createdAt: row.created_at,
  };
}

function mapBudgetRequest(row: BudgetRequestRow): BudgetRequestRecord {
  return {
    id: row.id,
    userId: row.user_id,
    userEmail: row.user_email,
    userName: row.user_name,
    roleName: row.role_name,
    requestedTokens: row.requested_tokens,
    reason: row.reason,
    status: row.status,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
  };
}

function mapRequestLog(row: RequestLogRow): RequestLogRecord {
  return {
    id: row.id,
    requestId: row.request_id,
    traceId: row.trace_id,
    userId: row.user_id,
    userEmail: row.user_email,
    roleName: row.role_name,
    virtualKeyId: row.virtual_key_id,
    provider: row.provider,
    model: row.model,
    statusCode: row.status_code,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    costUsd: row.cost_usd ?? 0,
    latencyMs: row.latency_ms,
    gatewayOverheadMs: row.gateway_overhead_ms,
    ttftMs: row.ttft_ms,
    cacheHit: row.cache_hit === 1,
    failoverFrom: row.failover_from,
    retryCount: row.retry_count,
    stream: row.stream === 1,
    errorMessage: row.error_message,
    createdAt: row.created_at,
  };
}

export function shouldResetWindow(
  window: BudgetWindow,
  windowStartedAtIso: string,
  now: Date,
): boolean {
  if (window === "unlimited") {
    return false;
  }
  const started = new Date(windowStartedAtIso);
  if (Number.isNaN(started.getTime())) {
    return true;
  }
  if (window === "daily") {
    return (
      started.getUTCFullYear() !== now.getUTCFullYear() ||
      started.getUTCMonth() !== now.getUTCMonth() ||
      started.getUTCDate() !== now.getUTCDate()
    );
  }
  return (
    started.getUTCFullYear() !== now.getUTCFullYear() ||
    started.getUTCMonth() !== now.getUTCMonth()
  );
}

export type MaybePromise<T> = Promise<T> | T;

/** Repository interface enabling polymorphic SQLite / PostgreSQL storage. */
export interface GatewayStore {
  close(): MaybePromise<void>;
  countUsers(): MaybePromise<number>;
  listRoles(): MaybePromise<RoleRecord[]>;
  getRoleById(id: string): MaybePromise<RoleRecord | null>;
  getRoleByName(name: string): MaybePromise<RoleRecord | null>;
  createRole(input: {
    readonly name: string;
    readonly defaultTokenLimit: number | null;
    readonly budgetWindow: BudgetWindow;
    readonly allowedModels: readonly string[];
    readonly rateLimitRpm: number;
  }): MaybePromise<RoleRecord>;
  updateRole(
    id: string,
    patch: Partial<{
      readonly defaultTokenLimit: number | null;
      readonly budgetWindow: BudgetWindow;
      readonly allowedModels: readonly string[];
      readonly rateLimitRpm: number;
    }>,
  ): MaybePromise<RoleRecord | null>;
  createUser(input: {
    readonly email: string;
    readonly name: string;
    readonly passwordHash: string;
    readonly roleId: string;
    readonly isAdmin: boolean;
    readonly tokenLimitOverride?: number | null;
  }): MaybePromise<UserWithRole>;
  getUserByEmail(email: string): MaybePromise<UserWithRole | null>;
  getUserById(id: string): MaybePromise<UserWithRole | null>;
  listUsers(): MaybePromise<UserWithRole[]>;
  updateUser(
    id: string,
    patch: Partial<{
      readonly roleId: string;
      readonly status: UserStatus;
      readonly tokenLimitOverride: number | null;
      readonly resetUsage: boolean;
      readonly passwordHash: string;
    }>,
  ): MaybePromise<UserWithRole | null>;
  createSession(
    hashedSessionId: string,
    userId: string,
    expiresAt: string,
  ): MaybePromise<SessionRecord>;
  getUserBySessionId(
    hashedSessionId: string,
  ): MaybePromise<UserWithRole | null>;
  deleteSession(hashedSessionId: string): MaybePromise<void>;
  createInvite(input: {
    readonly email: string;
    readonly name: string;
    readonly roleId: string;
    readonly tokenHash: string;
    readonly inviteUrlPreview: string;
    readonly deliveryStatus: InviteDeliveryStatus;
    readonly invitedBy: string;
    readonly expiresAt: string;
  }): MaybePromise<InviteRecord>;
  listInvites(): MaybePromise<InviteRecord[]>;
  getInviteByTokenHash(tokenHash: string): MaybePromise<InviteRecord | null>;
  markInviteAccepted(id: string): MaybePromise<void>;
  revokeInvite(id: string): MaybePromise<void>;
  listProviders(): MaybePromise<ProviderConfigRecord[]>;
  getProviderByKind(
    provider: ProviderKind,
  ): MaybePromise<ProviderConfigRecord | null>;
  upsertProvider(input: {
    readonly provider: ProviderKind;
    readonly displayName: string;
    readonly encryptedApiKey?: string | null;
    readonly keyLast4?: string | null;
    readonly baseUrl?: string | null;
    readonly enabled: boolean;
    readonly priority: number;
    readonly models: readonly string[];
  }): MaybePromise<ProviderConfigRecord>;
  updateProviderTestStatus(
    provider: ProviderKind,
    status: string,
    testedAt: string,
  ): MaybePromise<void>;
  createVirtualKey(input: {
    readonly userId: string;
    readonly name: string;
    readonly keyPrefix: string;
    readonly keyHash: string;
    readonly allowedModels?: readonly string[] | null;
    readonly rateLimitRpm?: number | null;
  }): MaybePromise<VirtualKeyRecord>;
  listVirtualKeys(userId?: string): MaybePromise<VirtualKeyRecord[]>;
  getVirtualKeyById(id: string): MaybePromise<VirtualKeyRecord | null>;
  lookupVirtualKeyContext(
    keyHash: string,
  ): MaybePromise<VirtualKeyContext | null>;
  updateVirtualKey(
    id: string,
    patch: Partial<{
      readonly enabled: boolean;
      readonly name: string;
      readonly allowedModels: readonly string[] | null;
      readonly rateLimitRpm: number | null;
    }>,
  ): MaybePromise<VirtualKeyRecord | null>;
  deleteVirtualKey(id: string): MaybePromise<boolean>;
  touchVirtualKeyLastUsed(id: string): MaybePromise<void>;
  reserveTokens(
    userId: string,
    estimatedTokens: number,
    now?: Date,
  ): MaybePromise<{ readonly remaining: number | null }>;
  reconcileTokens(
    userId: string,
    reservedTokens: number,
    actualTotalTokens: number,
  ): MaybePromise<void>;
  createBudgetRequest(input: {
    readonly userId: string;
    readonly requestedTokens: number;
    readonly reason: string;
  }): MaybePromise<BudgetRequestRecord>;
  listBudgetRequests(userId?: string): MaybePromise<BudgetRequestRecord[]>;
  resolveBudgetRequest(input: {
    readonly id: string;
    readonly status: "approved" | "denied";
    readonly reviewedBy: string;
    readonly grantTokens?: number;
  }): MaybePromise<BudgetRequestRecord | null>;
  insertRequestLogsBatch(logs: readonly RequestLogRecord[]): MaybePromise<void>;
  queryLogs(filter: LogQueryFilter): MaybePromise<{
    readonly items: RequestLogRecord[];
    readonly total: number;
  }>;
  getAnalyticsSummary(): MaybePromise<AnalyticsSummary>;
  getSmtpSettings(): MaybePromise<SmtpSettings | null>;
  saveSmtpSettings(settings: SmtpSettings): MaybePromise<void>;
  getGuardrailsSettings(): MaybePromise<GuardrailsSettings | null>;
  saveGuardrailsSettings(settings: GuardrailsSettings): MaybePromise<void>;
}

const USER_JOIN_SQL = `
  SELECT u.*, r.name AS role_name, r.default_token_limit, r.budget_window,
         r.allowed_models_json, r.rate_limit_rpm
  FROM users u
  JOIN roles r ON r.id = u.role_id
`;

export class SqliteGatewayStore implements GatewayStore {
  private readonly db: Database;

  constructor(databasePath: string) {
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(databasePath), { recursive: true });
    }
    this.db = new Database(databasePath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA_SQL);
    this.seedDefaults();
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();
    const roleCount = this.db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM roles")
      .get();
    if ((roleCount?.count ?? 0) === 0) {
      const insertRole = this.db.prepare(
        `INSERT INTO roles (id, name, default_token_limit, budget_window, allowed_models_json, rate_limit_rpm, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      insertRole.run(
        "role-admin",
        "admin",
        null,
        "unlimited",
        JSON.stringify(["*"]),
        1000,
        now,
      );
      insertRole.run(
        "role-engineer",
        "engineer",
        500_000,
        "monthly",
        JSON.stringify(["*"]),
        120,
        now,
      );
      insertRole.run(
        "role-analyst",
        "analyst",
        200_000,
        "monthly",
        JSON.stringify([
          "gemini/*",
          "gemini-2.5-flash",
          "ollama/*",
          "mock/*",
          "gpt-4o-mini",
        ]),
        60,
        now,
      );
    }

    const providerCount = this.db
      .query<{ count: number }, []>(
        "SELECT COUNT(*) AS count FROM provider_configs",
      )
      .get();
    if ((providerCount?.count ?? 0) === 0) {
      const insertProvider = this.db.prepare(
        `INSERT INTO provider_configs (id, provider, display_name, encrypted_api_key, key_last4, base_url, enabled, priority, models_json, updated_at)
         VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
      );
      insertProvider.run(
        "prov-openai",
        "openai",
        "OpenAI",
        "https://api.openai.com/v1",
        0,
        1,
        JSON.stringify(["gpt-4o", "gpt-4o-mini", "gpt-4.1-mini"]),
        now,
      );
      insertProvider.run(
        "prov-gemini",
        "gemini",
        "Google Gemini",
        "https://generativelanguage.googleapis.com/v1beta",
        0,
        2,
        JSON.stringify(["gemini-2.5-flash", "gemini-2.5-pro"]),
        now,
      );
      insertProvider.run(
        "prov-ollama",
        "ollama",
        "Local Ollama",
        "http://localhost:11434",
        0,
        3,
        JSON.stringify(["llama3.2", "qwen2.5:7b"]),
        now,
      );
      insertProvider.run(
        "prov-anthropic",
        "anthropic",
        "Anthropic",
        "https://api.anthropic.com/v1",
        0,
        4,
        JSON.stringify([
          "claude-3-7-sonnet-20250219",
          "claude-3-5-sonnet-20241022",
          "claude-3-5-haiku-20241022",
        ]),
        now,
      );
      insertProvider.run(
        "prov-azure",
        "azure",
        "Azure OpenAI",
        "https://your-resource.openai.azure.com",
        0,
        5,
        JSON.stringify(["gpt-4o", "gpt-4o-mini"]),
        now,
      );
      insertProvider.run(
        "prov-bedrock",
        "bedrock",
        "AWS Bedrock",
        "https://bedrock-runtime.us-east-1.amazonaws.com",
        0,
        6,
        JSON.stringify([
          "anthropic.claude-3-5-sonnet-20241022-v2:0",
          "amazon.nova-lite-v1:0",
        ]),
        now,
      );
      insertProvider.run(
        "prov-nemotron",
        "nemotron",
        "NVIDIA Nemotron",
        "https://integrate.api.nvidia.com/v1",
        0,
        7,
        JSON.stringify([
          "nvidia/llama-3.1-nemotron-70b-instruct",
          "nvidia/nemotron-4-340b-instruct",
          "nvidia/nemotron-mini-4b-instruct",
        ]),
        now,
      );
      insertProvider.run(
        "prov-mock",
        "mock",
        "Mock Provider (Benchmarking)",
        null,
        1,
        99,
        JSON.stringify(["mock/echo-fast"]),
        now,
      );
    }

    const hasNemotron = this.db
      .query<{ count: number }, [string]>(
        "SELECT COUNT(*) AS count FROM provider_configs WHERE provider = ?",
      )
      .get("nemotron");
    if ((hasNemotron?.count ?? 0) === 0) {
      const insertProvider = this.db.prepare(
        `INSERT INTO provider_configs (id, provider, display_name, encrypted_api_key, key_last4, base_url, enabled, priority, models_json, updated_at)
         VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
      );
      insertProvider.run(
        "prov-nemotron",
        "nemotron",
        "NVIDIA Nemotron",
        "https://integrate.api.nvidia.com/v1",
        0,
        7,
        JSON.stringify([
          "nvidia/llama-3.1-nemotron-70b-instruct",
          "nvidia/nemotron-4-340b-instruct",
          "nvidia/nemotron-mini-4b-instruct",
        ]),
        now,
      );
    }
  }

  close(): void {
    this.db.close();
  }

  countUsers(): number {
    const row = this.db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM users")
      .get();
    return row?.count ?? 0;
  }

  listRoles(): RoleRecord[] {
    const rows = this.db
      .query<RoleRow, []>("SELECT * FROM roles ORDER BY created_at ASC")
      .all();
    return rows.map(mapRole);
  }

  getRoleById(id: string): RoleRecord | null {
    const row = this.db
      .query<RoleRow, [string]>("SELECT * FROM roles WHERE id = ?")
      .get(id);
    return row ? mapRole(row) : null;
  }

  getRoleByName(name: string): RoleRecord | null {
    const row = this.db
      .query<RoleRow, [string]>("SELECT * FROM roles WHERE name = ?")
      .get(name);
    return row ? mapRole(row) : null;
  }

  createRole(input: {
    readonly name: string;
    readonly defaultTokenLimit: number | null;
    readonly budgetWindow: BudgetWindow;
    readonly allowedModels: readonly string[];
    readonly rateLimitRpm: number;
  }): RoleRecord {
    const id = `role-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO roles (id, name, default_token_limit, budget_window, allowed_models_json, rate_limit_rpm, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim().toLowerCase(),
        input.defaultTokenLimit,
        input.budgetWindow,
        JSON.stringify(input.allowedModels),
        input.rateLimitRpm,
        now,
      );
    return this.getRoleById(id)!;
  }

  updateRole(
    id: string,
    patch: Partial<{
      readonly defaultTokenLimit: number | null;
      readonly budgetWindow: BudgetWindow;
      readonly allowedModels: readonly string[];
      readonly rateLimitRpm: number;
    }>,
  ): RoleRecord | null {
    const existing = this.getRoleById(id);
    if (!existing) {
      return null;
    }
    this.db
      .prepare(
        `UPDATE roles SET default_token_limit = ?, budget_window = ?, allowed_models_json = ?, rate_limit_rpm = ? WHERE id = ?`,
      )
      .run(
        patch.defaultTokenLimit !== undefined
          ? patch.defaultTokenLimit
          : existing.defaultTokenLimit,
        patch.budgetWindow ?? existing.budgetWindow,
        JSON.stringify(patch.allowedModels ?? existing.allowedModels),
        patch.rateLimitRpm ?? existing.rateLimitRpm,
        id,
      );
    return this.getRoleById(id);
  }

  createUser(input: {
    readonly email: string;
    readonly name: string;
    readonly passwordHash: string;
    readonly roleId: string;
    readonly isAdmin: boolean;
    readonly tokenLimitOverride?: number | null;
  }): UserWithRole {
    const id = `usr-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, role_id, is_admin, status, token_limit_override, tokens_used, tokens_reserved, window_started_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 0, 0, ?, ?)`,
      )
      .run(
        id,
        input.email.trim().toLowerCase(),
        input.name.trim(),
        input.passwordHash,
        input.roleId,
        input.isAdmin ? 1 : 0,
        input.tokenLimitOverride ?? null,
        now,
        now,
      );
    return this.getUserById(id)!;
  }

  getUserByEmail(email: string): UserWithRole | null {
    const row = this.db
      .query<UserJoinedRow, [string]>(
        `${USER_JOIN_SQL} WHERE LOWER(u.email) = LOWER(?)`,
      )
      .get(email.trim());
    return row ? mapUserWithRole(row) : null;
  }

  getUserById(id: string): UserWithRole | null {
    const row = this.db
      .query<UserJoinedRow, [string]>(`${USER_JOIN_SQL} WHERE u.id = ?`)
      .get(id);
    return row ? mapUserWithRole(row) : null;
  }

  listUsers(): UserWithRole[] {
    const rows = this.db
      .query<UserJoinedRow, []>(
        `${USER_JOIN_SQL} ORDER BY u.is_admin DESC, u.created_at ASC`,
      )
      .all();
    return rows.map(mapUserWithRole);
  }

  updateUser(
    id: string,
    patch: Partial<{
      readonly roleId: string;
      readonly status: UserStatus;
      readonly tokenLimitOverride: number | null;
      readonly resetUsage: boolean;
      readonly passwordHash: string;
    }>,
  ): UserWithRole | null {
    const existing = this.getUserById(id);
    if (!existing) {
      return null;
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE users
         SET role_id = ?, status = ?, token_limit_override = ?,
             tokens_used = ?, tokens_reserved = ?, window_started_at = ?,
             password_hash = ?
         WHERE id = ?`,
      )
      .run(
        patch.roleId ?? existing.roleId,
        patch.status ?? existing.status,
        patch.tokenLimitOverride !== undefined
          ? patch.tokenLimitOverride
          : existing.tokenLimitOverride,
        patch.resetUsage ? 0 : existing.tokensUsed,
        patch.resetUsage ? 0 : existing.tokensReserved,
        patch.resetUsage ? now : existing.windowStartedAt,
        patch.passwordHash ?? existing.passwordHash,
        id,
      );
    return this.getUserById(id);
  }

  createSession(
    hashedSessionId: string,
    userId: string,
    expiresAt: string,
  ): SessionRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(hashedSessionId, userId, expiresAt, now);
    return { id: hashedSessionId, userId, expiresAt, createdAt: now };
  }

  getUserBySessionId(hashedSessionId: string): UserWithRole | null {
    const now = new Date().toISOString();
    const row = this.db
      .query<UserJoinedRow, [string, string]>(
        `SELECT u.*, r.name AS role_name, r.default_token_limit, r.budget_window,
                r.allowed_models_json, r.rate_limit_rpm
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         JOIN roles r ON r.id = u.role_id
         WHERE s.id = ? AND s.expires_at > ?`,
      )
      .get(hashedSessionId, now);
    return row ? mapUserWithRole(row) : null;
  }

  deleteSession(hashedSessionId: string): void {
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(hashedSessionId);
  }

  createInvite(input: {
    readonly email: string;
    readonly name: string;
    readonly roleId: string;
    readonly tokenHash: string;
    readonly inviteUrlPreview: string;
    readonly deliveryStatus: InviteDeliveryStatus;
    readonly invitedBy: string;
    readonly expiresAt: string;
  }): InviteRecord {
    const id = `inv-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO invites (id, email, name, role_id, token_hash, invite_url_preview, delivery_status, invited_by, expires_at, accepted_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        id,
        input.email.trim().toLowerCase(),
        input.name.trim(),
        input.roleId,
        input.tokenHash,
        input.inviteUrlPreview,
        input.deliveryStatus,
        input.invitedBy,
        input.expiresAt,
        now,
      );
    return this.getInviteByTokenHash(input.tokenHash)!;
  }

  listInvites(): InviteRecord[] {
    const rows = this.db
      .query<InviteRow, []>(
        `SELECT i.*, r.name AS role_name
         FROM invites i
         JOIN roles r ON r.id = i.role_id
         ORDER BY i.created_at DESC`,
      )
      .all();
    return rows.map(mapInvite);
  }

  getInviteByTokenHash(tokenHash: string): InviteRecord | null {
    const row = this.db
      .query<InviteRow, [string]>(
        `SELECT i.*, r.name AS role_name
         FROM invites i
         JOIN roles r ON r.id = i.role_id
         WHERE i.token_hash = ?`,
      )
      .get(tokenHash);
    return row ? mapInvite(row) : null;
  }

  markInviteAccepted(id: string): void {
    this.db
      .prepare(
        `UPDATE invites SET delivery_status = 'accepted', accepted_at = ? WHERE id = ?`,
      )
      .run(new Date().toISOString(), id);
  }

  revokeInvite(id: string): void {
    this.db
      .prepare(`UPDATE invites SET delivery_status = 'revoked' WHERE id = ?`)
      .run(id);
  }

  listProviders(): ProviderConfigRecord[] {
    const rows = this.db
      .query<ProviderRow, []>(
        "SELECT * FROM provider_configs ORDER BY priority ASC, provider ASC",
      )
      .all();
    return rows.map(mapProvider);
  }

  getProviderByKind(provider: ProviderKind): ProviderConfigRecord | null {
    const row = this.db
      .query<ProviderRow, [ProviderKind]>(
        "SELECT * FROM provider_configs WHERE provider = ?",
      )
      .get(provider);
    return row ? mapProvider(row) : null;
  }

  upsertProvider(input: {
    readonly provider: ProviderKind;
    readonly displayName: string;
    readonly encryptedApiKey?: string | null;
    readonly keyLast4?: string | null;
    readonly baseUrl?: string | null;
    readonly enabled: boolean;
    readonly priority: number;
    readonly models: readonly string[];
  }): ProviderConfigRecord {
    const now = new Date().toISOString();
    const existing = this.getProviderByKind(input.provider);
    if (!existing) {
      const id = `prov-${input.provider}`;
      this.db
        .prepare(
          `INSERT INTO provider_configs (id, provider, display_name, encrypted_api_key, key_last4, base_url, enabled, priority, models_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.provider,
          input.displayName,
          input.encryptedApiKey ?? null,
          input.keyLast4 ?? null,
          input.baseUrl ?? null,
          input.enabled ? 1 : 0,
          input.priority,
          JSON.stringify(input.models),
          now,
        );
      return this.getProviderByKind(input.provider)!;
    }

    const encryptedApiKey =
      input.encryptedApiKey !== undefined
        ? input.encryptedApiKey
        : existing.encryptedApiKey;
    const keyLast4 =
      input.keyLast4 !== undefined ? input.keyLast4 : existing.keyLast4;
    const baseUrl =
      input.baseUrl !== undefined ? input.baseUrl : existing.baseUrl;

    this.db
      .prepare(
        `UPDATE provider_configs
         SET display_name = ?, encrypted_api_key = ?, key_last4 = ?, base_url = ?,
             enabled = ?, priority = ?, models_json = ?, updated_at = ?
         WHERE provider = ?`,
      )
      .run(
        input.displayName,
        encryptedApiKey,
        keyLast4,
        baseUrl,
        input.enabled ? 1 : 0,
        input.priority,
        JSON.stringify(input.models),
        now,
        input.provider,
      );
    return this.getProviderByKind(input.provider)!;
  }

  updateProviderTestStatus(
    provider: ProviderKind,
    status: string,
    testedAt: string,
  ): void {
    this.db
      .prepare(
        `UPDATE provider_configs SET last_test_status = ?, last_tested_at = ? WHERE provider = ?`,
      )
      .run(status, testedAt, provider);
  }

  createVirtualKey(input: {
    readonly userId: string;
    readonly name: string;
    readonly keyPrefix: string;
    readonly keyHash: string;
    readonly allowedModels?: readonly string[] | null;
    readonly rateLimitRpm?: number | null;
  }): VirtualKeyRecord {
    const id = `vk-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO virtual_keys (id, user_id, name, key_prefix, key_hash, enabled, allowed_models_json, rate_limit_rpm, last_used_at, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, NULL, ?)`,
      )
      .run(
        id,
        input.userId,
        input.name.trim(),
        input.keyPrefix,
        input.keyHash,
        input.allowedModels ? JSON.stringify(input.allowedModels) : null,
        input.rateLimitRpm ?? null,
        now,
      );
    return this.getVirtualKeyById(id)!;
  }

  listVirtualKeys(userId?: string): VirtualKeyRecord[] {
    if (userId) {
      return this.db
        .query<VirtualKeyRow, [string]>(
          "SELECT * FROM virtual_keys WHERE user_id = ? ORDER BY created_at DESC",
        )
        .all(userId)
        .map(mapVirtualKey);
    }
    return this.db
      .query<VirtualKeyRow, []>(
        "SELECT * FROM virtual_keys ORDER BY created_at DESC",
      )
      .all()
      .map(mapVirtualKey);
  }

  getVirtualKeyById(id: string): VirtualKeyRecord | null {
    const row = this.db
      .query<VirtualKeyRow, [string]>("SELECT * FROM virtual_keys WHERE id = ?")
      .get(id);
    return row ? mapVirtualKey(row) : null;
  }

  lookupVirtualKeyContext(keyHash: string): VirtualKeyContext | null {
    const vkRow = this.db
      .query<VirtualKeyRow, [string]>(
        "SELECT * FROM virtual_keys WHERE key_hash = ?",
      )
      .get(keyHash);
    if (!vkRow) {
      return null;
    }
    const user = this.getUserById(vkRow.user_id);
    if (!user) {
      return null;
    }
    return {
      virtualKey: mapVirtualKey(vkRow),
      user,
    };
  }

  updateVirtualKey(
    id: string,
    patch: Partial<{
      readonly enabled: boolean;
      readonly name: string;
      readonly allowedModels: readonly string[] | null;
      readonly rateLimitRpm: number | null;
    }>,
  ): VirtualKeyRecord | null {
    const existing = this.getVirtualKeyById(id);
    if (!existing) {
      return null;
    }
    const nextModels =
      patch.allowedModels !== undefined
        ? patch.allowedModels
        : existing.allowedModels;
    this.db
      .prepare(
        `UPDATE virtual_keys
         SET enabled = ?, name = ?, allowed_models_json = ?, rate_limit_rpm = ?
         WHERE id = ?`,
      )
      .run(
        patch.enabled !== undefined
          ? patch.enabled
            ? 1
            : 0
          : existing.enabled
            ? 1
            : 0,
        patch.name ?? existing.name,
        nextModels !== null ? JSON.stringify(nextModels) : null,
        patch.rateLimitRpm !== undefined
          ? patch.rateLimitRpm
          : existing.rateLimitRpm,
        id,
      );
    return this.getVirtualKeyById(id);
  }

  deleteVirtualKey(id: string): boolean {
    const res = this.db
      .prepare("DELETE FROM virtual_keys WHERE id = ?")
      .run(id);
    return res.changes > 0;
  }

  touchVirtualKeyLastUsed(id: string): void {
    this.db
      .prepare("UPDATE virtual_keys SET last_used_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
  }

  reserveTokens(
    userId: string,
    estimatedTokens: number,
    now: Date = new Date(),
  ): { readonly remaining: number | null } {
    const tx = this.db.transaction(() => {
      const user = this.getUserById(userId);
      if (!user) {
        throw new Error("User not found");
      }

      let tokensUsed = user.tokensUsed;
      let tokensReserved = user.tokensReserved;
      if (shouldResetWindow(user.budgetWindow, user.windowStartedAt, now)) {
        tokensUsed = 0;
        tokensReserved = 0;
        this.db
          .prepare(
            `UPDATE users SET tokens_used = 0, tokens_reserved = 0, window_started_at = ? WHERE id = ?`,
          )
          .run(now.toISOString(), userId);
      }

      if (user.effectiveTokenLimit === null) {
        return { remaining: null };
      }

      const committed = tokensUsed + tokensReserved;
      const remainingBefore = Math.max(0, user.effectiveTokenLimit - committed);
      if (committed + estimatedTokens > user.effectiveTokenLimit) {
        throw new BudgetExceededError(
          remainingBefore,
          user.effectiveTokenLimit,
        );
      }

      this.db
        .prepare(
          `UPDATE users SET tokens_reserved = tokens_reserved + ? WHERE id = ?`,
        )
        .run(estimatedTokens, userId);

      return {
        remaining: Math.max(
          0,
          user.effectiveTokenLimit - (committed + estimatedTokens),
        ),
      };
    });
    return tx();
  }

  reconcileTokens(
    userId: string,
    reservedTokens: number,
    actualTotalTokens: number,
  ): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE users
           SET tokens_reserved = MAX(0, tokens_reserved - ?),
               tokens_used = tokens_used + ?
           WHERE id = ?`,
        )
        .run(reservedTokens, Math.max(0, actualTotalTokens), userId);
    });
    tx();
  }

  createBudgetRequest(input: {
    readonly userId: string;
    readonly requestedTokens: number;
    readonly reason: string;
  }): BudgetRequestRecord {
    const id = `breq-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO budget_requests (id, user_id, requested_tokens, reason, status, reviewed_by, reviewed_at, created_at)
         VALUES (?, ?, ?, ?, 'pending', NULL, NULL, ?)`,
      )
      .run(id, input.userId, input.requestedTokens, input.reason.trim(), now);
    return this.listBudgetRequests(input.userId).find((r) => r.id === id)!;
  }

  listBudgetRequests(userId?: string): BudgetRequestRecord[] {
    const baseSql = `
      SELECT br.*, u.email AS user_email, u.name AS user_name, r.name AS role_name
      FROM budget_requests br
      JOIN users u ON u.id = br.user_id
      JOIN roles r ON r.id = u.role_id
    `;
    const rows = userId
      ? this.db
          .query<BudgetRequestRow, [string]>(
            `${baseSql} WHERE br.user_id = ? ORDER BY br.created_at DESC`,
          )
          .all(userId)
      : this.db
          .query<BudgetRequestRow, []>(`${baseSql} ORDER BY br.created_at DESC`)
          .all();
    return rows.map(mapBudgetRequest);
  }

  resolveBudgetRequest(input: {
    readonly id: string;
    readonly status: "approved" | "denied";
    readonly reviewedBy: string;
    readonly grantTokens?: number;
  }): BudgetRequestRecord | null {
    const tx = this.db.transaction(() => {
      const existing = this.db
        .query<BudgetRequestRow, [string]>(
          `SELECT br.*, u.email AS user_email, u.name AS user_name, r.name AS role_name FROM budget_requests br JOIN users u ON u.id = br.user_id JOIN roles r ON r.id = u.role_id WHERE br.id = ?`,
        )
        .get(input.id);
      if (!existing || existing.status !== "pending") {
        return null;
      }

      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE budget_requests SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`,
        )
        .run(input.status, input.reviewedBy, now, input.id);

      if (input.status === "approved") {
        const user = this.getUserById(existing.user_id);
        if (user && user.effectiveTokenLimit !== null) {
          const increment = input.grantTokens ?? existing.requested_tokens;
          const nextLimit = user.effectiveTokenLimit + Math.max(0, increment);
          this.db
            .prepare(`UPDATE users SET token_limit_override = ? WHERE id = ?`)
            .run(nextLimit, user.id);
        }
      }

      return this.listBudgetRequests().find((r) => r.id === input.id) ?? null;
    });
    return tx();
  }

  insertRequestLogsBatch(logs: readonly RequestLogRecord[]): void {
    if (logs.length === 0) {
      return;
    }
    const stmt = this.db.prepare(
      `INSERT INTO request_logs (
        id, request_id, trace_id, user_id, user_email, role_name, virtual_key_id,
        provider, model, status_code, prompt_tokens, completion_tokens, total_tokens,
        cost_usd, latency_ms, gateway_overhead_ms, ttft_ms, cache_hit, failover_from,
        retry_count, stream, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const tx = this.db.transaction((items: readonly RequestLogRecord[]) => {
      for (const l of items) {
        stmt.run(
          l.id,
          l.requestId,
          l.traceId,
          l.userId,
          l.userEmail,
          l.roleName,
          l.virtualKeyId,
          l.provider,
          l.model,
          l.statusCode,
          l.promptTokens,
          l.completionTokens,
          l.totalTokens,
          l.costUsd,
          l.latencyMs,
          l.gatewayOverheadMs,
          l.ttftMs,
          l.cacheHit ? 1 : 0,
          l.failoverFrom,
          l.retryCount,
          l.stream ? 1 : 0,
          l.errorMessage,
          l.createdAt,
        );
      }
    });
    tx(logs);
  }

  queryLogs(filter: LogQueryFilter): {
    readonly items: RequestLogRecord[];
    readonly total: number;
  } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.userId) {
      clauses.push("user_id = ?");
      params.push(filter.userId);
    }
    if (filter.provider) {
      clauses.push("provider = ?");
      params.push(filter.provider);
    }
    if (filter.model) {
      clauses.push("model = ?");
      params.push(filter.model);
    }
    if (filter.statusGroup === "2xx") {
      clauses.push("status_code >= 200 AND status_code < 300");
    } else if (filter.statusGroup === "4xx") {
      clauses.push("status_code >= 400 AND status_code < 500");
    } else if (filter.statusGroup === "5xx") {
      clauses.push("status_code >= 500");
    }
    if (filter.search) {
      clauses.push(
        "(user_email LIKE ? OR model LIKE ? OR trace_id LIKE ? OR error_message LIKE ?)",
      );
      const q = `%${filter.search}%`;
      params.push(q, q, q, q);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
    const offset = Math.max(0, filter.offset ?? 0);

    const totalRow = this.db
      .query<{ count: number }, Array<string | number>>(
        `SELECT COUNT(*) AS count FROM request_logs ${where}`,
      )
      .get(...params);

    const rows = this.db
      .query<RequestLogRow, Array<string | number>>(
        `SELECT * FROM request_logs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset);

    return {
      items: rows.map(mapRequestLog),
      total: totalRow?.count ?? 0,
    };
  }

  getAnalyticsSummary(): AnalyticsSummary {
    const totals = this.db
      .query<
        {
          total_requests: number;
          total_tokens: number;
          prompt_tokens: number;
          completion_tokens: number;
          total_cost_usd: number;
          error_count: number;
          cache_hit_count: number;
          avg_latency_ms: number;
          avg_overhead_ms: number;
        },
        []
      >(
        `SELECT
           COUNT(*) AS total_requests,
           COALESCE(SUM(total_tokens), 0) AS total_tokens,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(cost_usd), 0.0) AS total_cost_usd,
           COALESCE(SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END), 0) AS error_count,
           COALESCE(SUM(cache_hit), 0) AS cache_hit_count,
           COALESCE(AVG(latency_ms), 0) AS avg_latency_ms,
           COALESCE(AVG(gateway_overhead_ms), 0) AS avg_overhead_ms
         FROM request_logs`,
      )
      .get();

    const activeUsersRow = this.db
      .query<{ count: number }, []>(
        `SELECT COUNT(*) AS count FROM users WHERE status = 'active'`,
      )
      .get();

    const byProvider = this.db
      .query<
        {
          provider: string;
          requests: number;
          totalTokens: number;
          totalCostUsd: number;
          errorCount: number;
        },
        []
      >(
        `SELECT
           provider,
           COUNT(*) AS requests,
           COALESCE(SUM(total_tokens), 0) AS totalTokens,
           COALESCE(SUM(cost_usd), 0.0) AS totalCostUsd,
           COALESCE(SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END), 0) AS errorCount
         FROM request_logs
         GROUP BY provider
         ORDER BY requests DESC`,
      )
      .all();

    const byDay = this.db
      .query<
        {
          day: string;
          requests: number;
          totalTokens: number;
          totalCostUsd: number;
        },
        []
      >(
        `SELECT
           SUBSTR(created_at, 1, 10) AS day,
           COUNT(*) AS requests,
           COALESCE(SUM(total_tokens), 0) AS totalTokens,
           COALESCE(SUM(cost_usd), 0.0) AS totalCostUsd
         FROM request_logs
         GROUP BY SUBSTR(created_at, 1, 10)
         ORDER BY day DESC
         LIMIT 14`,
      )
      .all()
      .reverse();

    const userCosts = this.db
      .query<{ user_id: string; total_cost: number }, []>(
        `SELECT user_id, COALESCE(SUM(cost_usd), 0.0) AS total_cost FROM request_logs GROUP BY user_id`,
      )
      .all();
    const userCostMap = new Map(
      userCosts.map((u) => [u.user_id, u.total_cost]),
    );

    const topUsers = this.listUsers().map((u) => ({
      userId: u.id,
      email: u.email,
      name: u.name,
      roleName: u.roleName,
      tokensUsed: u.tokensUsed,
      totalCostUsd: Math.round((userCostMap.get(u.id) ?? 0) * 1000) / 1000,
      effectiveTokenLimit: u.effectiveTokenLimit,
    }));

    return {
      totalRequests: totals?.total_requests ?? 0,
      totalTokens: totals?.total_tokens ?? 0,
      promptTokens: totals?.prompt_tokens ?? 0,
      completionTokens: totals?.completion_tokens ?? 0,
      totalCostUsd: Math.round((totals?.total_cost_usd ?? 0) * 1000) / 1000,
      errorCount: totals?.error_count ?? 0,
      cacheHitCount: totals?.cache_hit_count ?? 0,
      avgLatencyMs: Math.round((totals?.avg_latency_ms ?? 0) * 100) / 100,
      avgGatewayOverheadMs:
        Math.round((totals?.avg_overhead_ms ?? 0) * 100) / 100,
      activeUsers: activeUsersRow?.count ?? 0,
      byProvider: byProvider.map((p) => ({
        ...p,
        totalCostUsd: Math.round(p.totalCostUsd * 1000) / 1000,
      })),
      byDay: byDay.map((d) => ({
        ...d,
        totalCostUsd: Math.round(d.totalCostUsd * 1000) / 1000,
      })),
      topUsers,
    };
  }

  getSmtpSettings(): SmtpSettings | null {
    const row = this.db
      .query<{ value_json: string }, []>(
        `SELECT value_json FROM gateway_settings WHERE key = 'smtp'`,
      )
      .get();
    if (!row) {
      return null;
    }
    try {
      return JSON.parse(row.value_json) as SmtpSettings;
    } catch {
      return null;
    }
  }

  saveSmtpSettings(settings: SmtpSettings): void {
    this.db
      .prepare(
        `INSERT INTO gateway_settings (key, value_json, updated_at)
         VALUES ('smtp', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(settings), new Date().toISOString());
  }

  getGuardrailsSettings(): GuardrailsSettings | null {
    const row = this.db
      .query<{ value_json: string }, []>(
        `SELECT value_json FROM gateway_settings WHERE key = 'guardrails'`,
      )
      .get();
    if (!row) {
      return null;
    }
    try {
      return JSON.parse(row.value_json) as GuardrailsSettings;
    } catch {
      return null;
    }
  }

  saveGuardrailsSettings(settings: GuardrailsSettings): void {
    this.db
      .prepare(
        `INSERT INTO gateway_settings (key, value_json, updated_at)
         VALUES ('guardrails', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(settings), new Date().toISOString());
  }
}
