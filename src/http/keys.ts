import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  MAX_ROLES_PER_KEY,
  PERMISSION_KEYS_MANAGE,
  type CreateVirtualKeyInput,
  type TenantRegistry,
} from "../domain/tenant-identity.js";
import { normalizeProxyError, ProxyError } from "./proxy-errors.js";

export const KEYS_BODY_LIMIT = 4_096;
const CREATE_KEY_REQUEST_KEYS = new Set(["roles", "id", "teamId"]);
const IDENTIFIER_PATTERN = /^[a-z0-9-]{1,32}$/;
const JSON_CONTENT_TYPE_PATTERN =
  /^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?\s*$/i;

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function isIdentityEncoding(encoding: string | string[] | undefined): boolean {
  return (
    encoding === undefined ||
    (typeof encoding === "string" &&
      encoding.trim().toLowerCase() === "identity")
  );
}

function isJsonContentType(
  contentType: string | string[] | undefined,
): boolean {
  return (
    typeof contentType === "string" &&
    JSON_CONTENT_TYPE_PATTERN.test(contentType.trim())
  );
}

export function parseCreateKeyRequest(
  tenantId: string,
  input: unknown,
): CreateVirtualKeyInput {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !CREATE_KEY_REQUEST_KEYS.has(key)) ||
    !Array.isArray(input.roles) ||
    input.roles.length < 1 ||
    input.roles.length > MAX_ROLES_PER_KEY
  ) {
    throw new ProxyError("invalid_request");
  }

  const roles: string[] = [];
  const seenRoles = new Set<string>();
  for (const role of input.roles) {
    if (
      typeof role !== "string" ||
      !IDENTIFIER_PATTERN.test(role) ||
      seenRoles.has(role)
    ) {
      throw new ProxyError("invalid_request");
    }
    seenRoles.add(role);
    roles.push(role);
  }

  let id: string | undefined;
  if (Object.hasOwn(input, "id")) {
    if (typeof input.id !== "string" || !IDENTIFIER_PATTERN.test(input.id)) {
      throw new ProxyError("invalid_request");
    }
    id = input.id;
  }

  let teamId: string | null | undefined;
  if (Object.hasOwn(input, "teamId")) {
    if (input.teamId === null) {
      teamId = null;
    } else if (
      typeof input.teamId !== "string" ||
      !IDENTIFIER_PATTERN.test(input.teamId)
    ) {
      throw new ProxyError("invalid_request");
    } else {
      teamId = input.teamId;
    }
  }

  return Object.freeze({
    tenantId,
    roles: Object.freeze(roles),
    ...(id !== undefined ? { id } : {}),
    ...(teamId !== undefined ? { teamId } : {}),
  });
}

export function parseEmptyKeyLifecycleBody(input: unknown): void {
  if (input === undefined) return;
  if (!isRecord(input) || Object.keys(input).length > 0) {
    throw new ProxyError("invalid_request");
  }
}

function authenticateAndAuthorizeKeyAdmin(
  request: FastifyRequest,
  tenantRegistry: TenantRegistry,
): void {
  const authorization = request.headers.authorization;
  const tenantContext = tenantRegistry.authenticate(
    typeof authorization === "string" ? authorization : undefined,
  );
  if (tenantContext === undefined) {
    throw new ProxyError("invalid_api_key");
  }
  request.tenantContext = tenantContext;

  const decision = tenantRegistry.authorize(
    tenantContext,
    PERMISSION_KEYS_MANAGE,
  );
  request.authorizationDecision = decision;
  if (!decision.allowed) {
    throw new ProxyError("permission_denied");
  }

  if (!tenantRegistry.durable) {
    throw new ProxyError("key_lifecycle_unavailable");
  }
}

function validateOptionalBodyMediaType(request: FastifyRequest): void {
  const contentType = request.headers["content-type"];
  const encoding = request.headers["content-encoding"];
  if (!isIdentityEncoding(encoding)) {
    throw new ProxyError("unsupported_media_type");
  }

  const contentLength = request.headers["content-length"];
  const transferEncoding = request.headers["transfer-encoding"];
  const hasEmptyBody =
    contentLength === "0" ||
    (contentLength === undefined && transferEncoding === undefined);

  if (contentType !== undefined) {
    if (!isJsonContentType(contentType)) {
      throw new ProxyError("unsupported_media_type");
    }
    if (hasEmptyBody) {
      delete request.headers["content-type"];
    }
    return;
  }

  if (!hasEmptyBody) {
    throw new ProxyError("unsupported_media_type");
  }
}

export function registerKeys(
  app: FastifyInstance,
  tenantRegistry: TenantRegistry,
): void {
  app.register(async (keys) => {
    keys.addHook("preClose", async () => {
      await tenantRegistry.close?.();
    });

    keys.setErrorHandler((error, _request, reply) => {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : undefined;
      const failure =
        code === "FST_ERR_CTP_BODY_TOO_LARGE"
          ? new ProxyError("request_too_large")
          : code === "FST_ERR_CTP_INVALID_MEDIA_TYPE"
            ? new ProxyError("unsupported_media_type")
            : code === "FST_ERR_CTP_EMPTY_JSON_BODY" ||
                code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
                code === "FST_ERR_CTP_INVALID_CONTENT_LENGTH"
              ? new ProxyError("invalid_request")
              : normalizeProxyError(error);
      return reply.code(failure.statusCode).send(failure.body);
    });

    keys.post(
      "/v1/keys",
      {
        bodyLimit: KEYS_BODY_LIMIT,
        onRequest: async (request) => {
          authenticateAndAuthorizeKeyAdmin(request, tenantRegistry);

          const contentType = request.headers["content-type"];
          const encoding = request.headers["content-encoding"];
          if (
            !isJsonContentType(contentType) ||
            !isIdentityEncoding(encoding)
          ) {
            throw new ProxyError("unsupported_media_type");
          }
        },
      },
      async (request, reply) => {
        if (request.tenantContext === null) {
          throw new ProxyError("internal_error");
        }
        const parsed = parseCreateKeyRequest(
          request.tenantContext.tenantId,
          request.body,
        );
        const created = await tenantRegistry.createKey(parsed);
        return reply
          .header("cache-control", "no-store")
          .header("pragma", "no-cache")
          .code(201)
          .send(created);
      },
    );

    keys.post<{ Params: { keyId: string } }>(
      "/v1/keys/:keyId/rotate",
      {
        bodyLimit: KEYS_BODY_LIMIT,
        onRequest: async (request) => {
          authenticateAndAuthorizeKeyAdmin(request, tenantRegistry);
          validateOptionalBodyMediaType(request);
        },
      },
      async (request, reply) => {
        if (request.tenantContext === null) {
          throw new ProxyError("internal_error");
        }
        parseEmptyKeyLifecycleBody(request.body);
        const { keyId } = request.params;
        if (!IDENTIFIER_PATTERN.test(keyId)) {
          throw new ProxyError("invalid_request");
        }
        const rotated = await tenantRegistry.rotateKey({
          tenantId: request.tenantContext.tenantId,
          keyId,
        });
        return reply
          .header("cache-control", "no-store")
          .header("pragma", "no-cache")
          .code(200)
          .send(rotated);
      },
    );

    keys.post<{ Params: { keyId: string } }>(
      "/v1/keys/:keyId/revoke",
      {
        bodyLimit: KEYS_BODY_LIMIT,
        onRequest: async (request) => {
          authenticateAndAuthorizeKeyAdmin(request, tenantRegistry);
          validateOptionalBodyMediaType(request);
        },
      },
      async (request, reply) => {
        if (request.tenantContext === null) {
          throw new ProxyError("internal_error");
        }
        parseEmptyKeyLifecycleBody(request.body);
        const { keyId } = request.params;
        if (!IDENTIFIER_PATTERN.test(keyId)) {
          throw new ProxyError("invalid_request");
        }
        const revoked = await tenantRegistry.revokeKey({
          tenantId: request.tenantContext.tenantId,
          keyId,
        });
        return reply.code(200).send(revoked);
      },
    );
  });
}
