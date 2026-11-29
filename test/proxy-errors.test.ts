import { expect, test } from "bun:test";

import { NormalizedProviderError } from "../src/domain/provider-contracts.js";
import { CredentialResolutionError } from "../src/domain/provider-credentials.js";
import { normalizeProxyError, ProxyError } from "../src/http/proxy-errors.js";

const cases = [
  ["invalid_request", 400, "invalid_request_error", "Invalid request."],
  ["invalid_api_key", 401, "invalid_request_error", "Invalid API key."],
  ["permission_denied", 403, "permission_error", "Permission denied."],
  ["model_not_found", 404, "invalid_request_error", "Model not found."],
  ["key_not_found", 404, "invalid_request_error", "Key not found."],
  ["key_conflict", 409, "invalid_request_error", "Key already exists."],
  ["key_revoked", 409, "invalid_request_error", "Key is revoked."],
  [
    "key_limit_exceeded",
    409,
    "invalid_request_error",
    "Tenant key limit exceeded.",
  ],
  ["team_not_found", 404, "invalid_request_error", "Team not found."],
  ["team_conflict", 409, "invalid_request_error", "Team already exists."],
  ["team_not_empty", 409, "invalid_request_error", "Team is not empty."],
  [
    "team_limit_exceeded",
    409,
    "invalid_request_error",
    "Tenant team limit exceeded.",
  ],
  [
    "team_lifecycle_unavailable",
    503,
    "server_error",
    "Team lifecycle requires durable storage.",
  ],
  [
    "request_too_large",
    413,
    "invalid_request_error",
    "Request body too large.",
  ],
  [
    "unsupported_media_type",
    415,
    "invalid_request_error",
    "Unsupported media type.",
  ],
  ["upstream_timeout", 504, "server_error", "Upstream request timed out."],
  [
    "upstream_rate_limited",
    429,
    "rate_limit_error",
    "Upstream rate limit exceeded.",
  ],
  ["budget_exhausted", 429, "insufficient_quota", "Tenant budget exhausted."],
  ["upstream_unavailable", 503, "server_error", "Upstream unavailable."],
  [
    "credential_unavailable",
    503,
    "server_error",
    "Provider credential unavailable.",
  ],
  [
    "deployment_unavailable",
    503,
    "server_error",
    "No eligible deployment available.",
  ],
  [
    "key_lifecycle_unavailable",
    503,
    "server_error",
    "Key lifecycle requires durable storage.",
  ],
  ["upstream_error", 502, "server_error", "Upstream request failed."],
  [
    "invalid_provider_response",
    502,
    "server_error",
    "Invalid upstream response.",
  ],
  ["internal_error", 500, "server_error", "Internal server error."],
  ["gateway_busy", 503, "server_error", "Gateway is busy."],
] as const;

test.each(cases)("safe envelope for %s", (code, status, type, message) => {
  const error = new ProxyError(code);
  expect(error.statusCode).toBe(status);
  expect(error.body).toEqual({
    error: {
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
    },
  });
  expect(normalizeProxyError(error)).toBe(error);
});

test.each([
  ["invalid_request", "invalid_request"],
  ["timeout", "upstream_timeout"],
  ["rate_limited", "upstream_rate_limited"],
  ["provider_unavailable", "upstream_unavailable"],
  ["provider_error", "upstream_error"],
] as const)("normalized category %s discards diagnostics", (category, code) => {
  for (const retryable of category === "invalid_request"
    ? [false]
    : [false, true]) {
    const error = NormalizedProviderError.create({
      category,
      retryable,
      message: "SECRET-PAYLOAD",
    });
    expect(normalizeProxyError(error).body).toEqual(new ProxyError(code).body);
    expect(JSON.stringify(normalizeProxyError(error).body)).not.toContain(
      "SECRET-PAYLOAD",
    );
  }
});

test.each([
  new Error("SECRET-PAYLOAD"),
  "SECRET-PAYLOAD",
  null,
  undefined,
  { code: "timeout", message: "SECRET-PAYLOAD" },
])("unknown failures produce a fixed internal error", (error) =>
  expect(normalizeProxyError(error).body).toEqual(
    new ProxyError("internal_error").body,
  ),
);

test("credential resolution failures normalize to the fixed 503 envelope", () => {
  const normalized = normalizeProxyError(new CredentialResolutionError());

  expect(normalized.statusCode).toBe(503);
  expect(normalized.body).toEqual(
    new ProxyError("credential_unavailable").body,
  );
  expect(normalized.body).toEqual({
    error: {
      message: "Provider credential unavailable.",
      type: "server_error",
      param: null,
      code: "credential_unavailable",
    },
  });
});

test("budget_exhausted carries the fixed envelope and no budget detail", () => {
  const error = new ProxyError("budget_exhausted");

  expect(error.statusCode).toBe(429);
  expect(error.body).toEqual({
    error: {
      message: "Tenant budget exhausted.",
      type: "insufficient_quota",
      param: null,
      code: "budget_exhausted",
    },
  });

  // No amount, currency, or unit ever appears in the envelope, and the
  // classification sits between the upstream 429 and the gateway 503 so the
  // endpoint's precedence can be asserted behaviorally.
  const wire = JSON.stringify(error.body);
  expect(wire).not.toMatch(/\d/);
  expect(wire).not.toContain("USD");
  expect(wire).not.toContain("micros");
  expect(error.statusCode).toBe(
    new ProxyError("upstream_rate_limited").statusCode,
  );
  expect(new ProxyError("gateway_busy").statusCode).toBe(503);
});
