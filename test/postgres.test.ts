import { describe, expect, it } from "bun:test";
import type pg from "pg";
import { PostgresGatewayStore } from "../src/db/postgres-client.js";
import { POSTGRES_SCHEMA_SQL } from "../src/db/postgres-schema.js";

describe("PostgreSQL storage adapter and migrations", () => {
  it("contains valid DDL statements for all core tables and indexes", () => {
    expect(POSTGRES_SCHEMA_SQL).toContain("CREATE TABLE IF NOT EXISTS roles");
    expect(POSTGRES_SCHEMA_SQL).toContain("CREATE TABLE IF NOT EXISTS users");
    expect(POSTGRES_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS sessions",
    );
    expect(POSTGRES_SCHEMA_SQL).toContain("CREATE TABLE IF NOT EXISTS invites");
    expect(POSTGRES_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS provider_configs",
    );
    expect(POSTGRES_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS virtual_keys",
    );
    expect(POSTGRES_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS budget_requests",
    );
    expect(POSTGRES_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS request_logs",
    );
    expect(POSTGRES_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS gateway_settings",
    );
    expect(POSTGRES_SCHEMA_SQL).toContain("idx_request_logs_created");
    expect(POSTGRES_SCHEMA_SQL).toContain("idx_virtual_keys_user");
  });

  it("instantiates PostgresGatewayStore and maps queries against pool", async () => {
    const executedQueries: Array<{
      sql: string;
      params?: unknown[] | undefined;
    }> = [];

    // Mock Pool implementing the subset of pg.Pool used by PostgresGatewayStore
    const mockPool = {
      query: async (sqlOrConfig: unknown, values?: unknown[]) => {
        const sql =
          typeof sqlOrConfig === "string"
            ? sqlOrConfig
            : (sqlOrConfig as { text: string }).text;
        executedQueries.push({ sql, params: values });

        if (sql.includes("COUNT(*) AS count FROM users")) {
          return { rows: [{ count: "3" }] };
        }
        if (sql.includes("COUNT(*) AS count FROM roles")) {
          return { rows: [{ count: "3" }] };
        }
        if (sql.includes("COUNT(*) AS count FROM provider_configs")) {
          return { rows: [{ count: "7" }] };
        }
        if (sql.includes("SELECT * FROM roles WHERE id = $1")) {
          return {
            rows: [
              {
                id: "role-admin",
                name: "admin",
                default_token_limit: null,
                budget_window: "unlimited",
                allowed_models_json: '["*"]',
                rate_limit_rpm: 1000,
                created_at: new Date("2026-01-01T00:00:00Z"),
              },
            ],
          };
        }
        if (sql.includes("SELECT * FROM virtual_keys WHERE key_hash = $1")) {
          return {
            rows: [
              {
                id: "vk-1",
                user_id: "usr-1",
                name: "test-key",
                key_prefix: "sk-bf-test",
                key_hash: values?.[0],
                enabled: true,
                allowed_models_json: null,
                rate_limit_rpm: 60,
                last_used_at: null,
                created_at: new Date("2026-01-01T00:00:00Z"),
              },
            ],
          };
        }
        if (sql.includes("WHERE u.id = $1")) {
          return {
            rows: [
              {
                id: "usr-1",
                email: "engineer@company.com",
                name: "Engineer",
                password_hash: "hash",
                role_id: "role-engineer",
                is_admin: false,
                status: "active",
                token_limit_override: null,
                tokens_used: "1500",
                tokens_reserved: "0",
                window_started_at: new Date("2026-01-01T00:00:00Z"),
                created_at: new Date("2026-01-01T00:00:00Z"),
                role_name: "engineer",
                default_token_limit: "500000",
                budget_window: "monthly",
                allowed_models_json: '["*"]',
                rate_limit_rpm: 120,
              },
            ],
          };
        }
        return { rows: [] };
      },
      connect: async () => ({
        query: async (sql: string, params?: unknown[]) => {
          executedQueries.push({ sql, params });
          if (sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: "usr-1",
                  email: "engineer@company.com",
                  name: "Engineer",
                  password_hash: "hash",
                  role_id: "role-engineer",
                  is_admin: false,
                  status: "active",
                  token_limit_override: null,
                  tokens_used: "1000",
                  tokens_reserved: "0",
                  window_started_at: new Date("2026-01-01T00:00:00Z"),
                  created_at: new Date("2026-01-01T00:00:00Z"),
                  role_name: "engineer",
                  default_token_limit: "50000",
                  budget_window: "monthly",
                  allowed_models_json: '["*"]',
                  rate_limit_rpm: 120,
                },
              ],
            };
          }
          return { rows: [] };
        },
        release: () => {},
      }),
      end: async () => {},
    };

    const store = new PostgresGatewayStore(mockPool as unknown as pg.Pool);
    const count = await store.countUsers();
    expect(count).toBe(3);

    const role = await store.getRoleById("role-admin");
    expect(role?.name).toBe("admin");
    expect(role?.budgetWindow).toBe("unlimited");

    const keyCtx = await store.lookupVirtualKeyContext("some-hash");
    expect(keyCtx).not.toBeNull();
    expect(keyCtx?.virtualKey.name).toBe("test-key");
    expect(keyCtx?.user.email).toBe("engineer@company.com");
    expect(keyCtx?.user.effectiveTokenLimit).toBe(500000);

    const reservation = await store.reserveTokens("usr-1", 500);
    expect(reservation.remaining).toBe(49500);

    await store.close();
  });
});
