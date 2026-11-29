# Architecture Decision Records

ADRs record architectural choices that are costly to reverse, non-obvious without context, and made after a real tradeoff. Requirements and routine implementation details belong elsewhere.

## Convention

- Use `NNNN-short-slug.md` with the next sequential number.
- Start from [the template](template.md).
- Use status `proposed`, `accepted`, `deprecated`, or `superseded by ADR-NNNN`.
- A proposed ADR is not permission to implement. Approval changes its status to accepted.
- Link the governing requirement and relevant OpenSpec change. Keep the decision and rationale concise; include alternatives or consequences only when they prevent future confusion.

## Decision Register

### Accepted constraints

- [ADR-0001: Separate operational planes](0001-separate-operational-planes.md)
- [ADR-0002: Use provider-neutral contracts](0002-use-provider-neutral-contracts.md)
- [ADR-0003: Unify model deployments](0003-unify-model-deployments.md)
- [ADR-0004: Keep telemetry off the request path](0004-keep-telemetry-off-request-path.md)

These decisions are explicitly mandated by `requirements.txt`; the ADRs record their rationale and consequences rather than inventing new choices.

### Accepted decisions

- [ADR-0005: Authenticate with opaque tenant virtual keys](0005-opaque-virtual-keys.md)
- [ADR-0006: Authorize keys with tenant-scoped roles and a closed permission catalog](0006-tenant-scoped-key-rbac.md)
- [ADR-0007: Persist virtual-key lifecycle via atomic file snapshots and tenant-scoped RBAC](0007-persistent-virtual-key-lifecycle.md)
- [ADR-0008: Protect provider credentials with deployment-owned encrypted storage](0008-provider-credential-protection.md)
- [ADR-0009: Tenant-scoped teams with membership derived from virtual keys](0009-tenant-scoped-teams.md)
- [ADR-0014: Tenant-scoped in-memory budget reservation with conservative projection](0014-tenant-budget-reservation.md)

These decisions were accepted after their corresponding OpenSpec changes were implemented, reviewed, and archived.

### Proposed decisions

- [ADR-0010: Cost comparison model and deterministic tie-break](0010-cost-aware-routing.md)
- [ADR-0012: Request-scoped in-memory token accounting seam](0012-request-scoped-token-accounting.md)
- [ADR-0013: Configured post-completion cost with ceiling rounding and safe-integer bounds](0013-configured-post-completion-pricing.md)
- [ADR-0015: Bounded asynchronous usage telemetry to an append-only JSONL file](0015-asynchronous-usage-telemetry.md)

### Deferred decisions

- Exact OpenAI-compatible endpoints and fields.
- Multi-node persistence ownership and technology, including whether PostgreSQL has a role.
- Deployment platform and topology.
- Telemetry transport, storage, delivery guarantees, and reconciliation.
- Routing tie-breakers, retry/fallback idempotency, and circuit thresholds.
- Redis topology, rate-limit semantics, and cache safety/invalidation.
- Guardrail mechanisms and fail-open/fail-closed policies.
- Benchmark harness, scenarios, and acceptable error thresholds.

Deferred means intentionally undecided, not implicitly approved.
