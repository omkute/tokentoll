# Implementation Review

## Scope reviewed

M6 `teams` slice: tenant-scoped team records, key-derived membership,
`teams.manage` permission, team administration HTTP endpoints, bounds,
persistence, shutdown, secrecy, and isolation.

## Findings

- **Tenant isolation:** Team operations derive tenant scope from the
  authenticated key. Cross-tenant key assignment returns `key_not_found`;
  unknown/cross-tenant teams return the uniform `team_not_found` envelope.
- **Team identity derivation:** `TenantContext.teamId` is resolved only from the
  authenticated key record. Client-supplied team identifiers are rejected by
  body validation and cannot establish scope. Team context is not returned or
  logged.
- **Persistence atomicity:** Team mutations reuse `commitSnapshot`, the serialized
  mutation chain, atomic file write, flush, rename, and snapshot swap. A simulated
  persistence failure returns HTTP 500 `internal_error` and leaves the in-memory
  snapshot unchanged. Restart reloads persisted team state.
- **Shutdown:** Team mutations share the registry mutation lock and `preClose`
  drain path established for virtual-key lifecycle mutations; an in-flight write
  completes before close and new mutations are rejected with `gateway_busy`.
- **Secrecy:** Responses and errors contain only fixed safe fields; no digests,
  credentials, file paths, tenant identifiers, or cross-tenant records are
  exposed.
- **Bounds:** At most 64 teams per tenant, team IDs match `^[a-z0-9-]{1,32}$`,
  names are non-blank and at most 128 characters, and control-plane bodies are
  limited to 4,096 bytes with UTF-8 `application/json`.

## Verification

- `bun run check`: exit 0 (674 tests pass, 0 fail, 2,512 expect() calls, 36 files).
- All team endpoints, including `GET /v1/teams`, require durable `TENANT_KEYS_FILE`
  backing and return 503 `team_lifecycle_unavailable` in in-memory mode.
- `openspec validate teams --strict`: valid.
- New tests: `test/teams-identity.test.ts`, `test/teams-http.test.ts`, plus
  additions to `test/proxy-errors.test.ts`.

## Open questions / deviations

- Per-team administration scoping and `enabled` enforcement remain deferred per
  the approved design.
- No additional runtime dependencies were introduced.