import type { FastifyInstance } from "fastify";
import type { GatewayStore } from "../db/client.js";
import {
  generateOpaqueToken,
  generateVirtualKey,
  hashPassword,
  hashToken,
  verifyPassword,
} from "../security/crypto.js";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  authenticateSession,
  sanitizeUser,
  setSessionCookie,
} from "./auth-helpers.js";

export function registerAuthRoutes(
  app: FastifyInstance,
  store: GatewayStore,
): void {
  app.get("/api/auth/status", async (request) => {
    const initialized = (await store.countUsers()) > 0;
    const user = await authenticateSession(request, store);
    return {
      initialized,
      user: user ? sanitizeUser(user) : null,
    };
  });

  app.post("/api/auth/setup", async (request, reply) => {
    if ((await store.countUsers()) > 0) {
      return reply.code(409).send({ error: "Gateway already initialized" });
    }
    const body = request.body as {
      email?: string;
      name?: string;
      password?: string;
    } | null;

    const email = body?.email?.trim().toLowerCase() ?? "";
    const name = body?.name?.trim() ?? "";
    const password = body?.password ?? "";

    if (!email.includes("@") || name.length < 2 || password.length < 6) {
      return reply.code(400).send({
        error:
          "Valid email, name (>=2 chars), and password (>=6 chars) required",
      });
    }

    const adminRole = await store.getRoleByName("admin");
    if (!adminRole) {
      return reply.code(500).send({ error: "Admin role missing" });
    }

    const user = await store.createUser({
      email,
      name,
      passwordHash: hashPassword(password),
      roleId: adminRole.id,
      isAdmin: true,
    });

    const initialKey = generateVirtualKey();
    await store.createVirtualKey({
      userId: user.id,
      name: "admin-default",
      keyPrefix: initialKey.prefix,
      keyHash: initialKey.hash,
    });

    const rawSession = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    await store.createSession(hashToken(rawSession), user.id, expiresAt);
    setSessionCookie(reply, rawSession);

    return reply.code(201).send({
      user: sanitizeUser(user),
      initialVirtualKey: initialKey.rawKey,
    });
  });

  app.post("/api/auth/login", async (request, reply) => {
    const body = request.body as { email?: string; password?: string } | null;
    const email = body?.email?.trim().toLowerCase() ?? "";
    const password = body?.password ?? "";

    const user = await store.getUserByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return reply.code(401).send({ error: "Invalid email or password" });
    }
    if (user.status !== "active") {
      return reply.code(403).send({ error: "Account is disabled" });
    }

    const rawSession = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    await store.createSession(hashToken(rawSession), user.id, expiresAt);
    setSessionCookie(reply, rawSession);

    return { user: sanitizeUser(user) };
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const cookieVal = request.cookies?.[SESSION_COOKIE_NAME];
    if (cookieVal) {
      await store.deleteSession(hashToken(cookieVal));
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async (request, reply) => {
    const user = await authenticateSession(request, store);
    if (!user) {
      return reply.code(401).send({ error: "Not authenticated" });
    }
    return { user: sanitizeUser(user) };
  });

  app.get<{ Params: { token: string } }>(
    "/api/auth/invite/:token",
    async (request, reply) => {
      const invite = await store.getInviteByTokenHash(
        hashToken(request.params.token),
      );
      if (!invite) {
        return reply.code(404).send({ error: "Invite not found" });
      }
      const expired = new Date(invite.expiresAt).getTime() <= Date.now();
      const usable =
        !expired &&
        invite.deliveryStatus !== "accepted" &&
        invite.deliveryStatus !== "revoked";
      const role = await store.getRoleById(invite.roleId);
      return {
        email: invite.email,
        name: invite.name,
        roleName: invite.roleName,
        defaultTokenLimit: role?.defaultTokenLimit ?? null,
        budgetWindow: role?.budgetWindow ?? "monthly",
        expiresAt: invite.expiresAt,
        usable,
        status: expired ? "expired" : invite.deliveryStatus,
      };
    },
  );

  app.post("/api/auth/accept-invite", async (request, reply) => {
    const body = request.body as {
      token?: string;
      name?: string;
      password?: string;
    } | null;
    const rawToken = body?.token?.trim() ?? "";
    const password = body?.password ?? "";
    if (!rawToken || password.length < 6) {
      return reply.code(400).send({
        error: "Valid invite token and password (>=6 chars) required",
      });
    }

    const invite = await store.getInviteByTokenHash(hashToken(rawToken));
    if (!invite) {
      return reply.code(404).send({ error: "Invite not found" });
    }
    if (
      invite.deliveryStatus === "accepted" ||
      invite.deliveryStatus === "revoked" ||
      new Date(invite.expiresAt).getTime() <= Date.now()
    ) {
      return reply.code(400).send({ error: "Invite is no longer active" });
    }
    if (await store.getUserByEmail(invite.email)) {
      return reply
        .code(409)
        .send({ error: "Account already exists for this email" });
    }

    const user = await store.createUser({
      email: invite.email,
      name: body?.name?.trim() || invite.name,
      passwordHash: hashPassword(password),
      roleId: invite.roleId,
      isAdmin: invite.roleName === "admin",
    });
    await store.markInviteAccepted(invite.id);

    const initialKey = generateVirtualKey();
    await store.createVirtualKey({
      userId: user.id,
      name: "default-employee-key",
      keyPrefix: initialKey.prefix,
      keyHash: initialKey.hash,
    });

    const rawSession = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    await store.createSession(hashToken(rawSession), user.id, expiresAt);
    setSessionCookie(reply, rawSession);

    return reply.code(201).send({
      user: sanitizeUser(user),
      initialVirtualKey: initialKey.rawKey,
    });
  });
}
