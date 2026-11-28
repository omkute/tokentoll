import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  PERMISSION_TEAMS_MANAGE,
  type TenantRegistry,
} from "../domain/tenant-identity.js";
import { normalizeProxyError, ProxyError } from "./proxy-errors.js";

export const TEAMS_BODY_LIMIT = 4_096;
const TEAM_REQUEST_KEYS = new Set(["id", "name"]);
const ASSIGN_TEAM_REQUEST_KEYS = new Set(["teamId"]);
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

function authenticateAndAuthorizeTeamAdmin(
  request: FastifyRequest,
  tenantRegistry: TenantRegistry,
  requireDurable: boolean,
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
    PERMISSION_TEAMS_MANAGE,
  );
  request.authorizationDecision = decision;
  if (!decision.allowed) {
    throw new ProxyError("permission_denied");
  }

  if (requireDurable && !tenantRegistry.durable) {
    throw new ProxyError("team_lifecycle_unavailable");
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

export function registerTeams(
  app: FastifyInstance,
  tenantRegistry: TenantRegistry,
): void {
  app.register(async (teams) => {
    teams.setErrorHandler((error, _request, reply) => {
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

    teams.get(
      "/v1/teams",
      {
        onRequest: async (request) => {
          authenticateAndAuthorizeTeamAdmin(request, tenantRegistry, true);
        },
      },
      async (request, reply) => {
        if (request.tenantContext === null) {
          throw new ProxyError("internal_error");
        }
        const tenantContext = request.tenantContext;
        if (tenantContext === null) {
          throw new ProxyError("internal_error");
        }
        const tenant = tenantRegistry.tenants.find(
          (t) => t.id === tenantContext.tenantId,
        );
        const teamsList = (tenant?.teams ?? []).map((team) => ({
          id: team.id,
          name: team.name,
          enabled: team.enabled,
        }));
        return reply
          .header("cache-control", "no-store")
          .header("pragma", "no-cache")
          .code(200)
          .send(teamsList);
      },
    );

    teams.post(
      "/v1/teams",
      {
        bodyLimit: TEAMS_BODY_LIMIT,
        onRequest: async (request) => {
          authenticateAndAuthorizeTeamAdmin(request, tenantRegistry, true);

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
        const body = request.body;
        if (!isRecord(body)) {
          throw new ProxyError("invalid_request");
        }
        if (Object.keys(body).some((key) => !TEAM_REQUEST_KEYS.has(key))) {
          throw new ProxyError("invalid_request");
        }
        if (typeof body.name !== "string") {
          throw new ProxyError("invalid_request");
        }

        let id: string | undefined;
        if (Object.hasOwn(body, "id")) {
          if (
            typeof body.id !== "string" ||
            !IDENTIFIER_PATTERN.test(body.id)
          ) {
            throw new ProxyError("invalid_request");
          }
          id = body.id;
        }

        const created = await tenantRegistry.createTeam({
          tenantId: request.tenantContext.tenantId,
          name: body.name,
          ...(id !== undefined ? { id } : {}),
        });
        return reply
          .header("cache-control", "no-store")
          .header("pragma", "no-cache")
          .code(201)
          .send(created);
      },
    );

    teams.patch<{ Params: { teamId: string } }>(
      "/v1/teams/:teamId",
      {
        bodyLimit: TEAMS_BODY_LIMIT,
        onRequest: async (request) => {
          authenticateAndAuthorizeTeamAdmin(request, tenantRegistry, true);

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
        const { teamId } = request.params;
        if (!IDENTIFIER_PATTERN.test(teamId)) {
          throw new ProxyError("invalid_request");
        }
        const body = request.body;
        if (!isRecord(body)) {
          throw new ProxyError("invalid_request");
        }
        if (
          Object.keys(body).some((key) => !TEAM_REQUEST_KEYS.has(key)) ||
          !Object.hasOwn(body, "name")
        ) {
          throw new ProxyError("invalid_request");
        }
        if (typeof body.name !== "string") {
          throw new ProxyError("invalid_request");
        }
        if (Object.hasOwn(body, "id")) {
          throw new ProxyError("invalid_request");
        }

        const updated = await tenantRegistry.updateTeam({
          tenantId: request.tenantContext.tenantId,
          teamId,
          name: body.name,
        });
        return reply
          .header("cache-control", "no-store")
          .header("pragma", "no-cache")
          .code(200)
          .send(updated);
      },
    );

    teams.delete<{ Params: { teamId: string } }>(
      "/v1/teams/:teamId",
      {
        bodyLimit: TEAMS_BODY_LIMIT,
        onRequest: async (request) => {
          authenticateAndAuthorizeTeamAdmin(request, tenantRegistry, true);
          validateOptionalBodyMediaType(request);
        },
      },
      async (request, reply) => {
        if (request.tenantContext === null) {
          throw new ProxyError("internal_error");
        }
        const { teamId } = request.params;
        if (!IDENTIFIER_PATTERN.test(teamId)) {
          throw new ProxyError("invalid_request");
        }
        parseEmptyBody(request.body);
        await tenantRegistry.deleteTeam({
          tenantId: request.tenantContext.tenantId,
          teamId,
        });
        return reply.code(204).send();
      },
    );

    teams.post<{ Params: { keyId: string } }>(
      "/v1/keys/:keyId/team",
      {
        bodyLimit: TEAMS_BODY_LIMIT,
        onRequest: async (request) => {
          authenticateAndAuthorizeTeamAdmin(request, tenantRegistry, true);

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
        const { keyId } = request.params;
        if (!IDENTIFIER_PATTERN.test(keyId)) {
          throw new ProxyError("invalid_request");
        }
        const body = request.body;
        if (!isRecord(body)) {
          throw new ProxyError("invalid_request");
        }
        if (
          Object.keys(body).some((key) => !ASSIGN_TEAM_REQUEST_KEYS.has(key)) ||
          !Object.hasOwn(body, "teamId")
        ) {
          throw new ProxyError("invalid_request");
        }
        const teamIdValue = body.teamId;
        if (teamIdValue !== null && typeof teamIdValue !== "string") {
          throw new ProxyError("invalid_request");
        }
        if (
          typeof teamIdValue === "string" &&
          !IDENTIFIER_PATTERN.test(teamIdValue)
        ) {
          throw new ProxyError("invalid_request");
        }

        const result = await tenantRegistry.assignKeyTeam({
          tenantId: request.tenantContext.tenantId,
          keyId,
          teamId: teamIdValue as string | null,
        });
        return reply
          .header("cache-control", "no-store")
          .header("pragma", "no-cache")
          .code(200)
          .send(result);
      },
    );
  });
}

function parseEmptyBody(input: unknown): void {
  if (input === undefined) return;
  if (!isRecord(input) || Object.keys(input).length > 0) {
    throw new ProxyError("invalid_request");
  }
}
