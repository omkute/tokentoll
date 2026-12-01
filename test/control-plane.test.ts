import { describe, expect, test } from "bun:test";
import { createGatewayApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) {
    throw new Error("Missing set-cookie header");
  }
  return first.split(";")[0]!;
}

describe("control plane APIs & RBAC", () => {
  test("supports full Admin setup, encrypted providers, email invite onboarding, RBAC, and benchmark", async () => {
    const config = loadConfig({ DATABASE_PATH: ":memory:" });
    const ctx = await createGatewayApp({ config });

    try {
      // 1. Initial status uninitialized
      const statusBefore = await ctx.app.inject({
        method: "GET",
        url: "/api/auth/status",
      });
      expect(statusBefore.statusCode).toBe(200);
      expect(
        (statusBefore.json() as { initialized: boolean }).initialized,
      ).toBe(false);

      // 2. Setup first Admin
      const setupRes = await ctx.app.inject({
        method: "POST",
        url: "/api/auth/setup",
        payload: {
          email: "admin@tokentoll.dev",
          name: "Root Admin",
          password: "admin-password-1",
        },
      });
      expect(setupRes.statusCode).toBe(201);
      const adminCookie = extractCookie(setupRes.headers["set-cookie"]);
      const setupBody = setupRes.json() as { initialVirtualKey: string };
      expect(setupBody.initialVirtualKey.startsWith("sk-bf-")).toBe(true);

      // Second setup blocked
      const setupAgain = await ctx.app.inject({
        method: "POST",
        url: "/api/auth/setup",
        payload: {
          email: "other@tokentoll.dev",
          name: "Other",
          password: "password-123",
        },
      });
      expect(setupAgain.statusCode).toBe(409);

      // 3. Configure OpenAI provider key -> secret masked in GET
      const putProv = await ctx.app.inject({
        method: "PUT",
        url: "/api/admin/providers/openai",
        headers: { cookie: adminCookie },
        payload: {
          apiKey: "sk-proj-very-secret-9876",
          enabled: true,
          priority: 1,
          models: ["gpt-4o", "gpt-4o-mini"],
        },
      });
      expect(putProv.statusCode).toBe(200);

      const listProv = await ctx.app.inject({
        method: "GET",
        url: "/api/admin/providers",
        headers: { cookie: adminCookie },
      });
      expect(listProv.statusCode).toBe(200);
      expect(listProv.body).not.toContain("sk-proj-very-secret-9876");
      expect(listProv.body).toContain("9876");

      // 4. Invite an employee via email -> Dev Outbox link returned
      const rolesRes = await ctx.app.inject({
        method: "GET",
        url: "/api/admin/roles",
        headers: { cookie: adminCookie },
      });
      const analystRole = (
        rolesRes.json() as { items: Array<{ id: string; name: string }> }
      ).items.find((r) => r.name === "analyst")!;

      const inviteRes = await ctx.app.inject({
        method: "POST",
        url: "/api/admin/invites",
        headers: { cookie: adminCookie },
        payload: {
          email: "maya@tokentoll.dev",
          name: "Maya",
          roleId: analystRole.id,
        },
      });
      expect(inviteRes.statusCode).toBe(201);
      const inviteUrl = (
        inviteRes.json() as { invite: { inviteUrlPreview: string } }
      ).invite.inviteUrlPreview;
      const inviteToken = inviteUrl.split("/").pop()!;

      // 5. Accept invite as Employee
      const acceptRes = await ctx.app.inject({
        method: "POST",
        url: "/api/auth/accept-invite",
        payload: {
          token: inviteToken,
          name: "Maya Patel",
          password: "maya-password-1",
        },
      });
      expect(acceptRes.statusCode).toBe(201);
      const empCookie = extractCookie(acceptRes.headers["set-cookie"]);
      const empKey = (acceptRes.json() as { initialVirtualKey: string })
        .initialVirtualKey;
      expect(empKey.startsWith("sk-bf-")).toBe(true);

      // 6. RBAC: Employee blocked from Admin endpoints
      const forbidden = await ctx.app.inject({
        method: "GET",
        url: "/api/admin/providers",
        headers: { cookie: empCookie },
      });
      expect(forbidden.statusCode).toBe(403);

      // Employee sends a proxy request with their key and checks overview
      const chatRes = await ctx.app.inject({
        method: "POST",
        url: "/v1/chat/completions",
        headers: { authorization: `Bearer ${empKey}` },
        payload: {
          model: "mock/echo-fast",
          messages: [{ role: "user", content: "hi from Maya" }],
        },
      });
      expect(chatRes.statusCode).toBe(200);

      const meOverview = await ctx.app.inject({
        method: "GET",
        url: "/api/me/overview",
        headers: { cookie: empCookie },
      });
      expect(meOverview.statusCode).toBe(200);
      expect(
        (meOverview.json() as { user: { tokensUsed: number } }).user.tokensUsed,
      ).toBeGreaterThan(0);

      // 7. Employee submits budget increase request; Admin approves it
      const reqIncrease = await ctx.app.inject({
        method: "POST",
        url: "/api/me/budget-requests",
        headers: { cookie: empCookie },
        payload: {
          requestedTokens: 100_000,
          reason: "Batch evaluation",
        },
      });
      expect(reqIncrease.statusCode).toBe(201);
      const reqId = (reqIncrease.json() as { request: { id: string } }).request
        .id;

      const approve = await ctx.app.inject({
        method: "POST",
        url: `/api/admin/budget-requests/${reqId}/resolve`,
        headers: { cookie: adminCookie },
        payload: { decision: "approved" },
      });
      expect(approve.statusCode).toBe(200);

      // 8. Admin benchmark runner smoke test
      const bench = await ctx.app.inject({
        method: "POST",
        url: "/api/admin/benchmark",
        headers: { cookie: adminCookie },
        payload: { requests: 50, concurrency: 10, model: "mock/echo-fast" },
      });
      expect(bench.statusCode).toBe(200);
      const benchJson = bench.json() as { okCount: number; rps: number };
      expect(benchJson.okCount).toBe(50);
      expect(benchJson.rps).toBeGreaterThan(0);
    } finally {
      await ctx.app.close();
    }
  });

  test("auto-seeds default admin credentials when SEED_DEFAULT_ADMIN is enabled", async () => {
    const config = loadConfig({
      DATABASE_PATH: ":memory:",
      SEED_DEFAULT_ADMIN: "true",
      DEFAULT_ADMIN_EMAIL: "admin@tokentoll.local",
      DEFAULT_ADMIN_PASSWORD: "admin@tokentoll.local",
    });
    const ctx = await createGatewayApp({ config });

    try {
      const statusRes = await ctx.app.inject({
        method: "GET",
        url: "/api/auth/status",
      });
      expect(statusRes.statusCode).toBe(200);
      expect((statusRes.json() as { initialized: boolean }).initialized).toBe(
        true,
      );

      const loginRes = await ctx.app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: {
          email: "admin@tokentoll.local",
          password: "admin@tokentoll.local",
        },
      });
      expect(loginRes.statusCode).toBe(200);
      const user = (
        loginRes.json() as { user: { email: string; isAdmin: boolean } }
      ).user;
      expect(user.email).toBe("admin@tokentoll.local");
      expect(user.isAdmin).toBe(true);
      expect(loginRes.headers["set-cookie"]).toBeDefined();
    } finally {
      await ctx.app.close();
    }
  });

  test("handles CORS preflight and Origin headers for browser clients", async () => {
    const config = loadConfig({ DATABASE_PATH: ":memory:" });
    const ctx = await createGatewayApp({ config });
    try {
      const preflight = await ctx.app.inject({
        method: "OPTIONS",
        url: "/v1/models",
        headers: {
          origin: "http://localhost:5173",
          "access-control-request-method": "GET",
          "access-control-request-headers": "authorization,content-type",
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe(
        "http://localhost:5173",
      );
      expect(preflight.headers["access-control-allow-headers"]).toBe(
        "authorization,content-type",
      );

      const health = await ctx.app.inject({
        method: "GET",
        url: "/health",
        headers: { origin: "http://localhost:5173" },
      });
      expect(health.statusCode).toBe(200);
      expect(health.headers["access-control-allow-origin"]).toBe(
        "http://localhost:5173",
      );
    } finally {
      await ctx.app.close();
    }
  });
});
