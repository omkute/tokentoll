import { describe, expect, test } from "bun:test";
import {
  BudgetExceededError,
  SqliteGatewayStore,
  shouldResetWindow,
} from "../src/db/client.js";
import { hashPassword } from "../src/security/crypto.js";

describe("db/budget-service", () => {
  test("enforces atomic token reservations and reconciles actual usage", () => {
    const store = new SqliteGatewayStore(":memory:");
    try {
      const analystRole = store.getRoleByName("analyst")!;
      store.updateRole(analystRole.id, {
        defaultTokenLimit: 1_000,
        budgetWindow: "monthly",
      });

      const user = store.createUser({
        email: "alice@acme.dev",
        name: "Alice",
        passwordHash: hashPassword("password123"),
        roleId: analystRole.id,
        isAdmin: false,
      });

      const first = store.reserveTokens(user.id, 600);
      expect(first.remaining).toBe(400);

      expect(() => store.reserveTokens(user.id, 500)).toThrow(
        BudgetExceededError,
      );

      store.reconcileTokens(user.id, 600, 350);
      const updated = store.getUserById(user.id)!;
      expect(updated.tokensUsed).toBe(350);
      expect(updated.tokensReserved).toBe(0);

      const second = store.reserveTokens(user.id, 650);
      expect(second.remaining).toBe(0);
    } finally {
      store.close();
    }
  });

  test("resets usage when budget window rolls over", () => {
    const store = new SqliteGatewayStore(":memory:");
    try {
      const role = store.createRole({
        name: "daily-intern",
        defaultTokenLimit: 500,
        budgetWindow: "daily",
        allowedModels: ["mock/*"],
        rateLimitRpm: 30,
      });
      const user = store.createUser({
        email: "bob@acme.dev",
        name: "Bob",
        passwordHash: hashPassword("password123"),
        roleId: role.id,
        isAdmin: false,
      });

      const day1 = new Date("2026-11-29T10:00:00.000Z");
      const day2 = new Date("2026-11-30T01:00:00.000Z");

      store.reserveTokens(user.id, 450, day1);
      store.reconcileTokens(user.id, 450, 450);

      expect(() => store.reserveTokens(user.id, 100, day1)).toThrow(
        BudgetExceededError,
      );

      const nextDayRes = store.reserveTokens(user.id, 200, day2);
      expect(nextDayRes.remaining).toBe(300);
      expect(shouldResetWindow("daily", day1.toISOString(), day2)).toBe(true);
    } finally {
      store.close();
    }
  });

  test("approving budget request increases user token limit override", () => {
    const store = new SqliteGatewayStore(":memory:");
    try {
      const adminRole = store.getRoleByName("admin")!;
      const analystRole = store.getRoleByName("analyst")!;
      const admin = store.createUser({
        email: "admin@acme.dev",
        name: "Admin",
        passwordHash: hashPassword("admin123"),
        roleId: adminRole.id,
        isAdmin: true,
      });
      const emp = store.createUser({
        email: "emp@acme.dev",
        name: "Emp",
        passwordHash: hashPassword("emp123"),
        roleId: analystRole.id,
        isAdmin: false,
      });

      const req = store.createBudgetRequest({
        userId: emp.id,
        requestedTokens: 50_000,
        reason: "Running evaluation suite",
      });
      expect(req.status).toBe("pending");

      const resolved = store.resolveBudgetRequest({
        id: req.id,
        status: "approved",
        reviewedBy: admin.id,
      });
      expect(resolved?.status).toBe("approved");

      const after = store.getUserById(emp.id)!;
      expect(after.effectiveTokenLimit).toBe(250_000);
    } finally {
      store.close();
    }
  });
});
