import { randomUUID } from "node:crypto";
import pg, { type PoolClient } from "pg";
import {
  BudgetExceededError,
  shouldResetWindow,
  type GatewayStore,
} from "./client.js";
import { POSTGRES_SCHEMA_SQL } from "./postgres-schema.js";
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

const { Pool } = pg;

function parseJsonArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string");
  }
  if (typeof raw !== "string") {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

function toIso(val: unknown): string {
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === "string") {
    return val;
  }
  if (typeof val === "number") {
    return new Date(val).toISOString();
  }
  return new Date().toISOString();
}

function toNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined) {
    return null;
  }
  const num = Number(val);
  return Number.isNaN(num) ? null : num;
}

function toNumber(val: unknown, fallback = 0): number {
  if (val === null || val === undefined) {
    return fallback;
  }
  const num = Number(val);
  return Number.isNaN(num) ? fallback : num;
}

function mapRole(row: Record<string, unknown>): RoleRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    defaultTokenLimit: toNullableNumber(row.default_token_limit),
    budgetWindow: row.budget_window as BudgetWindow,
    allowedModels: parseJsonArray(row.allowed_models_json),
    rateLimitRpm: toNumber(row.rate_limit_rpm, 60),
    createdAt: toIso(row.created_at),
  };
}

function mapUserWithRole(row: Record<string, unknown>): UserWithRole {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    passwordHash: String(row.password_hash),
    roleId: String(row.role_id),
    isAdmin: Boolean(row.is_admin),
    status: row.status as UserStatus,
    tokenLimitOverride: toNullableNumber(row.token_limit_override),
    tokensUsed: toNumber(row.tokens_used, 0),
    tokensReserved: toNumber(row.tokens_reserved, 0),
    windowStartedAt: toIso(row.window_started_at),
    createdAt: toIso(row.created_at),
    roleName: String(row.role_name),
    budgetWindow: row.budget_window as BudgetWindow,
    effectiveTokenLimit:
      row.token_limit_override !== null &&
      row.token_limit_override !== undefined
        ? toNumber(row.token_limit_override)
        : toNullableNumber(row.default_token_limit),
    allowedModels: parseJsonArray(row.allowed_models_json),
    rateLimitRpm: toNumber(row.rate_limit_rpm, 60),
  };
}

function mapProvider(row: Record<string, unknown>): ProviderConfigRecord {
  return {
    id: String(row.id),
    provider: row.provider as ProviderKind,
    displayName: String(row.display_name),
    encryptedApiKey: row.encrypted_api_key
      ? String(row.encrypted_api_key)
      : null,
    keyLast4: row.key_last4 ? String(row.key_last4) : null,
    baseUrl: row.base_url ? String(row.base_url) : null,
    enabled: Boolean(row.enabled),
    priority: toNumber(row.priority, 10),
    models: parseJsonArray(row.models_json),
    lastTestStatus: row.last_test_status ? String(row.last_test_status) : null,
    lastTestedAt: row.last_tested_at ? toIso(row.last_tested_at) : null,
    updatedAt: toIso(row.updated_at),
  };
}

function mapVirtualKey(row: Record<string, unknown>): VirtualKeyRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    keyPrefix: String(row.key_prefix),
    keyHash: String(row.key_hash),
    enabled: Boolean(row.enabled),
    allowedModels:
      row.allowed_models_json !== null && row.allowed_models_json !== undefined
        ? parseJsonArray(row.allowed_models_json)
        : null,
    rateLimitRpm: toNullableNumber(row.rate_limit_rpm),
    lastUsedAt: row.last_used_at ? toIso(row.last_used_at) : null,
    createdAt: toIso(row.created_at),
  };
}

function mapInvite(row: Record<string, unknown>): InviteRecord {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    roleId: String(row.role_id),
    roleName: String(row.role_name),
    tokenHash: String(row.token_hash),
    inviteUrlPreview: String(row.invite_url_preview),
    deliveryStatus: row.delivery_status as InviteDeliveryStatus,
    invitedBy: String(row.invited_by),
    expiresAt: toIso(row.expires_at),
    acceptedAt: row.accepted_at ? toIso(row.accepted_at) : null,
    createdAt: toIso(row.created_at),
  };
}

function mapBudgetRequest(row: Record<string, unknown>): BudgetRequestRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    userEmail: String(row.user_email),
    userName: String(row.user_name),
    roleName: String(row.role_name),
    requestedTokens: toNumber(row.requested_tokens),
    reason: String(row.reason),
    status: row.status as BudgetRequestStatus,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    reviewedAt: row.reviewed_at ? toIso(row.reviewed_at) : null,
    createdAt: toIso(row.created_at),
  };
}

function mapRequestLog(row: Record<string, unknown>): RequestLogRecord {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    traceId: String(row.trace_id),
    userId: String(row.user_id),
    userEmail: String(row.user_email),
    roleName: String(row.role_name),
    virtualKeyId: row.virtual_key_id ? String(row.virtual_key_id) : null,
    provider: String(row.provider),
    model: String(row.model),
    statusCode: toNumber(row.status_code),
    promptTokens: toNumber(row.prompt_tokens),
    completionTokens: toNumber(row.completion_tokens),
    totalTokens: toNumber(row.total_tokens),
    costUsd: toNumber(row.cost_usd, 0),
    latencyMs: toNumber(row.latency_ms),
    gatewayOverheadMs: toNumber(row.gateway_overhead_ms),
    ttftMs: toNullableNumber(row.ttft_ms),
    cacheHit: Boolean(row.cache_hit),
    failoverFrom: row.failover_from ? String(row.failover_from) : null,
    retryCount: toNumber(row.retry_count),
    stream: Boolean(row.stream),
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: toIso(row.created_at),
  };
}

const PG_USER_JOIN_SQL = `
  SELECT u.*, r.name AS role_name, r.default_token_limit, r.budget_window,
         r.allowed_models_json, r.rate_limit_rpm
  FROM users u
  JOIN roles r ON r.id = u.role_id
`;

export class PostgresGatewayStore implements GatewayStore {
  readonly pool: pg.Pool;

  constructor(connectionStringOrPool: string | pg.Pool) {
    if (typeof connectionStringOrPool === "string") {
      this.pool = new Pool({
        connectionString: connectionStringOrPool,
        max: 20,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000,
      });
    } else {
      this.pool = connectionStringOrPool;
    }
  }

  async init(): Promise<void> {
    await this.pool.query(POSTGRES_SCHEMA_SQL);
    await this.seedDefaults();
  }

  async seedDefaults(): Promise<void> {
    const now = new Date().toISOString();
    const roleCountRes = await this.pool.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM roles",
    );
    if (toNumber(roleCountRes.rows[0]?.count) === 0) {
      await this.pool.query(
        `INSERT INTO roles (id, name, default_token_limit, budget_window, allowed_models_json, rate_limit_rpm, created_at)
         VALUES
           ('role-admin', 'admin', NULL, 'unlimited', $1, 1000, $2),
           ('role-engineer', 'engineer', 500000, 'monthly', $3, 120, $2),
           ('role-analyst', 'analyst', 200000, 'monthly', $4, 60, $2)
         ON CONFLICT (name) DO NOTHING`,
        [
          JSON.stringify(["*"]),
          now,
          JSON.stringify(["*"]),
          JSON.stringify([
            "gemini/*",
            "gemini-2.5-flash",
            "ollama/*",
            "mock/*",
            "gpt-4o-mini",
          ]),
        ],
      );
    }

    const provCountRes = await this.pool.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM provider_configs",
    );
    if (toNumber(provCountRes.rows[0]?.count) === 0) {
      const defaultProviders = [
        [
          "prov-openai",
          "openai",
          "OpenAI",
          null,
          null,
          "https://api.openai.com/v1",
          false,
          1,
          JSON.stringify(["gpt-4o", "gpt-4o-mini", "gpt-4.1-mini"]),
        ],
        [
          "prov-gemini",
          "gemini",
          "Google Gemini",
          null,
          null,
          "https://generativelanguage.googleapis.com/v1beta",
          false,
          2,
          JSON.stringify(["gemini-2.5-flash", "gemini-2.5-pro"]),
        ],
        [
          "prov-ollama",
          "ollama",
          "Local Ollama",
          null,
          null,
          "http://localhost:11434",
          false,
          3,
          JSON.stringify(["llama3.2", "qwen2.5:7b"]),
        ],
        [
          "prov-anthropic",
          "anthropic",
          "Anthropic",
          null,
          null,
          "https://api.anthropic.com/v1",
          false,
          4,
          JSON.stringify([
            "claude-3-7-sonnet-20250219",
            "claude-3-5-sonnet-20241022",
            "claude-3-5-haiku-20241022",
          ]),
        ],
        [
          "prov-azure",
          "azure",
          "Azure OpenAI",
          null,
          null,
          "https://your-resource.openai.azure.com",
          false,
          5,
          JSON.stringify(["gpt-4o", "gpt-4o-mini"]),
        ],
        [
          "prov-bedrock",
          "bedrock",
          "AWS Bedrock",
          null,
          null,
          "https://bedrock-runtime.us-east-1.amazonaws.com",
          false,
          6,
          JSON.stringify([
            "anthropic.claude-3-5-sonnet-20241022-v2:0",
            "amazon.nova-lite-v1:0",
          ]),
        ],
        [
          "prov-nemotron",
          "nemotron",
          "NVIDIA Nemotron",
          null,
          null,
          "https://integrate.api.nvidia.com/v1",
          false,
          7,
          JSON.stringify([
            "nvidia/llama-3.1-nemotron-70b-instruct",
            "nvidia/nemotron-4-340b-instruct",
            "nvidia/nemotron-mini-4b-instruct",
          ]),
        ],
        [
          "prov-mock",
          "mock",
          "Mock Provider (Benchmarking)",
          null,
          null,
          null,
          true,
          99,
          JSON.stringify(["mock/echo-fast"]),
        ],
      ];
      for (const p of defaultProviders) {
        await this.pool.query(
          `INSERT INTO provider_configs (id, provider, display_name, encrypted_api_key, key_last4, base_url, enabled, priority, models_json, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (provider) DO NOTHING`,
          [...p, now],
        );
      }
    }

    await this.pool.query(
      `INSERT INTO provider_configs (id, provider, display_name, encrypted_api_key, key_last4, base_url, enabled, priority, models_json, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (provider) DO NOTHING`,
      [
        "prov-nemotron",
        "nemotron",
        "NVIDIA Nemotron",
        null,
        null,
        "https://integrate.api.nvidia.com/v1",
        false,
        7,
        JSON.stringify([
          "nvidia/llama-3.1-nemotron-70b-instruct",
          "nvidia/nemotron-4-340b-instruct",
          "nvidia/nemotron-mini-4b-instruct",
        ]),
        now,
      ],
    );
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async countUsers(): Promise<number> {
    const res = await this.pool.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM users",
    );
    return toNumber(res.rows[0]?.count, 0);
  }

  async listRoles(): Promise<RoleRecord[]> {
    const res = await this.pool.query(
      "SELECT * FROM roles ORDER BY created_at ASC",
    );
    return res.rows.map(mapRole);
  }

  async getRoleById(id: string): Promise<RoleRecord | null> {
    const res = await this.pool.query("SELECT * FROM roles WHERE id = $1", [
      id,
    ]);
    return res.rows[0] ? mapRole(res.rows[0]) : null;
  }

  async getRoleByName(name: string): Promise<RoleRecord | null> {
    const res = await this.pool.query(
      "SELECT * FROM roles WHERE LOWER(name) = LOWER($1)",
      [name.trim()],
    );
    return res.rows[0] ? mapRole(res.rows[0]) : null;
  }

  async createRole(input: {
    readonly name: string;
    readonly defaultTokenLimit: number | null;
    readonly budgetWindow: BudgetWindow;
    readonly allowedModels: readonly string[];
    readonly rateLimitRpm: number;
  }): Promise<RoleRecord> {
    const id = `role-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO roles (id, name, default_token_limit, budget_window, allowed_models_json, rate_limit_rpm, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        id,
        input.name.trim().toLowerCase(),
        input.defaultTokenLimit,
        input.budgetWindow,
        JSON.stringify(input.allowedModels),
        input.rateLimitRpm,
        now,
      ],
    );
    const created = await this.getRoleById(id);
    return created!;
  }

  async updateRole(
    id: string,
    patch: Partial<{
      readonly defaultTokenLimit: number | null;
      readonly budgetWindow: BudgetWindow;
      readonly allowedModels: readonly string[];
      readonly rateLimitRpm: number;
    }>,
  ): Promise<RoleRecord | null> {
    const existing = await this.getRoleById(id);
    if (!existing) {
      return null;
    }
    await this.pool.query(
      `UPDATE roles
       SET default_token_limit = $1, budget_window = $2, allowed_models_json = $3, rate_limit_rpm = $4
       WHERE id = $5`,
      [
        patch.defaultTokenLimit !== undefined
          ? patch.defaultTokenLimit
          : existing.defaultTokenLimit,
        patch.budgetWindow ?? existing.budgetWindow,
        JSON.stringify(patch.allowedModels ?? existing.allowedModels),
        patch.rateLimitRpm ?? existing.rateLimitRpm,
        id,
      ],
    );
    return this.getRoleById(id);
  }

  async createUser(input: {
    readonly email: string;
    readonly name: string;
    readonly passwordHash: string;
    readonly roleId: string;
    readonly isAdmin: boolean;
    readonly tokenLimitOverride?: number | null;
  }): Promise<UserWithRole> {
    const id = `usr-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO users (id, email, name, password_hash, role_id, is_admin, status, token_limit_override, tokens_used, tokens_reserved, window_started_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, 0, 0, $8, $9)`,
      [
        id,
        input.email.trim().toLowerCase(),
        input.name.trim(),
        input.passwordHash,
        input.roleId,
        input.isAdmin,
        input.tokenLimitOverride ?? null,
        now,
        now,
      ],
    );
    const user = await this.getUserById(id);
    return user!;
  }

  async getUserByEmail(email: string): Promise<UserWithRole | null> {
    const res = await this.pool.query(
      `${PG_USER_JOIN_SQL} WHERE LOWER(u.email) = LOWER($1)`,
      [email.trim()],
    );
    return res.rows[0] ? mapUserWithRole(res.rows[0]) : null;
  }

  async getUserById(id: string): Promise<UserWithRole | null> {
    const res = await this.pool.query(`${PG_USER_JOIN_SQL} WHERE u.id = $1`, [
      id,
    ]);
    return res.rows[0] ? mapUserWithRole(res.rows[0]) : null;
  }

  async listUsers(): Promise<UserWithRole[]> {
    const res = await this.pool.query(
      `${PG_USER_JOIN_SQL} ORDER BY u.is_admin DESC, u.created_at ASC`,
    );
    return res.rows.map(mapUserWithRole);
  }

  async updateUser(
    id: string,
    patch: Partial<{
      readonly roleId: string;
      readonly status: UserStatus;
      readonly tokenLimitOverride: number | null;
      readonly resetUsage: boolean;
      readonly passwordHash: string;
    }>,
  ): Promise<UserWithRole | null> {
    const existing = await this.getUserById(id);
    if (!existing) {
      return null;
    }
    const now = new Date().toISOString();
    await this.pool.query(
      `UPDATE users
       SET role_id = $1, status = $2, token_limit_override = $3,
           tokens_used = $4, tokens_reserved = $5, window_started_at = $6,
           password_hash = $7
       WHERE id = $8`,
      [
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
      ],
    );
    return this.getUserById(id);
  }

  async createSession(
    hashedSessionId: string,
    userId: string,
    expiresAt: string,
  ): Promise<SessionRecord> {
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ($1, $2, $3, $4)`,
      [hashedSessionId, userId, expiresAt, now],
    );
    return { id: hashedSessionId, userId, expiresAt, createdAt: now };
  }

  async getUserBySessionId(
    hashedSessionId: string,
  ): Promise<UserWithRole | null> {
    const now = new Date().toISOString();
    const res = await this.pool.query(
      `SELECT u.*, r.name AS role_name, r.default_token_limit, r.budget_window,
              r.allowed_models_json, r.rate_limit_rpm
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN roles r ON r.id = u.role_id
       WHERE s.id = $1 AND s.expires_at > $2`,
      [hashedSessionId, now],
    );
    return res.rows[0] ? mapUserWithRole(res.rows[0]) : null;
  }

  async deleteSession(hashedSessionId: string): Promise<void> {
    await this.pool.query("DELETE FROM sessions WHERE id = $1", [
      hashedSessionId,
    ]);
  }

  async createInvite(input: {
    readonly email: string;
    readonly name: string;
    readonly roleId: string;
    readonly tokenHash: string;
    readonly inviteUrlPreview: string;
    readonly deliveryStatus: InviteDeliveryStatus;
    readonly invitedBy: string;
    readonly expiresAt: string;
  }): Promise<InviteRecord> {
    const id = `inv-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO invites (id, email, name, role_id, token_hash, invite_url_preview, delivery_status, invited_by, expires_at, accepted_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10)`,
      [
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
      ],
    );
    const invite = await this.getInviteByTokenHash(input.tokenHash);
    return invite!;
  }

  async listInvites(): Promise<InviteRecord[]> {
    const res = await this.pool.query(
      `SELECT i.*, r.name AS role_name
       FROM invites i
       JOIN roles r ON r.id = i.role_id
       ORDER BY i.created_at DESC`,
    );
    return res.rows.map(mapInvite);
  }

  async getInviteByTokenHash(tokenHash: string): Promise<InviteRecord | null> {
    const res = await this.pool.query(
      `SELECT i.*, r.name AS role_name
       FROM invites i
       JOIN roles r ON r.id = i.role_id
       WHERE i.token_hash = $1`,
      [tokenHash],
    );
    return res.rows[0] ? mapInvite(res.rows[0]) : null;
  }

  async markInviteAccepted(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE invites SET delivery_status = 'accepted', accepted_at = $1 WHERE id = $2`,
      [new Date().toISOString(), id],
    );
  }

  async revokeInvite(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE invites SET delivery_status = 'revoked' WHERE id = $1`,
      [id],
    );
  }

  async listProviders(): Promise<ProviderConfigRecord[]> {
    const res = await this.pool.query(
      "SELECT * FROM provider_configs ORDER BY priority ASC, provider ASC",
    );
    return res.rows.map(mapProvider);
  }

  async getProviderByKind(
    provider: ProviderKind,
  ): Promise<ProviderConfigRecord | null> {
    const res = await this.pool.query(
      "SELECT * FROM provider_configs WHERE provider = $1",
      [provider],
    );
    return res.rows[0] ? mapProvider(res.rows[0]) : null;
  }

  async upsertProvider(input: {
    readonly provider: ProviderKind;
    readonly displayName: string;
    readonly encryptedApiKey?: string | null;
    readonly keyLast4?: string | null;
    readonly baseUrl?: string | null;
    readonly enabled: boolean;
    readonly priority: number;
    readonly models: readonly string[];
  }): Promise<ProviderConfigRecord> {
    const now = new Date().toISOString();
    const existing = await this.getProviderByKind(input.provider);
    if (!existing) {
      const id = `prov-${input.provider}`;
      await this.pool.query(
        `INSERT INTO provider_configs (id, provider, display_name, encrypted_api_key, key_last4, base_url, enabled, priority, models_json, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          input.provider,
          input.displayName,
          input.encryptedApiKey ?? null,
          input.keyLast4 ?? null,
          input.baseUrl ?? null,
          input.enabled,
          input.priority,
          JSON.stringify(input.models),
          now,
        ],
      );
      const created = await this.getProviderByKind(input.provider);
      return created!;
    }

    const encryptedApiKey =
      input.encryptedApiKey !== undefined
        ? input.encryptedApiKey
        : existing.encryptedApiKey;
    const keyLast4 =
      input.keyLast4 !== undefined ? input.keyLast4 : existing.keyLast4;
    const baseUrl =
      input.baseUrl !== undefined ? input.baseUrl : existing.baseUrl;

    await this.pool.query(
      `UPDATE provider_configs
       SET display_name = $1, encrypted_api_key = $2, key_last4 = $3, base_url = $4,
           enabled = $5, priority = $6, models_json = $7, updated_at = $8
       WHERE provider = $9`,
      [
        input.displayName,
        encryptedApiKey,
        keyLast4,
        baseUrl,
        input.enabled,
        input.priority,
        JSON.stringify(input.models),
        now,
        input.provider,
      ],
    );
    const updated = await this.getProviderByKind(input.provider);
    return updated!;
  }

  async updateProviderTestStatus(
    provider: ProviderKind,
    status: string,
    testedAt: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE provider_configs SET last_test_status = $1, last_tested_at = $2 WHERE provider = $3`,
      [status, testedAt, provider],
    );
  }

  async createVirtualKey(input: {
    readonly userId: string;
    readonly name: string;
    readonly keyPrefix: string;
    readonly keyHash: string;
    readonly allowedModels?: readonly string[] | null;
    readonly rateLimitRpm?: number | null;
  }): Promise<VirtualKeyRecord> {
    const id = `vk-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO virtual_keys (id, user_id, name, key_prefix, key_hash, enabled, allowed_models_json, rate_limit_rpm, last_used_at, created_at)
       VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7, NULL, $8)`,
      [
        id,
        input.userId,
        input.name.trim(),
        input.keyPrefix,
        input.keyHash,
        input.allowedModels ? JSON.stringify(input.allowedModels) : null,
        input.rateLimitRpm ?? null,
        now,
      ],
    );
    const created = await this.getVirtualKeyById(id);
    return created!;
  }

  async listVirtualKeys(userId?: string): Promise<VirtualKeyRecord[]> {
    if (userId) {
      const res = await this.pool.query(
        "SELECT * FROM virtual_keys WHERE user_id = $1 ORDER BY created_at DESC",
        [userId],
      );
      return res.rows.map(mapVirtualKey);
    }
    const res = await this.pool.query(
      "SELECT * FROM virtual_keys ORDER BY created_at DESC",
    );
    return res.rows.map(mapVirtualKey);
  }

  async getVirtualKeyById(id: string): Promise<VirtualKeyRecord | null> {
    const res = await this.pool.query(
      "SELECT * FROM virtual_keys WHERE id = $1",
      [id],
    );
    return res.rows[0] ? mapVirtualKey(res.rows[0]) : null;
  }

  async lookupVirtualKeyContext(
    keyHash: string,
  ): Promise<VirtualKeyContext | null> {
    const vkRes = await this.pool.query(
      "SELECT * FROM virtual_keys WHERE key_hash = $1",
      [keyHash],
    );
    if (vkRes.rows.length === 0) {
      return null;
    }
    const vk = mapVirtualKey(vkRes.rows[0]);
    const user = await this.getUserById(vk.userId);
    if (!user) {
      return null;
    }
    return {
      virtualKey: vk,
      user,
    };
  }

  async updateVirtualKey(
    id: string,
    patch: Partial<{
      readonly enabled: boolean;
      readonly name: string;
      readonly allowedModels: readonly string[] | null;
      readonly rateLimitRpm: number | null;
    }>,
  ): Promise<VirtualKeyRecord | null> {
    const existing = await this.getVirtualKeyById(id);
    if (!existing) {
      return null;
    }
    const nextModels =
      patch.allowedModels !== undefined
        ? patch.allowedModels
        : existing.allowedModels;
    await this.pool.query(
      `UPDATE virtual_keys
       SET enabled = $1, name = $2, allowed_models_json = $3, rate_limit_rpm = $4
       WHERE id = $5`,
      [
        patch.enabled !== undefined ? patch.enabled : existing.enabled,
        patch.name ?? existing.name,
        nextModels !== null ? JSON.stringify(nextModels) : null,
        patch.rateLimitRpm !== undefined
          ? patch.rateLimitRpm
          : existing.rateLimitRpm,
        id,
      ],
    );
    return this.getVirtualKeyById(id);
  }

  async deleteVirtualKey(id: string): Promise<boolean> {
    const res = await this.pool.query(
      "DELETE FROM virtual_keys WHERE id = $1",
      [id],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async touchVirtualKeyLastUsed(id: string): Promise<void> {
    await this.pool.query(
      "UPDATE virtual_keys SET last_used_at = $1 WHERE id = $2",
      [new Date().toISOString(), id],
    );
  }

  async reserveTokens(
    userId: string,
    estimatedTokens: number,
    now: Date = new Date(),
  ): Promise<{ readonly remaining: number | null }> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `${PG_USER_JOIN_SQL} WHERE u.id = $1 FOR UPDATE`,
        [userId],
      );
      if (res.rows.length === 0) {
        throw new Error("User not found");
      }
      const user = mapUserWithRole(res.rows[0]);
      let tokensUsed = user.tokensUsed;
      let tokensReserved = user.tokensReserved;
      if (shouldResetWindow(user.budgetWindow, user.windowStartedAt, now)) {
        tokensUsed = 0;
        tokensReserved = 0;
        await client.query(
          "UPDATE users SET tokens_used = 0, tokens_reserved = 0, window_started_at = $1 WHERE id = $2",
          [now.toISOString(), userId],
        );
      }

      if (user.effectiveTokenLimit === null) {
        await client.query("COMMIT");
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

      await client.query(
        "UPDATE users SET tokens_reserved = tokens_reserved + $1 WHERE id = $2",
        [estimatedTokens, userId],
      );
      await client.query("COMMIT");
      return {
        remaining: Math.max(
          0,
          user.effectiveTokenLimit - (committed + estimatedTokens),
        ),
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async reconcileTokens(
    userId: string,
    reservedTokens: number,
    actualTotalTokens: number,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE users
       SET tokens_reserved = GREATEST(0, tokens_reserved - $1),
           tokens_used = tokens_used + $2
       WHERE id = $3`,
      [reservedTokens, Math.max(0, actualTotalTokens), userId],
    );
  }

  async createBudgetRequest(input: {
    readonly userId: string;
    readonly requestedTokens: number;
    readonly reason: string;
  }): Promise<BudgetRequestRecord> {
    const id = `breq-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO budget_requests (id, user_id, requested_tokens, reason, status, reviewed_by, reviewed_at, created_at)
       VALUES ($1, $2, $3, $4, 'pending', NULL, NULL, $5)`,
      [id, input.userId, input.requestedTokens, input.reason.trim(), now],
    );
    const list = await this.listBudgetRequests(input.userId);
    return list.find((r) => r.id === id)!;
  }

  async listBudgetRequests(userId?: string): Promise<BudgetRequestRecord[]> {
    const baseSql = `
      SELECT br.*, u.email AS user_email, u.name AS user_name, r.name AS role_name
      FROM budget_requests br
      JOIN users u ON u.id = br.user_id
      JOIN roles r ON r.id = u.role_id
    `;
    const res = userId
      ? await this.pool.query(
          `${baseSql} WHERE br.user_id = $1 ORDER BY br.created_at DESC`,
          [userId],
        )
      : await this.pool.query(`${baseSql} ORDER BY br.created_at DESC`);
    return res.rows.map(mapBudgetRequest);
  }

  async resolveBudgetRequest(input: {
    readonly id: string;
    readonly status: "approved" | "denied";
    readonly reviewedBy: string;
    readonly grantTokens?: number;
  }): Promise<BudgetRequestRecord | null> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existingRes = await client.query(
        `SELECT br.*, u.email AS user_email, u.name AS user_name, r.name AS role_name
         FROM budget_requests br
         JOIN users u ON u.id = br.user_id
         JOIN roles r ON r.id = u.role_id
         WHERE br.id = $1
         FOR UPDATE`,
        [input.id],
      );
      if (
        existingRes.rows.length === 0 ||
        existingRes.rows[0].status !== "pending"
      ) {
        await client.query("ROLLBACK");
        return null;
      }
      const existing = existingRes.rows[0];
      const now = new Date().toISOString();
      await client.query(
        `UPDATE budget_requests SET status = $1, reviewed_by = $2, reviewed_at = $3 WHERE id = $4`,
        [input.status, input.reviewedBy, now, input.id],
      );

      if (input.status === "approved") {
        const userRes = await client.query(
          `${PG_USER_JOIN_SQL} WHERE u.id = $1`,
          [existing.user_id],
        );
        if (userRes.rows.length > 0) {
          const user = mapUserWithRole(userRes.rows[0]);
          if (user.effectiveTokenLimit !== null) {
            const increment =
              input.grantTokens ?? toNumber(existing.requested_tokens);
            const nextLimit = user.effectiveTokenLimit + Math.max(0, increment);
            await client.query(
              `UPDATE users SET token_limit_override = $1 WHERE id = $2`,
              [nextLimit, user.id],
            );
          }
        }
      }

      await client.query("COMMIT");
      const all = await this.listBudgetRequests();
      return all.find((r) => r.id === input.id) ?? null;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async insertRequestLogsBatch(
    logs: readonly RequestLogRecord[],
  ): Promise<void> {
    if (logs.length === 0) {
      return;
    }
    for (let i = 0; i < logs.length; i += 50) {
      const chunk = logs.slice(i, i + 50);
      const valuePlaceholders: string[] = [];
      const params: unknown[] = [];
      let p = 1;

      for (const l of chunk) {
        const rowPlaceholders: string[] = [];
        for (let c = 0; c < 23; c++) {
          rowPlaceholders.push(`$${p++}`);
        }
        valuePlaceholders.push(`(${rowPlaceholders.join(", ")})`);
        params.push(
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
          l.cacheHit,
          l.failoverFrom,
          l.retryCount,
          l.stream,
          l.errorMessage,
          l.createdAt,
        );
      }

      await this.pool.query(
        `INSERT INTO request_logs (
          id, request_id, trace_id, user_id, user_email, role_name, virtual_key_id,
          provider, model, status_code, prompt_tokens, completion_tokens, total_tokens,
          cost_usd, latency_ms, gateway_overhead_ms, ttft_ms, cache_hit, failover_from,
          retry_count, stream, error_message, created_at
        ) VALUES ${valuePlaceholders.join(", ")}`,
        params,
      );
    }
  }

  async queryLogs(filter: LogQueryFilter): Promise<{
    readonly items: RequestLogRecord[];
    readonly total: number;
  }> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    let p = 1;

    if (filter.userId) {
      clauses.push(`user_id = $${p++}`);
      params.push(filter.userId);
    }
    if (filter.provider) {
      clauses.push(`provider = $${p++}`);
      params.push(filter.provider);
    }
    if (filter.model) {
      clauses.push(`model = $${p++}`);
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
        `(user_email ILIKE $${p} OR model ILIKE $${p} OR trace_id ILIKE $${p} OR error_message ILIKE $${p})`,
      );
      params.push(`%${filter.search}%`);
      p++;
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
    const offset = Math.max(0, filter.offset ?? 0);

    const countRes = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM request_logs ${where}`,
      params,
    );
    const total = toNumber(countRes.rows[0]?.count, 0);

    const rowsRes = await this.pool.query(
      `SELECT * FROM request_logs ${where} ORDER BY created_at DESC LIMIT $${p++} OFFSET $${p++}`,
      [...params, limit, offset],
    );

    return {
      items: rowsRes.rows.map(mapRequestLog),
      total,
    };
  }

  async getAnalyticsSummary(): Promise<AnalyticsSummary> {
    const totalsRes = await this.pool.query<{
      total_requests: string;
      total_tokens: string;
      prompt_tokens: string;
      completion_tokens: string;
      total_cost_usd: string;
      error_count: string;
      cache_hit_count: string;
      avg_latency_ms: string;
      avg_overhead_ms: string;
    }>(
      `SELECT
         COUNT(*) AS total_requests,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
         COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
         COALESCE(SUM(cost_usd), 0.0) AS total_cost_usd,
         COALESCE(SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END), 0) AS error_count,
         COALESCE(SUM(CASE WHEN cache_hit THEN 1 ELSE 0 END), 0) AS cache_hit_count,
         COALESCE(AVG(latency_ms), 0) AS avg_latency_ms,
         COALESCE(AVG(gateway_overhead_ms), 0) AS avg_overhead_ms
       FROM request_logs`,
    );
    const totals = totalsRes.rows[0];

    const activeUsersRes = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM users WHERE status = 'active'`,
    );

    const byProviderRes = await this.pool.query<{
      provider: string;
      requests: string;
      totalTokens: string;
      totalCostUsd: string;
      errorCount: string;
    }>(
      `SELECT
         provider,
         COUNT(*) AS requests,
         COALESCE(SUM(total_tokens), 0) AS "totalTokens",
         COALESCE(SUM(cost_usd), 0.0) AS "totalCostUsd",
         COALESCE(SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END), 0) AS "errorCount"
       FROM request_logs
       GROUP BY provider
       ORDER BY requests DESC`,
    );

    const byDayRes = await this.pool.query<{
      day: string;
      requests: string;
      totalTokens: string;
      totalCostUsd: string;
    }>(
      `SELECT
         SUBSTRING(created_at::text, 1, 10) AS day,
         COUNT(*) AS requests,
         COALESCE(SUM(total_tokens), 0) AS "totalTokens",
         COALESCE(SUM(cost_usd), 0.0) AS "totalCostUsd"
       FROM request_logs
       GROUP BY SUBSTRING(created_at::text, 1, 10)
       ORDER BY day DESC
       LIMIT 14`,
    );

    const userCostsRes = await this.pool.query<{
      user_id: string;
      total_cost: string;
    }>(
      `SELECT user_id, COALESCE(SUM(cost_usd), 0.0) AS total_cost FROM request_logs GROUP BY user_id`,
    );
    const userCostMap = new Map(
      userCostsRes.rows.map((u) => [u.user_id, toNumber(u.total_cost, 0)]),
    );

    const allUsers = await this.listUsers();
    const topUsers = allUsers.map((u) => ({
      userId: u.id,
      email: u.email,
      name: u.name,
      roleName: u.roleName,
      tokensUsed: u.tokensUsed,
      totalCostUsd: Math.round((userCostMap.get(u.id) ?? 0) * 1000) / 1000,
      effectiveTokenLimit: u.effectiveTokenLimit,
    }));

    return {
      totalRequests: toNumber(totals?.total_requests, 0),
      totalTokens: toNumber(totals?.total_tokens, 0),
      promptTokens: toNumber(totals?.prompt_tokens, 0),
      completionTokens: toNumber(totals?.completion_tokens, 0),
      totalCostUsd:
        Math.round(toNumber(totals?.total_cost_usd, 0) * 1000) / 1000,
      errorCount: toNumber(totals?.error_count, 0),
      cacheHitCount: toNumber(totals?.cache_hit_count, 0),
      avgLatencyMs: Math.round(toNumber(totals?.avg_latency_ms, 0) * 100) / 100,
      avgGatewayOverheadMs:
        Math.round(toNumber(totals?.avg_overhead_ms, 0) * 100) / 100,
      activeUsers: toNumber(activeUsersRes.rows[0]?.count, 0),
      byProvider: byProviderRes.rows.map((r) => ({
        provider: r.provider,
        requests: toNumber(r.requests),
        totalTokens: toNumber(r.totalTokens),
        totalCostUsd: Math.round(toNumber(r.totalCostUsd, 0) * 1000) / 1000,
        errorCount: toNumber(r.errorCount),
      })),
      byDay: byDayRes.rows
        .map((r) => ({
          day: r.day,
          requests: toNumber(r.requests),
          totalTokens: toNumber(r.totalTokens),
          totalCostUsd: Math.round(toNumber(r.totalCostUsd, 0) * 1000) / 1000,
        }))
        .reverse(),
      topUsers,
    };
  }

  async getSmtpSettings(): Promise<SmtpSettings | null> {
    const res = await this.pool.query<{ value_json: string }>(
      `SELECT value_json FROM gateway_settings WHERE key = 'smtp'`,
    );
    if (res.rows.length === 0) {
      return null;
    }
    try {
      return JSON.parse(res.rows[0]!.value_json) as SmtpSettings;
    } catch {
      return null;
    }
  }

  async saveSmtpSettings(settings: SmtpSettings): Promise<void> {
    await this.pool.query(
      `INSERT INTO gateway_settings (key, value_json, updated_at)
       VALUES ('smtp', $1, $2)
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(settings), new Date().toISOString()],
    );
  }

  async getGuardrailsSettings(): Promise<GuardrailsSettings | null> {
    const res = await this.pool.query<{ value_json: string }>(
      `SELECT value_json FROM gateway_settings WHERE key = 'guardrails'`,
    );
    if (res.rows.length === 0) {
      return null;
    }
    try {
      return JSON.parse(res.rows[0]!.value_json) as GuardrailsSettings;
    } catch {
      return null;
    }
  }

  async saveGuardrailsSettings(settings: GuardrailsSettings): Promise<void> {
    await this.pool.query(
      `INSERT INTO gateway_settings (key, value_json, updated_at)
       VALUES ('guardrails', $1, $2)
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(settings), new Date().toISOString()],
    );
  }
}
