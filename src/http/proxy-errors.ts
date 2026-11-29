import { NormalizedProviderError } from "../domain/provider-contracts.js";
import { DomainValidationError } from "../domain/validation.js";
import { CredentialResolutionError } from "../domain/provider-credentials.js";
import { KeyLifecycleError } from "../domain/tenant-identity.js";

const ERRORS = {
  invalid_request: [400, "invalid_request_error", "Invalid request."],
  invalid_api_key: [401, "invalid_request_error", "Invalid API key."],
  permission_denied: [403, "permission_error", "Permission denied."],
  model_not_found: [404, "invalid_request_error", "Model not found."],
  key_not_found: [404, "invalid_request_error", "Key not found."],
  key_conflict: [409, "invalid_request_error", "Key already exists."],
  team_not_found: [404, "invalid_request_error", "Team not found."],
  team_conflict: [409, "invalid_request_error", "Team already exists."],
  team_not_empty: [409, "invalid_request_error", "Team is not empty."],
  team_limit_exceeded: [
    409,
    "invalid_request_error",
    "Tenant team limit exceeded.",
  ],
  key_revoked: [409, "invalid_request_error", "Key is revoked."],
  key_limit_exceeded: [
    409,
    "invalid_request_error",
    "Tenant key limit exceeded.",
  ],
  request_too_large: [413, "invalid_request_error", "Request body too large."],
  unsupported_media_type: [
    415,
    "invalid_request_error",
    "Unsupported media type.",
  ],
  upstream_timeout: [504, "server_error", "Upstream request timed out."],
  upstream_rate_limited: [
    429,
    "rate_limit_error",
    "Upstream rate limit exceeded.",
  ],
  budget_exhausted: [429, "insufficient_quota", "Tenant budget exhausted."],
  upstream_unavailable: [503, "server_error", "Upstream unavailable."],
  credential_unavailable: [
    503,
    "server_error",
    "Provider credential unavailable.",
  ],
  deployment_unavailable: [
    503,
    "server_error",
    "No eligible deployment available.",
  ],
  key_lifecycle_unavailable: [
    503,
    "server_error",
    "Key lifecycle requires durable storage.",
  ],
  team_lifecycle_unavailable: [
    503,
    "server_error",
    "Team lifecycle requires durable storage.",
  ],
  upstream_error: [502, "server_error", "Upstream request failed."],
  invalid_provider_response: [
    502,
    "server_error",
    "Invalid upstream response.",
  ],
  internal_error: [500, "server_error", "Internal server error."],
  gateway_busy: [503, "server_error", "Gateway is busy."],
} as const;

export type ProxyErrorCode = keyof typeof ERRORS;

export class ProxyError extends Error {
  readonly statusCode: number;
  readonly body;

  constructor(code: ProxyErrorCode) {
    const [statusCode, type, message] = ERRORS[code];
    super(message);
    this.name = "ProxyError";
    this.statusCode = statusCode;
    this.body = Object.freeze({
      error: Object.freeze({
        message,
        type,
        param:
          code === "model_not_found"
            ? "model"
            : code === "key_not_found"
              ? "keyId"
              : code === "team_not_found"
                ? "teamId"
                : null,
        code,
      }),
    });
  }
}

export function normalizeProxyError(error: unknown): ProxyError {
  if (error instanceof ProxyError) return error;
  if (error instanceof DomainValidationError)
    return new ProxyError("invalid_provider_response");
  if (error instanceof KeyLifecycleError) return new ProxyError(error.code);
  if (error instanceof CredentialResolutionError)
    return new ProxyError("credential_unavailable");
  if (error instanceof NormalizedProviderError) {
    const codes = {
      invalid_request: "invalid_request",
      timeout: "upstream_timeout",
      rate_limited: "upstream_rate_limited",
      provider_unavailable: "upstream_unavailable",
      provider_error: "upstream_error",
    } as const;
    return new ProxyError(codes[error.category]);
  }
  return new ProxyError("internal_error");
}
