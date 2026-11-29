# Spec Delta

## ADDED Requirements

### Requirement: Telemetry event source and settlement isolation

A completed token accounting record SHALL be the sole source of usage telemetry events, and telemetry SHALL NOT change record creation, attribution, usage, cost, budget reservation, or budget settlement. Enqueuing telemetry SHALL NOT modify the record, its frozen values, or the outcome of a request.

#### Scenario: Record values are copied unchanged

- **WHEN** a completed record is turned into a telemetry event
- **THEN** the event carries the record's tenant, key, optional team, deployment, `stream`, usage, and cost values unchanged

#### Scenario: Accounting is unaffected by telemetry failure

- **WHEN** the telemetry sink fails or the queue is full
- **THEN** the accounting record and its values are still created exactly as before

#### Scenario: Budget settlement is unaffected

- **WHEN** a completed record settles or releases a budget reservation
- **THEN** settlement uses the record's cost exactly as before and does not depend on telemetry delivery

#### Scenario: No record means no event

- **WHEN** a request creates no accounting record
- **THEN** no telemetry event is created for that request

## MODIFIED Requirements

### Requirement: In-memory and bounded accounting

Token accounting record creation SHALL be in-memory and request-scoped. It SHALL NOT perform synchronous or asynchronous disk or network writes, telemetry delivery, persistence, or queueing, and SHALL introduce no timers, workers, handles, unbounded collections, or dependencies. A separate telemetry pipeline MAY read a completed record and enqueue a copy of it without changing accounting.

#### Scenario: No I/O on accounting

- **WHEN** a generation completes
- **THEN** accounting record creation performs no filesystem, network, or timer operation

#### Scenario: No growth after request completion

- **WHEN** requests complete, abort, or fail
- **THEN** no accounting state remains beyond the request lifecycle

#### Scenario: Telemetry consumes a copy

- **WHEN** an enabled telemetry pipeline reads a completed record
- **THEN** it enqueues a copy, accounting performs no I/O, and the record is unchanged
