# Design

## Context

See `proposal.md` for motivation. The current process exposes `POST /v1/chat/completions` with no identity boundary: the route checks media type, parses the body, selects a deployment, admits work, and invokes the adapter. Configuration is environment-based and validated before `app.listen`; startup failures already prevent a listener. Fastify is the only runtime dependency, and the production process runs on Node.js.

The M6 constraint is to introduce trusted identity without approving a persistence architecture yet. The first slice therefore treats the tenant registry as startup configuration, keeps it immutable for the process lifetime, and leaves a clear seam for a later persistent key-lifecycle change.

## Goals / Non-Goals

**Goals:**

- Validate a strict tenant/key registry before the listener opens.
- Authenticate opaque bearer keys and derive a trusted tenant context.
- Return one uniform safe 401 for every credential failure, before request parsing or admission.
- Keep key hashes and authentication values out of logs, errors, and responses.
- Provide an operator helper for generating a key and its registry entry.

**Non-Goals:**

- Persistent tenant/key storage, administrative CRUD, rotation, or revocation.
- Teams, RBAC roles, or authorization decisions beyond authentication.
- Provider credential storage or encryption.
- Tenant-aware routing, quotas, budgets, accounting, or telemetry.
- Changes to the health endpoint or to unauthenticated non-chat routes.

## Decisions

### Opaque bearer virtual keys, not JWTs or basic credentials

A request presents `Authorization: Bearer tt_<keyId>_<secret>`. The gateway resolves the public `keyId`, verifies the secret digest, and derives the tenant. Opaque keys were chosen over signed JWTs because they need no signing-key distribution and can be revoked by changing one registry record. Basic credentials were rejected because they imply a user password model this gateway does not have. This decision affects the `Bearer virtual-key authentication` and `Virtual key representation` requirements.

### SHA-256 of a 256-bit random secret

Each generated secret is 32 random bytes encoded as base64url, so it has full 256-bit entropy. The stored value is the lowercase SHA-256 hex digest of the secret alone. A slow password hash such as Argon2id or scrypt is unnecessary for high-entropy machine credentials and would add a dependency plus per-request latency. The digest is compared with `crypto.timingSafeEqual`. If operators ever supply human-chosen keys, this decision must be revisited. This implements the `Hash-only key storage` requirement.

### Registry document shape and validation

`TENANT_KEYS` is a JSON object with a single `tenants` array:

```json
{
  "tenants": [
    {
      "id": "acme",
      "name": "Acme",
      "enabled": true,
      "keys": [
        { "id": "key-01", "hash": "<64 lowercase hex>", "enabled": true }
      ]
    }
  ]
}
```

Validation is strict: unknown fields are rejected, tenant identifiers and key identifiers must be non-blank, key identifiers must match `[a-z0-9-]{1,32}`, hashes must be exactly 64 lowercase hex characters, and tenant identifiers, key identifiers, and hashes must be unique across the whole registry. At least one tenant and one key per tenant are required. The registry is frozen after construction. Fixing the shape now avoids later ambiguity while leaving the storage mechanism replaceable. This implements `Tenant and key registry` and `Registry integrity`.

### Separate registry loader, composed at startup

A new domain module owns parsing, validation, lookup, and authentication. `loadTenantRegistry(raw)` accepts the raw `TENANT_KEYS` value and throws a `TenantRegistryConfigError` that names `TENANT_KEYS` plus value-free field paths such as `registry.tenants[0].keys[0].hash`; it never includes the raw document, tenant names, or digests. `startServer` calls it after `loadRuntimeConfig` and before `createApp`. Keeping this out of `loadRuntimeConfig` avoids coupling the generic runtime parser to identity types. `createApp` requires a constructed registry, so no application composition can silently fall back to anonymous access.

Runtime-variable validation runs first. If both a runtime variable and the tenant registry are invalid, the process reports the runtime variables and does not open a listener; the registry is validated on the next corrected start. Both paths fail before `app.listen`.

The lookup structure is a `Map<keyId, KeyRecord>` built once. Every key id is unique, so a lookup yields at most one record.

### Authentication at route `onRequest`, before body parsing

The chat route authenticates in `onRequest`, before the existing media-type check, body parse, model resolution, eligibility, and admission. A missing, malformed, unknown, disabled, or mismatched credential throws `ProxyError("invalid_api_key")`, which the existing error handler renders as the fixed 401 envelope. No admission counter is touched and no adapter is invoked. This ordering implements `Uniform authentication failure`; placing auth later would let unauthenticated callers consume parsing, routing, or admission work.

To reduce timing differences, the hook hashes the supplied secret even when the key id is unknown and compares against a fixed dummy digest before returning the same failure. The key id is public, so this is defense in depth rather than a hard secrecy boundary.

### Request-scoped tenant context

The authenticated result is a frozen `{ tenantId, keyId }` attached to the Fastify request through a request decorator typed as `TenantContext`. The handler reads it only for downstream policy seams; responses and errors do not serialize it. The registry parser never reads tenant identity from the request body or headers other than the bearer key. This implements `Trusted tenant context`.

### Key-generation helper

A small CLI module generates 32 random bytes, formats the key, computes the digest, and prints the plaintext key once plus a ready-to-paste key record. It is exposed as a Bun script and is not part of the serving path. Tests cover round-trip verification and deterministic formatting around injected randomness; the CLI itself writes only to stdout.

## Risks / Trade-offs

- **Static registry requires a restart to add or revoke a key** -> Accepted for this slice; the repository seam and later `virtual-key-lifecycle` change replace it. Until then, revocation is a controlled restart.
- **`TENANT_KEYS` is visible in the process environment** -> It contains only tenant metadata and digests, never plaintext keys. Diagnostics and logs never print it.
- **SHA-256 is fast** -> Safe only because secrets are 256-bit random values. The key generator enforces that property; human-chosen keys are out of scope.
- **Breaking unauthenticated clients** -> All existing chat tests and the default composition are updated in the same change, and the README documents the bearer requirement before deployment.
- **Authentication-before-validation changes error precedence** -> Intentional and specified: an unauthenticated malformed request is a 401, not a 400 or 415.
- **No tenant-scoped resources exist yet** -> SEC-003 cross-tenant read/write tests become meaningful when tenant-scoped data arrives. This slice establishes the trusted context and proves that client-supplied tenant identifiers cannot establish scope.

## Migration Plan

1. Generate at least one virtual key with the helper and store the plaintext key in the client's secret manager.
2. Populate `TENANT_KEYS` with the tenant name, enabled flag, key id, and digest; deploy the new version.
3. Update clients to send `Authorization: Bearer ...`; health checks remain unchanged.
4. Rollback restores the previous unauthenticated behavior, which is a security regression. Roll back only while the endpoint is network-isolated or after restoring an authenticated version.

## Open Questions

None for this slice. Persistence, teams, RBAC roles, key rotation/revocation, and provider-credential encryption are deliberately deferred to later M6 changes.
