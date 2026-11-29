import type { FastifyInstance } from "fastify";
import type { GatewayStore } from "../db/client.js";
import { generateVirtualKey } from "../security/crypto.js";
import { requireSessionUser, sanitizeUser } from "./auth-helpers.js";

export function registerEmployeeRoutes(
  app: FastifyInstance,
  store: GatewayStore,
): void {
  app.get("/api/me/overview", async (request, reply) => {
    const user = await requireSessionUser(request, reply, store);
    if (!user) {
      return;
    }
    const keys = await store.listVirtualKeys(user.id);
    const recentLogs = await store.queryLogs({ userId: user.id, limit: 20 });
    const budgetRequests = await store.listBudgetRequests(user.id);
    const providers = await store.listProviders();
    const enabledModels = providers
      .filter((p) => p.enabled)
      .flatMap((p) =>
        p.models.map((m) => (m.includes("/") ? m : `${p.provider}/${m}`)),
      );

    return {
      user: sanitizeUser(user),
      virtualKeysCount: keys.length,
      recentLogs: recentLogs.items,
      budgetRequests,
      enabledModels,
    };
  });

  app.get("/api/me/logs", async (request, reply) => {
    const user = await requireSessionUser(request, reply, store);
    if (!user) {
      return;
    }
    const query = request.query as { limit?: string; offset?: string };
    return await store.queryLogs({
      userId: user.id,
      limit: query.limit ? Number(query.limit) : 50,
      offset: query.offset ? Number(query.offset) : 0,
    });
  });

  app.get("/api/me/budget-requests", async (request, reply) => {
    const user = await requireSessionUser(request, reply, store);
    if (!user) {
      return;
    }
    return { items: await store.listBudgetRequests(user.id) };
  });

  app.post("/api/me/budget-requests", async (request, reply) => {
    const user = await requireSessionUser(request, reply, store);
    if (!user) {
      return;
    }
    const body = request.body as {
      requestedTokens?: number;
      reason?: string;
    } | null;
    const requestedTokens = Number(body?.requestedTokens ?? 0);
    const reason = body?.reason?.trim() ?? "";

    if (!Number.isInteger(requestedTokens) || requestedTokens <= 0 || !reason) {
      return reply.code(400).send({
        error: "Positive integer requestedTokens and reason are required",
      });
    }

    const created = await store.createBudgetRequest({
      userId: user.id,
      requestedTokens,
      reason,
    });
    return reply.code(201).send({ request: created });
  });

  app.get("/api/keys", async (request, reply) => {
    const user = await requireSessionUser(request, reply, store);
    if (!user) {
      return;
    }
    const query = request.query as { userId?: string };
    const targetUserId =
      user.isAdmin && query.userId ? query.userId : undefined;
    const items = user.isAdmin
      ? await store.listVirtualKeys(targetUserId)
      : await store.listVirtualKeys(user.id);
    return { items };
  });

  app.post("/api/keys", async (request, reply) => {
    const user = await requireSessionUser(request, reply, store);
    if (!user) {
      return;
    }
    const body = request.body as {
      name?: string;
      userId?: string;
      allowedModels?: string[] | null;
      rateLimitRpm?: number | null;
    } | null;

    const name = body?.name?.trim() || "virtual-key";
    const ownerId = user.isAdmin && body?.userId ? body.userId : user.id;
    const generated = generateVirtualKey();
    const created = await store.createVirtualKey({
      userId: ownerId,
      name,
      keyPrefix: generated.prefix,
      keyHash: generated.hash,
      allowedModels: body?.allowedModels ?? null,
      rateLimitRpm: body?.rateLimitRpm ?? null,
    });
    return reply.code(201).send({
      key: created,
      rawKey: generated.rawKey,
    });
  });

  app.patch<{ Params: { id: string } }>(
    "/api/keys/:id",
    async (request, reply) => {
      const user = await requireSessionUser(request, reply, store);
      if (!user) {
        return;
      }
      const existing = await store.getVirtualKeyById(request.params.id);
      if (!existing) {
        return reply.code(404).send({ error: "Virtual key not found" });
      }
      if (!user.isAdmin && existing.userId !== user.id) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      const body = request.body as {
        enabled?: boolean;
        name?: string;
        allowedModels?: string[] | null;
        rateLimitRpm?: number | null;
      } | null;

      const updated = await store.updateVirtualKey(existing.id, {
        ...(body?.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body?.name !== undefined ? { name: body.name } : {}),
        ...(body?.allowedModels !== undefined
          ? { allowedModels: body.allowedModels }
          : {}),
        ...(body?.rateLimitRpm !== undefined
          ? { rateLimitRpm: body.rateLimitRpm }
          : {}),
      });
      return { key: updated };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/keys/:id",
    async (request, reply) => {
      const user = await requireSessionUser(request, reply, store);
      if (!user) {
        return;
      }
      const existing = await store.getVirtualKeyById(request.params.id);
      if (!existing) {
        return reply.code(404).send({ error: "Virtual key not found" });
      }
      if (!user.isAdmin && existing.userId !== user.id) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      await store.deleteVirtualKey(existing.id);
      return { ok: true };
    },
  );
}
