import type { FastifyReply, FastifyRequest } from "fastify";
import type { GatewayStore } from "../db/client.js";
import type {
  InviteRecord,
  ProviderConfigRecord,
  UserWithRole,
} from "../db/types.js";
import { hashToken } from "../security/crypto.js";

export const SESSION_COOKIE_NAME = "tokentoll_session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SanitizedUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly roleId: string;
  readonly roleName: string;
  readonly isAdmin: boolean;
  readonly status: string;
  readonly tokenLimitOverride: number | null;
  readonly effectiveTokenLimit: number | null;
  readonly tokensUsed: number;
  readonly tokensReserved: number;
  readonly budgetWindow: string;
  readonly allowedModels: readonly string[];
  readonly rateLimitRpm: number;
  readonly windowStartedAt: string;
  readonly createdAt: string;
}

export function sanitizeUser(user: UserWithRole): SanitizedUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    roleId: user.roleId,
    roleName: user.roleName,
    isAdmin: user.isAdmin,
    status: user.status,
    tokenLimitOverride: user.tokenLimitOverride,
    effectiveTokenLimit: user.effectiveTokenLimit,
    tokensUsed: user.tokensUsed,
    tokensReserved: user.tokensReserved,
    budgetWindow: user.budgetWindow,
    allowedModels: user.allowedModels,
    rateLimitRpm: user.rateLimitRpm,
    windowStartedAt: user.windowStartedAt,
    createdAt: user.createdAt,
  };
}

export function sanitizeProvider(provider: ProviderConfigRecord) {
  return {
    id: provider.id,
    provider: provider.provider,
    displayName: provider.displayName,
    hasApiKey: provider.encryptedApiKey !== null,
    keyLast4: provider.keyLast4,
    baseUrl: provider.baseUrl,
    enabled: provider.enabled,
    priority: provider.priority,
    models: provider.models,
    lastTestStatus: provider.lastTestStatus,
    lastTestedAt: provider.lastTestedAt,
    updatedAt: provider.updatedAt,
  };
}

export function sanitizeInvite(invite: InviteRecord) {
  return {
    id: invite.id,
    email: invite.email,
    name: invite.name,
    roleId: invite.roleId,
    roleName: invite.roleName,
    inviteUrlPreview: invite.inviteUrlPreview,
    deliveryStatus: invite.deliveryStatus,
    expiresAt: invite.expiresAt,
    acceptedAt: invite.acceptedAt,
    createdAt: invite.createdAt,
  };
}

export async function authenticateSession(
  request: FastifyRequest,
  store: GatewayStore,
): Promise<UserWithRole | null> {
  const cookieVal = request.cookies?.[SESSION_COOKIE_NAME];
  if (!cookieVal) {
    return null;
  }
  const user = await store.getUserBySessionId(hashToken(cookieVal));
  if (!user || user.status !== "active") {
    return null;
  }
  return user;
}

export async function requireSessionUser(
  request: FastifyRequest,
  reply: FastifyReply,
  store: GatewayStore,
): Promise<UserWithRole | null> {
  const user = await authenticateSession(request, store);
  if (!user) {
    void reply.code(401).send({ error: "Authentication required" });
    return null;
  }
  return user;
}

export async function requireAdminUser(
  request: FastifyRequest,
  reply: FastifyReply,
  store: GatewayStore,
): Promise<UserWithRole | null> {
  const user = await requireSessionUser(request, reply, store);
  if (!user) {
    return null;
  }
  if (!user.isAdmin) {
    void reply.code(403).send({ error: "Admin role required" });
    return null;
  }
  return user;
}

export function setSessionCookie(
  reply: FastifyReply,
  rawSessionToken: string,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, rawSessionToken, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}
