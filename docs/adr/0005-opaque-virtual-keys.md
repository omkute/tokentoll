---
status: proposed
---

# ADR-0005: Authenticate with opaque tenant virtual keys

## Context

M6 must establish trusted tenant identity before RBAC, accounting, quotas, and provider-credential protection can rely on it. The repository has no persistence, identity provider, or signing infrastructure, and the first slice is config-backed. The decision must still satisfy FR-009, SEC-001, SEC-002, and SEC-003 without pretending a persistent key lifecycle has been approved.

## Decision

The gateway authenticates chat requests with an opaque bearer virtual key of the form `tt_<keyId>_<secret>`. The `keyId` is public and selects a key record; the secret is a 256-bit random value encoded as base64url. Only the lowercase SHA-256 hex digest of the secret is stored. The hash is compared in constant time, and the tenant identity is derived only from the resolved key record.

Every credential failure returns one fixed HTTP 401 `invalid_api_key` envelope before body parsing, deployment eligibility, or admission. Plaintext keys, authorization headers, and digests are never logged or returned. The first slice keeps the tenant/key registry in `TENANT_KEYS` startup configuration and requires a restart to change it.

## Consequences

- No signing-key distribution or JWT validation infrastructure is needed, and a key can be revoked by removing its registry record.
- SHA-256 is appropriate only because secrets are generated with 256-bit entropy. Human-chosen or low-entropy keys would require a slow password hash and a migration.
- Static configuration does not provide a durable control plane. Tenant provisioning, key rotation, revocation, and persistence remain deferred to later M6 changes.
- RBAC roles, authorization decisions, provider-credential encryption, and tenant-aware routing policy are not approved by this ADR.
- This ADR does not authorize application changes by itself. The `tenant-identity` OpenSpec change carries the implementation and verification.
