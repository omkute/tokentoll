# Spec Delta

## MODIFIED Requirements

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