# tokenToll

**A provider-neutral, multi-tenant gateway for reliable and governed access to
large language models.**

tokenToll aims to give application teams one consistent interface for multiple
LLM providers while centralizing routing, reliability, security, usage policy,
and observability. Instead of every product rebuilding provider integrations and
operational safeguards, the gateway is designed to make those concerns explicit,
testable, and reusable.

## Project goals

- Keep application contracts independent of provider-specific SDKs.
- Route requests across eligible model deployments with bounded failure handling.
- Support non-streaming and streaming traffic with cancellation and cleanup.
- Enforce tenant-aware identity, quotas, budgets, credentials, and governance.
- Produce trustworthy usage and audit data without blocking the request path.
- Measure performance through reproducible benchmarks rather than unsupported
  claims.

## Architecture

tokenToll sits between client applications and model providers. Clients send a
normalized request to the gateway; provider-specific translation ends at an
adapter boundary. Operators manage deployments and policy through a separate
control plane, while usage and audit events leave the request path
asynchronously.

```mermaid
flowchart LR
    Client[Client application] --> Edge
    Operator[Platform operator] --> Control

    subgraph Gateway[tokenToll]
      Edge[Request boundary] --> Identity[Trusted identity]
      Identity --> Policy[Policy and limits]
      Policy --> Router[Deployment eligibility and routing]
      Router --> Adapter[Provider adapter]
      Control[Control plane] --> Policy
      Control --> Router
    end

    Adapter --> Providers[LLM providers]
    Edge -.->|bounded usage and audit events| Telemetry[Telemetry consumers]
```

### Architectural building blocks

| Area                | Responsibility                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| Request boundary    | Validate input, establish request context, and expose stable gateway contracts.                |
| Identity and policy | Derive trusted tenant scope and apply authorization, limits, budgets, and governance.          |
| Deployment catalog  | Describe provider/model targets, capabilities, context limits, health, and token prices.       |
| Router              | Filter eligible deployments and apply explicit selection and resilience policies.              |
| Provider adapters   | Translate normalized requests, responses, streams, usage, and errors at the provider boundary. |
| Usage pipeline      | Emit bounded asynchronous usage and audit events away from the latency-sensitive request path. |
| Control plane       | Manage tenants, keys, credentials, deployments, pricing, budgets, and reporting inputs.        |

## Architecture principles

The design keeps provider behavior behind adapters, separates the
latency-sensitive data plane from administrative control-plane work, and treats
tenant identity as a data-boundary invariant. Concurrency, queues, retries,
bodies, buffers, timers, and cache lifetimes must remain bounded. Sensitive
prompts, completions, credentials, and authorization data are excluded from logs
by default.

## Technology

- Node.js 22+, TypeScript, and Fastify
- Bun for dependency management and task execution
- ESLint and Prettier for static quality checks
- Bun's test runner for unit and integration coverage
- OpenSpec for specification-driven delivery

## Run locally

```sh
bun install --frozen-lockfile
bun run build
bun run key:generate -- --role chat-user
TENANT_KEYS='{"tenants":[{"id":"local","name":"Local","enabled":true,"roles":[{"id":"chat-user","enabled":true,"permissions":["chat.completions.create"]}],"keys":[{"id":"<key id from key:generate>","hash":"<digest from key:generate>","enabled":true,"roles":["chat-user"]}]}]}' HOST=127.0.0.1 bun run start
```

The service starts on port `3000` by default. Verify liveness with:

```sh
curl http://127.0.0.1:3000/health
```

```json
{ "status": "ok" }
```

### Runtime configuration

| Variable                                    | Default              | Valid values                                                                                                 |
| ------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `HOST`                                      | `0.0.0.0`            | A non-empty string after whitespace trimming                                                                 |
| `PORT`                                      | `3000`               | A decimal integer from `1` through `65535`                                                                   |
| `SHUTDOWN_GRACE_MS`                         | `10000`              | A decimal integer from `1` through `60000` ms                                                                |
| `REQUEST_TIMEOUT_MS`                        | `30000`              | A decimal integer from `1` through `300000` ms                                                               |
| `TENANT_KEYS_FILE`                          | optional (in-memory) | A non-empty filesystem path (after trimming, without NUL bytes) to a JSON registry file                      |
| `USAGE_TELEMETRY_FILE`                      | optional (disabled)  | A non-empty filesystem path (after trimming, without NUL bytes) to an append-only JSON Lines telemetry file  |
| `TENANT_KEYS`                               | required if no file  | A strict JSON tenant, role, and virtual-key registry (used in memory or to bootstrap a file)                 |
| `PROVIDER_CREDENTIALS_FILE`                 | optional             | A non-empty filesystem path (after trimming, without NUL bytes) to a versioned encrypted credential envelope |
| `PROVIDER_CREDENTIALS_MASTER_KEYS`          | optional (with file) | A JSON object of 1–4 key IDs mapped to base64url 256-bit master keys                                         |
| `PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID` | optional (with file) | The key ID used for new encryptions; must be present in the ring                                             |
| `RESILIENCE_MAX_ATTEMPTS`                   | `3`                  | A decimal integer from `1` through `5`                                                                       |
| `RESILIENCE_FAILURE_THRESHOLD`              | `5`                  | A decimal integer from `1` through `100` failures within the window                                          |
| `RESILIENCE_FAILURE_WINDOW_MS`              | `60000`              | A decimal integer from `1000` through `3600000` ms                                                           |
| `RESILIENCE_RESET_TIMEOUT_MS`               | `30000`              | A decimal integer from `1000` through `3600000` ms                                                           |
| `RESILIENCE_HALF_OPEN_PROBE_LIMIT`          | `1`                  | A decimal integer from `1` through `10` probes                                                               |

When `TENANT_KEYS_FILE` is set and points to an existing file, startup loads and
validates that file and ignores `TENANT_KEYS`. When `TENANT_KEYS_FILE` is set
and does not exist yet (`ENOENT`), startup requires and validates `TENANT_KEYS`
and atomically creates `TENANT_KEYS_FILE` with mode `0600` before opening the
HTTP listener. When `TENANT_KEYS_FILE` is omitted, startup loads `TENANT_KEYS`
in memory and refuses `POST /v1/keys*` lifecycle mutations with HTTP 503
`key_lifecycle_unavailable`. Invalid configuration fails before the HTTP
listener opens. `GET /health` reports process liveness only; it does not claim
downstream readiness. `USAGE_TELEMETRY_FILE` is validated with the same rules
and opens an append-only telemetry file before the listener; omit it to disable
telemetry entirely (see [Usage telemetry](#usage-telemetry)).

### Provider resilience

Retryability is determined solely from normalized provider errors: category plus
retryable flag. `invalid_request` is never retried and is not eligible for
fallback. Each request performs at most `RESILIENCE_MAX_ATTEMPTS` adapter
invocations with no artificial delay. Retries and fallback occur only before any
response byte or SSE frame is committed; after commit, one error frame
terminates the stream without `DONE` or another invocation. Ambiguous timeouts
fail closed.

Fallback runs only after retry exhaustion, re-running eligibility and
cost-aware selection over remaining deployments while excluding failed and
open-circuit deployments. A single admission permit covers the whole sequence.

Each deployment has an in-process circuit breaker keyed by deployment identity.
Circuits are closed during normal operation, open after
`RESILIENCE_FAILURE_THRESHOLD` failures within `RESILIENCE_FAILURE_WINDOW_MS`,
and become half-open after `RESILIENCE_RESET_TIMEOUT_MS`, allowing
`RESILIENCE_HALF_OPEN_PROBE_LIMIT` probes. Health and availability remain
neutral defaults. When every eligible deployment has an open circuit, the
request fails with `deployment_unavailable` before admission and invokes no
adapter.

Circuit timers are bounded by deployment count, unrefed, and cleared during
shutdown. No network clients, queues, workers, or background work are
introduced.

### Tenant authentication, RBAC authorization, and virtual-key lifecycle

Every chat request must send an opaque virtual key whose enabled tenant roles
grant `chat.completions.create`, and every key-lifecycle request (`POST /v1/keys*`)
must send a virtual key whose enabled tenant roles grant `keys.manage`. The
registry contains only tenant metadata, tenant-scoped role definitions, and
SHA-256 key digests with role assignments; plaintext virtual keys are shown once
when generated, created, or rotated and are never stored by the gateway.

```sh
bun run key:generate -- --role chat-user --role key-admin
```

Pass one or more `--role <role-id>` (or `--role=<role-id>`) arguments naming
roles defined in the key's tenant. The command prints a key such as
`tt_key-0123456789abcdef_<43-character-secret>` and a matching key entry:

```json
{
  "id": "key-0123456789abcdef",
  "hash": "<64 lowercase hex characters>",
  "enabled": true,
  "roles": ["chat-user", "key-admin"]
}
```

Add that entry to a tenant's `keys` array alongside the tenant's `roles`:

```json
{
  "tenants": [
    {
      "id": "local",
      "name": "Local",
      "enabled": true,
      "roles": [
        {
          "id": "chat-user",
          "enabled": true,
          "permissions": ["chat.completions.create"]
        },
        {
          "id": "key-admin",
          "enabled": true,
          "permissions": ["keys.manage"]
        }
      ],
      "keys": [
        {
          "id": "key-0123456789abcdef",
          "hash": "<64 lowercase hex characters>",
          "enabled": true,
          "roles": ["chat-user", "key-admin"]
        }
      ]
    }
  ]
}
```

Registry and RBAC rules:

- **Tenants**: at least one tenant, unique non-blank `id`, non-blank `name`,
  explicit boolean `enabled`, at least one role in `roles`, and between 1 and
  256 key records in `keys` (including revoked tombstones).
- **Tenant-scoped roles**: each role has a unique `id` within its tenant
  matching `^[a-z0-9-]{1,32}$` (1–32 lowercase letters, digits, or hyphens), an
  explicit boolean `enabled` fact, and a non-empty array of unique permissions
  from the closed permission catalog.
- **Permission catalog**: the fixed catalog in this slice contains
  `chat.completions.create`, `keys.manage`, and `teams.manage`. Unknown permissions, including
  `*`, are rejected at startup.
- **Keys and role assignments**: unique key `id` matching `^[a-z0-9-]{1,32}$`
  across the whole registry, unique 64-character lowercase hex SHA-256 `hash`,
  explicit boolean `enabled`, and a `roles` array of 1–16 unique role
  identifiers defined by the same tenant. Cross-tenant role references and
  unknown roles fail startup. Use the generator or `POST /v1/keys` for the
  43-character canonical base64url secret.
- **Startup diagnostics**: an invalid registry stops startup before the listener
  opens, reports only the invalid variable (`TENANT_KEYS` or `TENANT_KEYS_FILE`)
  and value-free field path, and never prints file paths, role names,
  permissions, tenant identifiers, or key digests.

Send the plaintext key on each protected request:

```text
Authorization: Bearer tt_<keyId>_<secret>
```

Authentication runs first. A missing, malformed, unknown, disabled, or
mismatched key (or a key whose tenant is disabled) returns HTTP 401
`invalid_api_key`. Authorization runs immediately after authentication and
before media-type checks, body parsing, model resolution, deployment
eligibility, and admission. Effective permissions are the union of the key's
enabled assigned roles in its own tenant; disabled roles contribute nothing. If
no enabled assigned role grants the required permission
(`chat.completions.create` or `keys.manage`), the gateway returns HTTP 403
`permission_denied`:

```json
{
  "error": {
    "message": "Permission denied.",
    "type": "permission_error",
    "param": null,
    "code": "permission_denied"
  }
}
```

Missing permission, disabled roles, and any internal role-resolution denial are
indistinguishable on the wire, consume no admission permit, invoke no adapter,
and log or return no role, permission, tenant, key, credential, or request
content. Client-supplied `tenant`, `tenantId`, or `role` fields cannot influence
authorization: a denied key receives 403 before body parsing, while an
authorized key receives 400 `invalid_request`. `GET /health` remains public.

#### Virtual-key lifecycle endpoints

When `TENANT_KEYS_FILE` is configured, a virtual key authorized for
`keys.manage` can create, rotate, and revoke keys within its own tenant without
restarting the gateway. Every mutation writes a mode-`0600` sibling temporary
file containing only SHA-256 digests, flushes it to disk, atomically renames it
over `TENANT_KEYS_FILE`, best-effort flushes the parent directory, and only then
swaps the in-memory lookup snapshot. Data-plane authentication and authorization
remain in-memory $O(1)$ lookups with zero disk I/O. When `TENANT_KEYS_FILE` is
omitted, authenticated and authorized `POST /v1/keys*` requests fail closed with
HTTP 503 `key_lifecycle_unavailable` before body parsing or mutation.

- **Create (`POST /v1/keys`)**: requires `Content-Type: application/json` (4,096
  UTF-8 byte limit) and a JSON object `{"roles": ["<role-id>", ...], "id"?: "<key-id>"}`.
  `roles` must list 1–16 unique role identifiers defined in the caller's tenant.
  A `keys.manage` caller has tenant-admin role-assignment authority and may
  assign any role defined in its own tenant, including roles the caller key does
  not hold itself. If `id` is omitted, a `key-<16 lowercase hex>` identifier is
  generated; if supplied, it must match `^[a-z0-9-]{1,32}$` and not collide with
  any active or revoked key across all tenants (409 `key_conflict`). If the
  tenant already has 256 key records (active or revoked), creation returns 409
  `key_limit_exceeded`. On success, returns HTTP 201 with
  `Cache-Control: no-store`, `Pragma: no-cache`, and:

  ```json
  {
    "id": "key-0123456789abcdef",
    "key": "tt_key-0123456789abcdef_<43-character-secret>",
    "enabled": true,
    "roles": ["chat-user"]
  }
  ```

- **Rotate (`POST /v1/keys/:keyId/rotate`)**: accepts no body (or `{}` with
  `Content-Type: application/json`, 4,096-byte limit). Validates `:keyId`
  against `^[a-z0-9-]{1,32}$` (400 `invalid_request` if malformed). If `:keyId`
  does not exist or belongs to another tenant, returns the uniform HTTP 404
  `key_not_found` (`param: "keyId"`). If the key is already revoked
  (`enabled: false`), returns HTTP 409 `key_revoked`. Otherwise generates a
  fresh 256-bit secret, replaces the stored SHA-256 digest in place while
  preserving `id` and `roles`, and returns HTTP 200 with
  `Cache-Control: no-store`, `Pragma: no-cache`, and `{ id, key, enabled: true, roles }`.
  The previous secret fails authentication with 401 immediately.
- **Revoke (`POST /v1/keys/:keyId/revoke`)**: accepts no body (or `{}` with
  `Content-Type: application/json`, 4,096-byte limit). Validates `:keyId` format
  (400) and same-tenant ownership (uniform 404 `key_not_found` with
  `param: "keyId"` if missing or cross-tenant). Marks the key record
  `enabled: false` while retaining its tombstone record so its `keyId` and
  digest cannot be reused, and returns HTTP 200 with
  `{ id, enabled: false, roles }` (no `key` or `hash`). Revoking an
  already-revoked key is idempotent and returns the same HTTP 200 envelope.
  Self-rotation and self-revocation are supported.
- **Concurrency and shutdown**: lifecycle mutations are serialized in process.
  During graceful shutdown (`SIGINT`/`SIGTERM`), the gateway refuses new key
  mutations with HTTP 503 `gateway_busy` and waits for any active persistence
  write to complete within `SHUTDOWN_GRACE_MS`.

#### Teams

A tenant may define up to 64 teams. Teams are stored as an optional `teams`
array on each tenant in the same `TENANT_KEYS_FILE` document, and a key may carry
an optional `teamId` referencing a team in its own tenant. Membership is derived
from the authenticated key record; data-plane requests cannot establish team scope.

Team administration requires a virtual key whose enabled roles grant
`teams.manage`. Endpoints:

- `GET /v1/teams` — list the caller's tenant's teams.
- `POST /v1/teams` — create a team (`{"name": "...", "id"?: "..."}`).
- `PATCH /v1/teams/:teamId` — rename a team (`{"name": "..."}`).
- `DELETE /v1/teams/:teamId` — delete an empty team (409 `team_not_empty`
  otherwise).
- `POST /v1/keys/:keyId/team` — assign or unassign a key's team
  (`{"teamId": "<id>" | null}`).
- `POST /v1/keys` accepts an optional `teamId`.

Team identifiers match `^[a-z0-9-]{1,32}$`, names are non-blank and at most 128
characters, and `enabled` is an explicit boolean. Duplicate IDs, unknown fields,
and cross-tenant references are rejected at startup and mutation time. Requests
are limited to 4,096 UTF-8 bytes and require `application/json`.

Team mutations require `TENANT_KEYS_FILE` and return 503
`team_lifecycle_unavailable` otherwise. They reuse the atomic write, serialized
mutation queue, snapshot swap, and graceful-shutdown drain of virtual-key
lifecycle mutations.

Registry shape addition:

```json
{
  "teams": [{ "id": "team-platform", "name": "Platform", "enabled": true }],
  "keys": [
    {
      "id": "key-0123456789abcdef",
      "hash": "<64 lowercase hex characters>",
      "enabled": true,
      "roles": ["chat-user"],
      "teamId": "team-platform"
    }
  ]
}
```

#### Tenant budgets

A tenant may carry one optional `budget` object in the same registry document
(`TENANT_KEYS` or `TENANT_KEYS_FILE`). This example is a complete, valid
registry:

```json
{
  "tenants": [
    {
      "id": "local",
      "name": "Local",
      "enabled": true,
      "budget": { "currency": "USD", "limitMicros": 5000000 },
      "roles": [
        {
          "id": "chat-user",
          "enabled": true,
          "permissions": ["chat.completions.create"]
        }
      ],
      "keys": [
        {
          "id": "key-0123456789abcdef",
          "hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          "enabled": true,
          "roles": ["chat-user"]
        }
      ]
    }
  ]
}
```

- **Currency constraint**: `budget.currency` must be a supported ISO currency
  code and must equal the single currency of the deployment catalog. A budget
  with any other currency fails startup before the HTTP listener opens, with a
  value-free diagnostic naming only `TENANT_KEYS` or `TENANT_KEYS_FILE` and the
  `registry.tenants[i].budget.currency` field path — never the currency value,
  the amount, or the tenant identifier.
- **Shape**: `budget` is an object with exactly `currency` and `limitMicros`.
  `limitMicros` must be a safe non-negative integer of micros; a non-object
  value, a negative, fractional, or unsafe limit, or any unknown field fails
  startup the same way. A `limitMicros` of `0` is accepted and denies every
  request whose projection is positive.
- **Scope**: the budget belongs to the tenant only. Every key of that tenant —
  including keys assigned to a team — draws from the same single counter, and
  no key-, team-, or deployment-scoped budget exists. Client-supplied body,
  header, query, path, key, or team identifiers never select a budget.
- **Absent means unlimited**: a tenant without a `budget` field is not
  budget-limited in this slice, and no budget ledger entry is created for it.
- **Restart semantics**: budget counters are process-lifetime memory.
  Consumption resets to zero on every restart while the configured limit
  reloads from the registry. Changing a budget therefore requires editing the
  registry and restarting; there is no budget read or write endpoint and no
  budget environment variable.
- **Rollback**: remove every `budget` field from the registry before starting
  a pre-budget binary — older validators reject unknown tenant fields and fail
  startup while a `budget` field is present.

#### Bootstrap, migration, and rollback

1. **In-memory mode**: existing deployments that set only `TENANT_KEYS` continue
   to start without changes; `POST /v1/keys*` returns 503
   `key_lifecycle_unavailable`.
2. **Enabling durable key lifecycle**:
   - Define a role granting `"keys.manage"` (for example `key-admin`) in the
     tenant's `roles` array in `TENANT_KEYS` and assign it to an initial
     bootstrap key.
   - Set `TENANT_KEYS_FILE` to a writable path (for example
     `./data/tenant-keys.json`).
   - Start the service; when `TENANT_KEYS_FILE` does not exist yet, startup
     validates `TENANT_KEYS` and atomically bootstraps `TENANT_KEYS_FILE` with
     mode `0600`. On subsequent restarts, `TENANT_KEYS_FILE` takes precedence
     over `TENANT_KEYS`.
   - Use the bootstrap key to create workload keys (`POST /v1/keys`), rotate
     keys (`POST /v1/keys/:keyId/rotate`), or decommission the bootstrap key
     (`POST /v1/keys/:keyId/revoke`).
3. **Rollback constraint**: rolling back to the `rbac` binary requires unsetting
   `TENANT_KEYS_FILE`, removing `"keys.manage"` from role `permissions` in
   `TENANT_KEYS` (because the `rbac` parser accepts only
   `chat.completions.create`), and supplying active key digests in
   `TENANT_KEYS`. Rolling back to a pre-RBAC binary additionally requires
   removing the `roles` fields from tenants and keys.

## Provider credentials

Provider credentials are gateway- and deployment-owned control-plane secrets. They
are stored in a separate encrypted file configured by `PROVIDER_CREDENTIALS_FILE`
and referenced by a deployment's optional `credentialId`. They are never
tenant-scoped, client-supplied, or available over HTTP.

### Configuration

All three `PROVIDER_CREDENTIALS_*` variables must be absent together or present
together. The master-key value is a JSON object of 1–4 key IDs mapped to
base64url 256-bit keys; the active ID must be a member of that ring. Startup
validates the credential file before opening the HTTP listener and fails closed
with a non-zero exit status on any missing, malformed, over-bound, or
unreferenceable store.

Generate a 256-bit master key:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

### Provisioning

Plaintext is accepted only through standard input, never command-line arguments
or environment values. Writes are atomic with mode `0600`.

```sh
printf '%s' "$PROVIDER_SECRET" | bun run credential:encrypt -- --id cred-primary
```

The command prints only the credential ID. Re-running it with the same ID
replaces the stored secret. The credential file must contain 1–256 credentials,
each secret 1–4096 UTF-8 bytes with no NUL, CR, LF, or surrounding whitespace.

### Verification

```sh
bun run credential:verify
```

The command authenticates every record and prints only a count, such as
`verified 2 credentials`. It reports a value-free failure if any record cannot
be authenticated.

### Credential-value rotation

Re-run `credential:encrypt` with the same ID and the new secret, run
`credential:verify`, and restart the gateway. The previous ciphertext is
replaced atomically.

### Master-key rotation

1. Add the new key to `PROVIDER_CREDENTIALS_MASTER_KEYS` and make it active.
2. Restart so the ring is loaded.
3. Run `bun run credential:rewrap` to re-encrypt every record under the active
   key with a fresh IV.
4. Remove the old key from the ring.
5. Restart.

If rewrap has not completed, keep the old key in the ring so startup remains
valid. Keep 1–4 keys in the ring at all times.

### Restart and rollback

Credentials are loaded once at startup; provisioning and rewrap are offline
operations, so a restart is required after any change. To roll back, remove
`credentialId` from deployments, unset the three credential variables, and
restart. The encrypted file contains no plaintext and may remain on disk.

### Exclusions

There are no HTTP credential administration endpoints. Credential provisioning,
verification, and rewrap are offline commands only.

## Mock chat completions

`POST /v1/chat/completions` accepts the following strict subset and requires a
valid tenant virtual key authorized for `chat.completions.create`. The only
model alias is `mock-chat`; every request is evaluated against the deployment
catalog and served by the first eligible deterministic mock deployment without
external network access. Omitting `stream` or sending `"stream":false` returns
one JSON completion; sending `"stream":true` returns a Server-Sent Events
stream.

| Field                   | Accepted value                                                         |
| ----------------------- | ---------------------------------------------------------------------- |
| `model`                 | Required exact string `mock-chat`                                      |
| `messages`              | Required array of 1–128 messages                                       |
| `messages[].role`       | `system`, `user`, or `assistant`                                       |
| `messages[].content`    | Non-blank text string, preserved exactly                               |
| `max_completion_tokens` | Optional integer from 1 through 8192, mapped to a neutral output limit |
| `stream`                | Optional boolean; `false` or omitted selects JSON, `true` selects SSE  |
| `stream_options`        | Optional object containing only boolean `include_usage`                |

Only the listed root and message fields are accepted. Explicit nulls, type
coercion, and unsupported fields are rejected, including `max_tokens`, `n`,
`temperature`, `tools`, `response_format`, message `name`, and client-supplied
tenant or role identifiers. `stream_options` is invalid unless `stream` is
exactly `true`; an unknown `stream_options` field or a non-boolean
`include_usage` is likewise rejected with 400 `invalid_request` before any
adapter invocation. `stream` selects the transport only and never enters the
neutral request.

Requests must use `application/json` with an optional UTF-8 charset, with no
compression (`identity` encoding is accepted). The body limit is 65,536 UTF-8
bytes inclusive. Each application instance admits at most 64 active adapter
invocations; a streaming request holds its permit for the full lifetime of its
event iterator, and extra valid requests fail immediately with no queue or
retry. This bounds generation work, rather than all inbound sockets or
transport buffers.

### Deployment eligibility

The gateway keeps an ordered in-process catalog of candidate deployments. A
deployment is eligible only when all of these hold:

- its explicit `enabled` fact is `true`;
- it declares every required capability — `generation` always, plus `streaming`
  when the request selects SSE — and its adapter exposes the matching operation;
- its context window is at least the request's conservative context estimate.

The context estimate is the sum of each message's UTF-8 byte length, four tokens
per message for framing, and `max_completion_tokens`, or 8192 tokens when the
limit is omitted. Byte length is an upper bound on content tokens, so the
estimate errs toward exclusion rather than context overflow. The default mock
deployment declares `generation` and `streaming`, is enabled, and has a 131,072
token context window, so every request accepted by the field table above remains
eligible.

Selection is cost-aware: among eligible deployments, the one with the lowest
estimated request cost is selected. The request-cost estimate uses input tokens
equal to the sum of each message's UTF-8 byte length plus four tokens per
message, output tokens equal to `max_completion_tokens` or 8192 when omitted,
and zero cache-read tokens. All configured rates use `micros_per_million_tokens`
in one consistent currency and unit per catalog. When estimated costs are equal,
the deployment with the earliest validated catalog position wins; provider
identity, request content beyond the estimate, randomness, and wall-clock time do
not break ties. Health, availability, and circuit state default to available,
healthy, and closed and do not exclude deployments in this slice. A known model
with no eligible deployment returns 503
`deployment_unavailable` before admission, consumes no admission permit, and
invokes no adapter. An unknown model still returns 404 `model_not_found`.

### Budget enforcement

When the authenticated tenant declares a `budget` (see
[Tenant budgets](#tenant-budgets)), the gateway reserves a conservative
projection of the request cost from that tenant's single counter after
authentication, authorization, validation, model resolution, eligibility, and
credential resolution, and before the closing and admission checks:

- **Projection.** Estimated input tokens are priced at the greater of the
  input and cache-read rates, estimated output tokens at the output rate, and
  the exact `BigInt` total rounds up once to whole micros. A projection that
  cannot be represented safely is denied as `budget_exhausted` rather than
  admitted with an under-estimate.
- **Reservation.** One reservation covers the whole request: retries and
  fallbacks reuse it, a denied request consumes no admission permit and
  invokes no adapter, and a request that loses the closing or admission check
  returns its reservation before the response is written.
- **Settlement.** A completed generation settles exactly once from its
  accounting record: a present cost consumes itself and refunds the
  difference, a completed record with unknown cost consumes the full
  reservation, and every other outcome — adapter failure, invalid output,
  deadline, client disconnect, or shutdown — refunds it in full. An actual
  cost above the reservation is recorded unclamped, so later requests are
  denied until restart.
- **Isolation and parity.** Scope derives only from the authenticated
  tenant: body, header, query, path, key, and team identifiers never select a
  counter, and a team key consumes its tenant's budget. Successful responses,
  frames, statuses, and headers are byte-identical to a tenant without a
  budget, and no limit, consumption, remaining amount, or currency appears on
  the wire.

Precedence on this endpoint is fixed: 401 → 403 → 400/404/413/415 → 503
`deployment_unavailable` or `credential_unavailable` → 429 `budget_exhausted`
→ 503 `gateway_busy`. A budget denial therefore wins over `gateway_busy`,
while `deployment_unavailable` and `credential_unavailable` win over the
budget because no price exists to reserve against. The response carries only
the fixed envelope from the table below, and no budget value is logged.

### Usage telemetry

Completed generations leave the request path through one bounded, at-most-once
pipeline to an optional append-only local file. Telemetry is disabled unless
`USAGE_TELEMETRY_FILE` is set; when disabled, the process creates no queue,
timer, handle, or file.

- **Event.** Exactly one event is derived from each completed accounting
  record, after the record exists. Failed, partial, aborted, timed-out,
  disconnected, and shut-down requests create no record and therefore no
  event. Each line is one JSON object with the fixed envelope
  `{"version":1,"type":"usage"}` plus only the record's `tenantId`, `keyId`,
  optional `teamId`, `deploymentId`, `stream`, optional `usage`, and optional
  `cost`. Prompts, completions, messages, headers, credentials, and request
  bodies never appear. Optional fields stay absent rather than defaulting to
  zero; a present cost is copied verbatim and never repriced.
- **Delivery.** Events enter a fixed-capacity FIFO queue of 1024 in enqueue
  order and are written in batches of at most 64, flushing when a batch is full
  or after 250 ms, whichever comes first. The pipeline keeps at most one write
  in flight and uses one unref'd flush timer that exists only while work is
  pending. Enqueueing is synchronous and performs no I/O; a slow or hung sink
  never delays or alters a response, SSE frame, status code, header, or error
  classification.
- **Overload and failures.** Delivery is at-most-once: nothing is retried or
  replayed. A full queue drops the newest event. A rejected batch is lost.
  A serialized event above 8 KiB is dropped rather than written in part. Once
  the file reaches 64 MiB, a batch that would exceed the cap is dropped whole
  and counted; the gateway never truncates, rotates, or deletes the file.
  Restart with a fresh or rotated file to resume appending from its current
  size.
- **Reconciliation.** The in-process snapshot exposes only the numeric
  counters `enqueued`, `delivered`, `dropped`, `failed`, and `queued`
  (`enqueued = delivered + dropped + failed + queued + in-flight`). Each failed
  batch emits one fixed count-only diagnostic, and shutdown emits one
  count-only summary such as
  `Usage telemetry closed: enqueued=12 delivered=12 dropped=0 failed=0`.
  No identifier, amount, path, prompt, completion, or credential is logged.
- **Lifecycle.** The file is created with owner-only mode `0600` and opened
  before the HTTP listener. An unopenable path fails startup with the fixed
  diagnostic `Invalid runtime configuration: USAGE_TELEMETRY_FILE`, naming
  only the variable. Shutdown stops enqueueing, cancels the flush timer, drains
  the bounded remainder (at most 16 writes), and closes the sink once within
  the existing `SHUTDOWN_GRACE_MS`; late events are dropped and counted.
  Listener closure and exit-status behavior are unchanged.
- **Enable and roll back.** Set `USAGE_TELEMETRY_FILE=/var/lib/tokentoll/usage.jsonl`
  (a writable path) and restart. Inspect the file with standard JSON Lines
  tools; each completed generation adds one line. To roll back, unset the
  variable or revert the code and delete the file if it is no longer wanted;
  the previous binary ignores the variable, the file is inert, and request
  behavior is unchanged.

### Non-streaming example

```sh
curl http://127.0.0.1:3000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKENTOLL_KEY" \
  -d '{"model":"mock-chat","messages":[{"role":"user","content":"Hello"}],"max_completion_tokens":16,"stream":false}'
```

The response has a unique `chatcmpl-` id, an integer Unix-seconds `created`
timestamp, `object: "chat.completion"`, `model: "mock-chat"`, one choice at index
0 with assistant content `Mock response.` and `finish_reason: "stop"`, and usage:

```json
{
  "prompt_tokens": 1,
  "completion_tokens": 1,
  "total_tokens": 2,
  "prompt_tokens_details": { "cached_tokens": 0 }
}
```

This content and usage are fixed synthetic fixture data, independent of the
submitted messages. They do not represent real inference or measured tokens.
The wire boundary also translates neutral `length` and `content_filter` finish
reasons. Prompt usage includes cached input; cached tokens are not added again
to the total. Completion content is limited to 8192 UTF-8 bytes and the entire
serialized success body to 65,536 bytes; overflow is rejected without
truncation.

### Streaming example

```sh
curl -N http://127.0.0.1:3000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKENTOLL_KEY" \
  -d '{"model":"mock-chat","messages":[{"role":"user","content":"Hello"}],"stream":true,"stream_options":{"include_usage":true}}'
```

`curl -N` disables client buffering so frames print as they arrive. In the
output below, `chatcmpl-<uuid>` and `<unix-seconds>` are placeholders for
volatile values: each stream generates one fresh `chatcmpl-` id and one
Unix-seconds `created` timestamp and repeats both unchanged in every chunk.

```text
data: {"id":"chatcmpl-<uuid>","object":"chat.completion.chunk","created":<unix-seconds>,"model":"mock-chat","choices":[{"index":0,"delta":{"content":"Mock "},"finish_reason":null}]}

data: {"id":"chatcmpl-<uuid>","object":"chat.completion.chunk","created":<unix-seconds>,"model":"mock-chat","choices":[{"index":0,"delta":{"content":"response."},"finish_reason":null}]}

data: {"id":"chatcmpl-<uuid>","object":"chat.completion.chunk","created":<unix-seconds>,"model":"mock-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: {"id":"chatcmpl-<uuid>","object":"chat.completion.chunk","created":<unix-seconds>,"model":"mock-chat","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2,"prompt_tokens_details":{"cached_tokens":0}}}

data: [DONE]
```

### Streaming behavior

- **Headers and framing.** A streaming response uses HTTP 200 with
  `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache`,
  and no compression. Every frame is `data: <json>\n\n` and the terminal frame
  is `data: [DONE]\n\n`. Headers commit only with the first frame, so a
  provider, validation, or deadline failure before that point is answered with
  the JSON status table below instead; a client that disconnects first receives
  no SSE body.
- **Chunk shape.** Every chunk carries `object: "chat.completion.chunk"`, one
  `chatcmpl-` id, an integer Unix-seconds `created`, and `model: "mock-chat"`,
  identical across the whole stream. Content arrives as
  `choices: [{"index":0,"delta":{"content":"<text>"},"finish_reason":null}]`,
  and exactly one finish chunk follows with `delta: {}` and the finish reason.
  No deployment, provider, or adapter metadata appears. The default mock emits
  the two content deltas `Mock ` and `response.` — concatenating to
  `Mock response.` — and finishes with `stop`. Streamed content and usage are
  the same fixed synthetic fixture data as the non-streaming response, not
  measured inference.
- **Usage selection.** With `"include_usage":true`, exactly one usage chunk
  with `choices: []` follows the finish chunk and precedes `[DONE]`, using the
  same usage mapping as the JSON response. When `include_usage` is absent or
  `false`, no usage chunk is emitted even though the adapter's usage event is
  still validated. If usage was requested and the stream completes without
  one, the stream ends with `invalid_provider_response` and no `[DONE]`.
- **Mid-stream failures.** After the first frame has committed, an adapter,
  validation, deadline, or shutdown failure emits exactly one
  `data: {"error":{...}}\n\n` frame with the same fixed envelope, type, and
  code as the table below; the HTTP status stays 200 and the response closes
  without `[DONE]`. A deadline that expires after content emits
  `upstream_timeout`, and shutdown emits `internal_error`. A client
  disconnect instead aborts the adapter work and ends the stream quietly with
  no frame — the vanished client cannot receive one. Frames contain no
  exception messages, submitted values, provider payloads, or credentials. A
  stream that ends without `[DONE]` is incomplete; a cancelled or failed
  stream gets no fabricated completion marker or usage counts.
- **Bounds and backpressure.** Streamed content totals at most 8192 UTF-8
  bytes across all deltas: reaching exactly that limit completes normally,
  while the next delta that would exceed it ends the stream with
  `invalid_provider_response`, without `[DONE]` and without emitting the
  overflowing delta. Each serialized frame is at most 65,536 UTF-8 bytes. At
  most one frame is in flight at a time — the next adapter event is read only
  after the current frame has drained — so a slow consumer pauses the stream
  instead of growing a buffer. `GET /health` is independent of the
  64-invocation cap.
- **Deadline and shutdown.** `REQUEST_TIMEOUT_MS` (default `30000`; see the
  runtime configuration table) applies from admission to every streaming
  request. On expiry the adapter work is aborted and the stream terminates
  through the applicable error path — the JSON status table before the first
  frame, one error frame after it — and the deadline timer is cleared on every
  exit path. The non-streaming path uses no timer. On `SIGINT` or `SIGTERM`,
  active streams are aborted and end without `[DONE]`, their permits are
  released, and the HTTP listener closes within `SHUTDOWN_GRACE_MS`.

Errors use exactly `{"error":{"message":"<fixed safe message>","type":"<type>","param":null,"code":"<code>"}}`.
Only `model_not_found` uses `param: "model"` and `key_not_found` uses
`param: "keyId"`. Submitted values and adapter diagnostics are excluded, and no
retry instructions are emitted. The same envelope, type, and code appear inside
the SSE error frame after a streaming response has committed.

| HTTP | Type                    | Code                        | Meaning                                       |
| ---- | ----------------------- | --------------------------- | --------------------------------------------- |
| 400  | `invalid_request_error` | `invalid_request`           | Invalid input or malformed JSON               |
| 401  | `invalid_request_error` | `invalid_api_key`           | Missing or invalid tenant key                 |
| 403  | `permission_error`      | `permission_denied`         | Authenticated key lacks permission            |
| 404  | `invalid_request_error` | `model_not_found`           | Unknown model in a valid request              |
| 404  | `invalid_request_error` | `key_not_found`             | Unknown or cross-tenant `keyId`               |
| 409  | `invalid_request_error` | `key_conflict`              | Key identifier already exists                 |
| 409  | `invalid_request_error` | `key_revoked`               | Cannot rotate a revoked key                   |
| 409  | `invalid_request_error` | `key_limit_exceeded`        | Tenant has reached the 256-key bound          |
| 413  | `invalid_request_error` | `request_too_large`         | Request byte limit exceeded                   |
| 415  | `invalid_request_error` | `unsupported_media_type`    | Unsupported media, charset, encoding          |
| 429  | `rate_limit_error`      | `upstream_rate_limited`     | Adapter reports a rate limit                  |
| 429  | `insufficient_quota`    | `budget_exhausted`          | Tenant budget exhausted, nothing else         |
| 500  | `server_error`          | `internal_error`            | Unexpected exception or persistence failure   |
| 502  | `server_error`          | `upstream_error`            | Adapter reports provider failure              |
| 502  | `server_error`          | `invalid_provider_response` | Invalid or oversized adapter output           |
| 503  | `server_error`          | `upstream_unavailable`      | Adapter reports unavailability                |
| 503  | `server_error`          | `deployment_unavailable`    | Known model has no eligible target            |
| 503  | `server_error`          | `key_lifecycle_unavailable` | Key lifecycle requires `TENANT_KEYS_FILE`     |
| 503  | `server_error`          | `gateway_busy`              | Local active-call cap or shutdown in progress |
| 504  | `server_error`          | `upstream_timeout`          | Adapter timeout or request deadline           |

Excluded from this milestone, as later roadmap scope: live providers,
retries and fallback, circuit breaking, health and
readiness signals, multi-node distributed storage, tenant or role CRUD APIs,
key listing or read endpoints, teams, tenant quotas, telemetry, caching,
guardrails, benchmarks, resumable streams, multiple choices, tool calls,
heartbeats, and compression. The health endpoint and
graceful signal shutdown remain available. Throughput and latency objectives
remain unverified.

## Development

```sh
bun run format:check
bun run lint
bun run typecheck
bun run test
bun run build
bun run check
```

`bun run check` is the non-mutating aggregate verification command.

## Documentation

- [Vision](docs/vision.md)
- [Requirements](docs/requirements.md)
- [Architecture](docs/architecture.md)
- [Roadmap](docs/roadmap.md)
- [Architecture decisions](docs/adr/README.md)
