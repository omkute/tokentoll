# Design

## Context

See `proposal.md` for motivation. The repository already has a mutable, file-backed tenant registry (`src/domain/tenant-identity.ts`) with atomic JSON writes (`src/domain/json-file-storage.ts`), a closed RBAC permission catalog (`chat.completions.create`, `keys.manage`), and tenant-scoped HTTP control-plane routes under `src/http/keys.ts`. Team support is the remaining M6 capability and must reuse these seams rather than introduce new storage, identity, or authorization mechanisms.

## Goals / Non-Goals

**Goals:**

- Add tenant-scoped team records and key membership to the existing registry document.
- Derive team identity from the authenticated key record and expose it in the frozen tenant context.
- Add `teams.manage` to the closed permission catalog and gate team endpoints with it.
- Add team administration HTTP endpoints that reuse atomic persistence, serialized mutations, and graceful shutdown.
- Keep all team state in the existing `TENANT_KEYS_FILE` (or in-memory `TENANT_KEYS`) with no new environment variable.
- Keep data-plane authentication and authorization at zero disk I/O.

**Non-Goals:**

- Per-team authorization scoping beyond tenant scope (deferred; see Open Questions).
- Team-based deployment eligibility, routing, or policy enforcement (routing changes excluded).
- Tenant or role CRUD, key listing/read endpoints, provider credentials, budgets, quotas, telemetry, and rate limiting.
- A separate versioned envelope for the tenant registry.

## Decisions

### 1. Team records live in the existing tenant registry document

**Options considered:**

- **Option A (Recommended): Add an optional `teams` array to each tenant in the same `TENANT_KEYS_FILE` document, plus optional `teamId` on each key.** Reuses the existing parser, atomic write, mutation lock, and snapshot swap with no new storage seam or environment variable.
- **Option B: Separate `TEAMS_FILE`.** Rejected because it would require cross-file referential validation, two persistence paths, and two bootstrap flows, duplicating the virtual-key lifecycle machinery for no behavioral benefit.
- **Option C: Store teams in provider-credentials envelope.** Rejected because credentials are deployment-owned and unrelated to tenant grouping.

**Rationale:** Option A keeps one source of truth and one mutation lock. Optional fields preserve backward compatibility: registries without `teams` load with an empty list, and keys without `teamId` are unassigned. This implements the `Tenant-scoped team records` and `Persistence and hot-path separation for teams` requirements.

### 2. Membership is stored on the key, not on the team

**Options considered:**

- **Option A (Recommended): Store `teamId` on the virtual-key record; team records do not list members.** Membership is computed by filtering keys by `teamId`. Creating, rotating, or revoking a key only touches that key's record; assigning a key updates one field.
- **Option B: Store `keyIds` on the team record.** Rejected because key creation, rotation, and revocation would need to update team records too, creating multi-record writes and partial-failure risk under the single mutation lock.

**Rationale:** Option A minimizes write scope and makes `teamId` part of the immutable snapshot swap, so authentication immediately observes membership changes. Deletion safety is enforced by counting keys whose `teamId` matches before allowing `DELETE`. This implements `Team membership is derived from the virtual key` and `Team membership survives key lifecycle`.

### 3. Team identity is derived from the authenticated key

**Options considered:**

- **Option A (Recommended): Extend `TenantContext` with an optional `teamId` resolved from the key record in the current snapshot.** No client input is read.
- **Option B: Resolve team membership at request time from a separate lookup.** Rejected because it duplicates state and risks divergence from the snapshot.

**Rationale:** Option A keeps identity derivation in the one place that already resolves tenant and key, and keeps the hot path at O(1) in-memory lookup. Client-supplied team identifiers are rejected by the existing unknown-field validation. This implements `Trusted team identity`.

### 4. Authorization reuses `teams.manage` in the closed catalog

**Options considered:**

- **Option A (Recommended): Add `teams.manage` to `PERMISSION_CATALOG` and gate all team endpoints with it, tenant-scoped.** Consistent with the rbac decision that each new operation declares its permission explicitly.
- **Option B: Reuse `keys.manage` for team administration.** Rejected because it conflates key administration with team administration and prevents least-privilege separation between key admins and team admins.
- **Option C: Add per-team scoping to `teams.manage`.** Deferred; see Open Questions. The catalog entry remains tenant-scoped in this slice.

**Rationale:** Option A preserves the closed-catalog discipline and gives operators a distinct permission for teams. This implements `Team administration authorization` and the `rbac` modified requirements.

### 5. Team endpoints are tenant-scoped HTTP control plane

**Options considered:**

- **Option A (Recommended): In-process HTTP endpoints under `/v1/teams` and `/v1/keys/:keyId/team`, authenticated and authorized like `/v1/keys`.** Reuses the existing error pipeline and 401/403 precedence.
- **Option B: Offline CLI only.** Rejected because an out-of-process CLI cannot update a running gateway's in-memory snapshot, so team changes would not take effect immediately.
- **Option C: Extend `POST /v1/keys` only.** Rejected because rename, delete, and reassignment require dedicated endpoints to be usable.

**Rationale:** Option A keeps immediate enforcement and consistency with virtual-key lifecycle. Team mutations require durable storage and return 503 `team_lifecycle_unavailable` otherwise, mirroring `key_lifecycle_unavailable`. This implements `Team administration endpoints` and `Cross-tenant team isolation`.

### 6. Deletion safety and bounds

- Teams are deleted only when no key references them; otherwise the endpoint returns 409 `team_not_empty`. This avoids implicit membership mutation during deletion.
- At most 64 teams per tenant; team IDs match the existing `^[a-z0-9-]{1,32}$` pattern; names are non-blank and at most 128 characters.
- All team mutations share the existing serialized mutation lock and atomic write, so shutdown already drains them.

### 7. No separate registry version field

The tenant registry remains unversioned, consistent with prior M6 slices. Schema evolution is expressed through required/optional fields and strict validation. A future slice that needs versioning can add it without breaking this one.

## Risks / Trade-offs

- **Registry shape is breaking for team users** -> Old binaries reject `teams` and `teamId` as unknown fields. Rolling back requires removing those fields or keeping the teams version. Documented in migration.
- **Revoked key tombstones retain `teamId`** -> Membership counts may include disabled keys. Acceptable for audit; operators can unassign before revoke if needed.
- **No per-team admin scoping** -> A `teams.manage` holder can administer all teams in its tenant. Per-team scoping is deferred; see Open Questions.
- **64-team cap may be low for large tenants** -> Chosen to bound memory and file size consistent with the 256-key cap; can be raised in a later slice if evidence warrants.
- **Team deletion blocks on members** -> Operators must reassign keys first. This avoids hidden mutations but adds a step.

## Migration Plan

1. Add `teams` arrays (possibly empty) and optional `teamId` on keys to `TENANT_KEYS` or `TENANT_KEYS_FILE`.
2. Add a role granting `teams.manage` to tenants that need team administration.
3. Deploy; startup validation rejects invalid references before the listener opens.
4. Roll back by removing `teams` and `teamId` fields and the `teams.manage` permission, or by keeping the teams version. Rolling back to a pre-teams binary with team fields present fails startup.

## Open Questions

- **Per-team administration scoping**: Should a key assigned to a team with `teams.manage` administer only that team, while an unassigned key administers all teams? Deferred because it requires team-aware authorization beyond the current tenant-scoped model and additional isolation tests. Current slice keeps `teams.manage` tenant-scoped.
- **Team enabled semantics**: Should a disabled team block new key assignments or also affect existing members? Current slice treats `enabled` as informational for teams; only keys and tenants gate authentication. Defer enforcement to a later slice if needed.<|end|><|start|>write to=assistant<|channel|>analysis<|message|>Created file successfully: openspec/changes/teams/design.md