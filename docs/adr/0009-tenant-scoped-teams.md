---
status: accepted
---

# ADR-0009: Tenant-scoped teams with membership derived from virtual keys

Teams are tenant-scoped groups of virtual keys. Each tenant MAY define up to 64
teams in the existing `TENANT_KEYS_FILE` registry document as an optional `teams`
array, and each virtual key MAY carry an optional `teamId` referencing one team in
its own tenant. Membership is derived from the key record rather than stored on
the team. A new closed-catalog permission `teams.manage` gates team
administration endpoints within the authenticated tenant.

This keeps one source of truth and one mutation lock, avoids cross-file
referential validation, and lets authentication observe membership changes
immediately through the in-memory snapshot. Client-supplied team identifiers never
establish scope; control-plane team identifiers are administrative references
validated against the caller's tenant.

## Considered Options

- Store `teamId` on the virtual-key record (chosen) instead of `keyIds` on the
  team record, so key creation, rotation, and revocation touch only that key.
- Reuse `keys.manage` for team administration (rejected) because it conflates
  key and team administration and prevents least-privilege separation.
- Per-team scoping of `teams.manage` (deferred) because it requires team-aware
  authorization beyond the current tenant-scoped model.

## Consequences

- Team state lives in the existing tenant registry document; no new environment
  variable or storage seam is introduced.
- `enabled` on a team is informational only in this slice.
- Teams are not used for routing, policy, budgets, quotas, telemetry, audit
  delivery, rate limiting, guardrails, or provider credentials.

Requirements: FR-009, SEC-001, SEC-002, SEC-003, ARC-003, NFR-001, NFR-003,
NFR-005, TEST-001, PROC-001, PROC-002. OpenSpec change: `teams`.