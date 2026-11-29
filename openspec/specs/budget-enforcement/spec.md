# budget-enforcement Specification

## Purpose
Enforces a finite tenant-scoped financial budget with a conservative pre-invocation reservation, post-completion settlement from the trusted accounting record, and an in-memory ledger, without persistence, telemetry delivery, Redis, or response-shape changes.

## Requirements

### Requirement: Tenant budget configuration

A tenant's optional budget MUST be at most one finite budget with a supported ISO currency and a safe non-negative integer `limitMicros`. The budget is a single process-lifetime limit, not a periodic quota. A tenant without a budget is unlimited in this slice. Budgets MUST load from the tenant registry at startup and MUST NOT be mutable over HTTP.

#### Scenario: Valid budget is accepted

- **WHEN** a tenant defines `budget: { "currency": "USD", "limitMicros": 5000000 }` and the catalog uses USD
- **THEN** startup accepts the budget and the tenant is budget-limited

#### Scenario: Absent budget is unlimited

- **WHEN** a tenant omits the `budget` field
- **THEN** startup accepts the tenant and requests for that tenant are not budget-limited in this slice

#### Scenario: Invalid budget is rejected

- **WHEN** a tenant budget has an unsupported currency, a negative, fractional, or unsafe limit, a non-object value, or an unknown field
- **THEN** startup fails before an HTTP listener is opened and the diagnostic names the field path without the amount or tenant identifier

#### Scenario: Budget currency must match the catalog

- **WHEN** a tenant budget uses a different currency from the single catalog currency
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Budget survives registry mutations and restart

- **WHEN** a key or team mutation rewrites the registry and the process restarts
- **THEN** the tenant budget is preserved and reloaded

### Requirement: Trusted budget scope

Budget scope SHALL derive only from the `tenantId` in the trusted tenant context established by authentication. `keyId`, `teamId`, request body, header, query, and path values SHALL NOT establish or alter budget scope. One counter SHALL represent one tenant.

#### Scenario: Key and team identifiers do not change scope

- **WHEN** a request supplies a key, team, or tenant identifier in its body, headers, query, or path
- **THEN** budget scope remains the authenticated tenant and no supplied identifier selects another counter

#### Scenario: Team-assigned key uses the tenant budget

- **WHEN** a key carrying a `teamId` makes a request
- **THEN** the request consumes the tenant budget and no team-specific counter exists

#### Scenario: Cross-tenant isolation

- **WHEN** tenant A exhausts its budget
- **THEN** tenant B requests remain unaffected

### Requirement: Pre-invocation reservation

After authentication, authorization, validation, model resolution, eligibility, and credential resolution, and before admission or adapter invocation, the gateway SHALL reserve a conservative projected cost for the initially selected deployment. A request whose reservation would exceed the tenant limit SHALL be denied before admission.

#### Scenario: Exact fit is allowed

- **WHEN** the remaining budget equals the projected cost
- **THEN** the reservation succeeds and the request proceeds

#### Scenario: One micro over is denied

- **WHEN** the remaining budget is one micro less than the projected cost
- **THEN** the request is denied and no adapter is invoked

#### Scenario: Denial consumes no admission permit

- **WHEN** the budget denies a request while all admission permits are held
- **THEN** the response is the budget exhaustion classification rather than `gateway_busy`

#### Scenario: Reservation precedes adapter invocation

- **WHEN** a request is admitted under a reservation
- **THEN** the adapter is invoked only after the reservation succeeds

### Requirement: Settlement and refund

A successful completed generation SHALL settle its reservation exactly once. A present accounting cost SHALL determine the consumed amount, and the unused reservation SHALL be refunded. If the actual cost exceeds the reservation, the difference SHALL be consumed as an overage without clamping, wrapping, or approximating. A present zero cost SHALL refund the full reservation.

#### Scenario: Actual cost below the reservation refunds the difference

- **WHEN** a generation reserves 1000 micros and its accounting cost is 600 micros
- **THEN** the tenant consumption increases by 600 micros and 400 micros are released

#### Scenario: Actual cost equals the reservation

- **WHEN** a generation reserves 1000 micros and its accounting cost is 1000 micros
- **THEN** the tenant consumption increases by 1000 micros and nothing is refunded

#### Scenario: Actual cost above the reservation records an overage

- **WHEN** a generation reserves 1000 micros and its accounting cost is 1200 micros
- **THEN** the tenant consumption increases by 1200 micros without clamping and later requests are denied until the budget is reset

#### Scenario: Zero cost refunds the reservation

- **WHEN** a completed generation has a present accounting cost of zero micros
- **THEN** the full reservation is released

#### Scenario: Settlement is idempotent

- **WHEN** settlement or release is attempted more than once for one reservation
- **THEN** only the first outcome changes consumption and later calls have no effect

### Requirement: Unknown cost and termination

When a completed generation has no accounting cost because usage was unknown or pricing failed, the full reservation SHALL be consumed rather than treated as zero. When no completed accounting record exists, the full reservation SHALL be released.

#### Scenario: Unknown streaming usage consumes the reservation

- **WHEN** a stream completes successfully without a usage event and creates an accounting record without a cost
- **THEN** the full reservation is consumed

#### Scenario: Pricing failure consumes the reservation

- **WHEN** a completed generation has validated usage but no cost because pricing failed closed
- **THEN** the full reservation is consumed

#### Scenario: Adapter failure releases the reservation

- **WHEN** an adapter fails before a completed generation
- **THEN** the full reservation is released and no cost is fabricated

#### Scenario: Client abort releases the reservation

- **WHEN** a client aborts a request before a completed accounting record exists
- **THEN** the full reservation is released

#### Scenario: Deadline or shutdown releases the reservation

- **WHEN** a request deadline expires or graceful shutdown aborts the request before completion
- **THEN** the full reservation is released

#### Scenario: Late settlement after release is ignored

- **WHEN** a reservation was released and a late completion attempts to settle it
- **THEN** consumption does not change

### Requirement: Concurrent reservation safety

Reservation check-and-mutation SHALL be synchronous and atomic within the process, so concurrent requests cannot reserve beyond the tenant limit. The ledger SHALL contain one entry per tenant with a configured budget, SHALL NOT grow at request time, and SHALL aggregate with exact `BigInt` arithmetic without wrap or clamp.

#### Scenario: Concurrent requests cannot both overspend

- **WHEN** two concurrent requests each need the full remaining budget
- **THEN** exactly one reservation succeeds and the other is denied

#### Scenario: Bounded concurrent reservations

- **WHEN** 64 concurrent requests reserve against a limit that fits only some of them
- **THEN** successful reservations never exceed the limit and denied requests consume nothing

#### Scenario: No lazy ledger growth

- **WHEN** requests complete for tenants with and without budgets
- **THEN** the ledger contains only the entries created at startup for tenants with configured budgets

### Requirement: In-memory ledger and restart

Budget counters SHALL be in-memory only. They SHALL perform no disk or network write, telemetry delivery, persistence, queueing, timer, worker, or handle creation. Consumption SHALL reset to zero on restart while the budget limit reloads from the registry. The ledger SHALL expose a narrow reserve/settle/release seam so a later implementation can replace the in-memory store without changing enforcement semantics.

#### Scenario: Restart resets consumption

- **WHEN** a process consumes part of a tenant budget, restarts, and reloads the same registry
- **THEN** the tenant consumption is zero and the same limit applies

#### Scenario: No I/O or handles on the hot path

- **WHEN** reservations and settlements run
- **THEN** no filesystem, network, timer, worker, queue, or handle operation occurs

#### Scenario: Shutdown does not drain budgets

- **WHEN** SIGINT or SIGTERM is received
- **THEN** shutdown does not wait on the budget ledger and exits within the configured grace period

### Requirement: Budget exhaustion classification

A denied request SHALL fail with the budget exhaustion classification defined by `openai-chat-completions` and SHALL invoke no adapter. The denial SHALL NOT expose a limit, remaining amount, currency, tenant, key, team, deployment, or other financial detail.

#### Scenario: Denied request invokes no adapter

- **WHEN** a request is denied by the budget ledger
- **THEN** no adapter method is called

#### Scenario: Denial stays free of financial detail

- **WHEN** a budget denial is returned or logged
- **THEN** the response and logs contain only the fixed error fields and no financial value or tenant identifier

### Requirement: Response and lifecycle parity

Budget enforcement SHALL NOT change successful response fields, SSE frames, status codes, headers, or the error-envelope shape. It SHALL NOT expose budget state, emit telemetry or audit events, or add retry instructions. Existing authentication, authorization, eligibility, retry, fallback, streaming, and shutdown behavior SHALL remain unchanged.

#### Scenario: Successful response is unchanged

- **WHEN** a request succeeds under a budget reservation
- **THEN** its JSON response or SSE frames are byte-identical to the behavior without budget enforcement

#### Scenario: Error envelope shape is unchanged

- **WHEN** a request fails for any reason
- **THEN** the error envelope still contains exactly `message`, `type`, `param`, and `code`

#### Scenario: No budget state on the wire

- **WHEN** any request succeeds or fails
- **THEN** no response field or header contains a budget limit, consumption, remaining amount, or currency

#### Scenario: Retry and fallback behavior is unchanged

- **WHEN** a budgeted request retries or falls back
- **THEN** the existing attempt budget and fallback selection behavior is unchanged and one reservation covers the whole sequence
