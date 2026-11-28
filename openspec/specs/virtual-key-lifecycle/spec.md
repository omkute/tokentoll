# virtual-key-lifecycle Specification

## Purpose
Defines durable tenant/role/key registry storage, bootstrap migration from startup configuration, tenant-scoped virtual-key creation, rotation, and revocation endpoints, one-time plaintext secret disclosure, and immediate in-memory authentication and authorization enforcement.

## Requirements

### Requirement: Durable registry loading and bootstrap migration

When `TENANT_KEYS_FILE` is configured and exists, the service SHALL load and validate the tenant registry from that file before opening any HTTP listener and SHALL ignore `TENANT_KEYS`. When `TENANT_KEYS_FILE` is configured and does not exist, the service SHALL validate `TENANT_KEYS` and atomically write the registry document to `TENANT_KEYS_FILE` before opening a listener. When `TENANT_KEYS_FILE` is omitted, the service SHALL load the registry from `TENANT_KEYS` in memory.

#### Scenario: Existing registry file takes precedence over startup variable

- **WHEN** `TENANT_KEYS_FILE` points to an existing valid registry file and `TENANT_KEYS` is absent or differs
- **THEN** startup loads the registry from `TENANT_KEYS_FILE` and opens the HTTP listener

#### Scenario: Missing registry file bootstraps from TENANT_KEYS

- **WHEN** `TENANT_KEYS_FILE` points to a non-existent file in an existing directory and `TENANT_KEYS` contains a valid registry
- **THEN** startup writes the validated registry to `TENANT_KEYS_FILE` and opens the HTTP listener

#### Scenario: Missing registry file without valid TENANT_KEYS fails startup

- **WHEN** `TENANT_KEYS_FILE` points to a non-existent file and `TENANT_KEYS` is absent or invalid
- **THEN** startup fails before an HTTP listener is opened and no partial registry file is left behind

#### Scenario: Corrupted or invalid registry file fails startup

- **WHEN** `TENANT_KEYS_FILE` points to a file with malformed JSON, an invalid registry record, or an unreadable path
- **THEN** startup fails with a value-free diagnostic before an HTTP listener is opened

### Requirement: Key lifecycle authentication and authorization

The service SHALL expose `POST /v1/keys`, `POST /v1/keys/:keyId/rotate`, and `POST /v1/keys/:keyId/revoke`. Every request SHALL authenticate the bearer virtual key first (`401 invalid_api_key`) and authorize `keys.manage` within the authenticated tenant second (`403 permission_denied`), before media-type checks, body parsing, or mutation. Without `TENANT_KEYS_FILE`, authorized requests SHALL return HTTP 503 `key_lifecycle_unavailable` (`server_error`, `param: null`) before mutation.

#### Scenario: Unauthenticated lifecycle request returns 401

- **WHEN** a request to create, rotate, or revoke a key omits a valid bearer virtual key
- **THEN** the service returns HTTP 401 `invalid_api_key` before inspecting the media type, body, or target key

#### Scenario: Unauthorized lifecycle request returns 403

- **WHEN** a request to create, rotate, or revoke a key authenticates with a key whose enabled tenant roles do not grant `keys.manage`
- **THEN** the service returns HTTP 403 `permission_denied` before media-type checks, body parsing, or key lookup

#### Scenario: Lifecycle request without durable storage returns 503

- **WHEN** `TENANT_KEYS_FILE` is omitted (in-memory mode) and an authenticated key authorized for `keys.manage` calls `POST /v1/keys`, `POST /v1/keys/:keyId/rotate`, or `POST /v1/keys/:keyId/revoke`
- **THEN** the service returns HTTP 503 `key_lifecycle_unavailable` and performs no in-memory or disk mutation

### Requirement: Tenant-scoped virtual key creation

`POST /v1/keys` SHALL accept a JSON object with `roles` (1–16 unique role IDs defined in the caller's tenant), an optional `id` (`^[a-z0-9-]{1,32}$`, or generated `key-<16 lowercase hex>`), and an optional `teamId` referencing a team in the caller's tenant. A `keys.manage` caller has tenant-admin authority and MAY assign any role defined in its tenant, including roles it does not hold. The service SHALL generate a 256-bit secret, store only its SHA-256 hex digest with `enabled: true` and the optional `teamId`, and return HTTP 201 `{ id, key, enabled: true, roles }`.

#### Scenario: Creating a key returns the plaintext key once and stores only the digest

- **WHEN** an authorized key posts `{"roles":["chat-user"]}` to `POST /v1/keys`
- **THEN** the response is HTTP 201 JSON containing `id`, `key` (`tt_<id>_<secret>`), `enabled: true`, and `roles: ["chat-user"]`, and the persisted registry contains only the SHA-256 hex digest of the secret

#### Scenario: Key admin assigns a tenant role it does not hold itself

- **WHEN** a caller key assigned only `key-admin` (`keys.manage`) posts `{"roles":["chat-user"]}` where `chat-user` (`chat.completions.create`) is defined in the caller's tenant
- **THEN** the response is HTTP 201 with `roles: ["chat-user"]` and the created key is authorized for `chat.completions.create`

#### Scenario: Creating a key with an explicit identifier succeeds

- **WHEN** an authorized key posts `{"id":"key-custom-01","roles":["chat-user"]}` and `key-custom-01` is unused
- **THEN** the response is HTTP 201 with `id: "key-custom-01"` and the new key authenticates immediately

#### Scenario: Unknown or cross-tenant role assignment on create is rejected

- **WHEN** an authorized key posts a `roles` array containing an unknown role identifier, a role defined only in another tenant, an empty array, more than 16 roles, or duplicate roles
- **THEN** the response is HTTP 400 `invalid_request` and no key is created or persisted

#### Scenario: Client-supplied tenant field or unknown field on create is rejected

- **WHEN** an authorized key includes `tenant`, `tenantId`, `hash`, `enabled`, or any other unknown field in `POST /v1/keys`
- **THEN** the response is HTTP 400 `invalid_request` and no key is created

#### Scenario: teamId is an allowed administrative reference on key creation

- **WHEN** an authorized key includes `teamId` in `POST /v1/keys`
- **THEN** `teamId` is validated as an administrative reference against the caller's tenant and does not act as a client-supplied tenant or team scope override
#### Scenario: Duplicate key identifier on create returns 409

- **WHEN** an authorized key posts an `id` that already exists in any tenant, including a revoked key record
- **THEN** the response is HTTP 409 with type `invalid_request_error`, code `key_conflict`, and `param: null`

#### Scenario: Per-tenant key limit of 256 is enforced

- **WHEN** the authenticated tenant already has 256 key records (enabled or disabled) and an authorized key requests `POST /v1/keys`
- **THEN** the response is HTTP 409 with type `invalid_request_error`, code `key_limit_exceeded`, and `param: null`, and no key is created

#### Scenario: Creating a key with a team assigns membership

- **WHEN** an authorized key posts `{"roles":["chat-user"],"teamId":"team-platform"}` and `team-platform` exists in its tenant
- **THEN** the persisted key carries `teamId: "team-platform"` and the key authenticates with that membership

#### Scenario: Creating a key with an unknown team returns 400

- **WHEN** an authorized key posts a `teamId` that does not exist in its tenant
- **THEN** the response is HTTP 400 `invalid_request` and no key is created

### Requirement: Virtual key rotation

`POST /v1/keys/:keyId/rotate` SHALL accept no request body (or an empty JSON object `{}` when `Content-Type: application/json` is sent), verify that `:keyId` matches `^[a-z0-9-]{1,32}$` and belongs to the authenticated tenant, require the key to be enabled (`enabled: true`), generate a fresh 256-bit random secret, replace the key's stored SHA-256 digest while preserving its `id`, tenant, and `roles`, and return HTTP 200 with `{ id, key, enabled: true, roles }`.

#### Scenario: Rotating an enabled key issues a new secret and invalidates the old secret immediately

- **WHEN** an authorized key rotates an enabled key in its own tenant
- **THEN** the response is HTTP 200 with the same `id` and `roles` and a new plaintext `key`, the new key authenticates immediately, and the previous key secret fails authentication with HTTP 401 `invalid_api_key`

#### Scenario: Rotating a revoked key returns 409

- **WHEN** an authorized key calls `POST /v1/keys/:keyId/rotate` for a key in its own tenant whose `enabled` fact is `false`
- **THEN** the response is HTTP 409 with type `invalid_request_error`, code `key_revoked`, and `param: null`, and the key remains disabled

#### Scenario: Rotating a key that rotates itself invalidates the caller's old secret on subsequent requests

- **WHEN** an authorized key rotates its own `keyId`
- **THEN** the rotation request returns HTTP 200 with the new plaintext key, subsequent requests with the old secret return HTTP 401 `invalid_api_key`, and subsequent requests with the new secret succeed

### Requirement: One-time secret response caching prohibition

Every HTTP 201 response from `POST /v1/keys` and every HTTP 200 response from `POST /v1/keys/:keyId/rotate` SHALL include the response headers `Cache-Control: no-store` and `Pragma: no-cache` so intermediaries and clients do not cache the one-time plaintext virtual key.

#### Scenario: Create and rotate responses include no-store caching headers

- **WHEN** `POST /v1/keys` succeeds with HTTP 201 or `POST /v1/keys/:keyId/rotate` succeeds with HTTP 200
- **THEN** both responses include `Cache-Control: no-store` and `Pragma: no-cache`

### Requirement: Virtual key revocation

`POST /v1/keys/:keyId/revoke` SHALL accept no request body (or an empty JSON object `{}` when `Content-Type: application/json` is sent), verify that `:keyId` matches `^[a-z0-9-]{1,32}$` and belongs to the authenticated tenant, set `enabled: false` on the key record while retaining the record in the tenant registry, and return HTTP 200 with `{ id, enabled: false, roles }` and no `key` or `hash` field.

#### Scenario: Revoking an active key disables it immediately

- **WHEN** an authorized key calls `POST /v1/keys/:keyId/revoke` for an enabled key in its tenant
- **THEN** the response is HTTP 200 with `{ id, enabled: false, roles }`, and any subsequent chat or control-plane request using that key returns HTTP 401 `invalid_api_key`

#### Scenario: Revoking an already-revoked key is idempotent

- **WHEN** an authorized key calls `POST /v1/keys/:keyId/revoke` for a key in its tenant that already has `enabled: false`
- **THEN** the response is HTTP 200 with `{ id, enabled: false, roles }` and the registry state remains valid

#### Scenario: Self-revocation succeeds and blocks subsequent calls

- **WHEN** an authorized key revokes its own `keyId`
- **THEN** the revocation response returns HTTP 200 with `{ id, enabled: false, roles }` and the next request with that key returns HTTP 401 `invalid_api_key`

### Requirement: Cross-tenant key isolation on lifecycle operations

Every key lifecycle operation SHALL derive tenant scope exclusively from the authenticated caller's `TenantContext`. When `:keyId` does not exist or belongs to another tenant, `POST /v1/keys/:keyId/rotate` and `POST /v1/keys/:keyId/revoke` SHALL return the identical HTTP 404 envelope with type `invalid_request_error`, code `key_not_found`, `param: "keyId"`, and message `"Key not found."`.

#### Scenario: Cross-tenant rotate or revoke is indistinguishable from unknown key

- **WHEN** an authorized key in tenant `alpha` attempts to rotate or revoke a key belonging to tenant `beta`, or a non-existent key identifier
- **THEN** both requests return HTTP 404 `key_not_found` with `param: "keyId"` and tenant `beta`'s key remains unchanged

#### Scenario: Malformed keyId path parameter returns 400

- **WHEN** an authorized key calls rotate or revoke with a `:keyId` that does not match `^[a-z0-9-]{1,32}$`
- **THEN** the response is HTTP 400 `invalid_request` before any storage mutation

### Requirement: Atomic persistence and hot-path separation

With `TENANT_KEYS_FILE` configured, each key mutation SHALL write the updated registry to a sibling temporary file with mode `0600` containing only SHA-256 digests and never plaintext secrets, flush and atomically rename it over `TENANT_KEYS_FILE`, and only then swap the in-memory snapshot. Authentication and authorization SHALL read only the in-memory snapshot with no disk I/O. On persistence failure, the in-memory snapshot MUST remain unchanged and return HTTP 500 `internal_error`.

#### Scenario: Registry file is created with mode 0600 and contains no plaintext secrets

- **WHEN** `TENANT_KEYS_FILE` is bootstrapped at startup or updated by `POST /v1/keys`, `POST /v1/keys/:keyId/rotate`, or `POST /v1/keys/:keyId/revoke`
- **THEN** the file on disk has permission mode `0600` (`stat.mode & 0o777 === 0o600`) and contains only SHA-256 digests without any plaintext virtual key or secret

#### Scenario: Durable mutations survive process restart

- **WHEN** a key is created, rotated, or revoked while `TENANT_KEYS_FILE` is configured and the process restarts with the same `TENANT_KEYS_FILE`
- **THEN** the restarted process enforces the created, rotated, and revoked key states

#### Scenario: Persistence failure rolls back in-memory state

- **WHEN** writing or renaming the registry file fails during create, rotate, or revoke
- **THEN** the endpoint returns HTTP 500 `internal_error` with no sensitive path or secret in the response or logs, and the in-memory registry retains its pre-mutation state

### Requirement: Control-plane byte bounds, serialized mutations, and secrecy

Key lifecycle endpoints SHALL enforce a 4,096-byte body limit, require UTF-8 `application/json` when a body is present, serialize registry mutations in process, and reject new mutations during shutdown with HTTP 503 `gateway_busy`. Responses, errors, and logs SHALL never expose digests, caller credentials, file paths, or cross-tenant records; plaintext secrets SHALL appear only in 201 create and 200 rotate responses.

#### Scenario: Oversized or wrong-media-type control-plane request is rejected

- **WHEN** an authorized key sends a lifecycle request body larger than 4,096 bytes or with an unsupported media type
- **THEN** the service returns HTTP 413 `request_too_large` or HTTP 415 `unsupported_media_type` without mutating the registry

#### Scenario: Concurrent lifecycle mutations are serialized without data loss

- **WHEN** two authorized requests concurrently create or rotate keys
- **THEN** both mutations execute sequentially without losing either update or violating uniqueness and per-tenant key bounds
