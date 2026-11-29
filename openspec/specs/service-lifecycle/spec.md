# service-lifecycle Specification

## Purpose

Defines how the deployable gateway process starts, accepts HTTP traffic, and terminates without leaving its listener or in-flight requests orphaned.

## Requirements

### Requirement: Production process startup
The production build SHALL start a single HTTP service only after startup configuration has been validated, and it SHALL report a non-zero process exit status when startup fails.

#### Scenario: Valid startup
- **WHEN** the production start command runs with valid configuration and an available listening address
- **THEN** the process starts one HTTP listener on the configured address

#### Scenario: Listener startup failure
- **WHEN** the configured listening address cannot be bound
- **THEN** the process reports the startup failure and terminates with a non-zero exit status

### Requirement: Graceful signal shutdown

The process SHALL handle `SIGINT` and `SIGTERM` by stopping acceptance of new connections, refusing new control-plane registry mutations (virtual-key or team), waiting for any active registry persistence write to settle within the configured grace period, aborting active streaming responses and cancelling their adapter work, allowing active non-streaming requests to drain within the grace period, closing the HTTP listener, and then exiting successfully. A stream aborted by shutdown SHALL end without a normal completion marker.

#### Scenario: Shutdown with no active request

- **WHEN** the running process receives `SIGINT` or `SIGTERM` while no request is active
- **THEN** it closes the HTTP listener and exits with a zero status

#### Scenario: Shutdown with an active request

- **WHEN** the running process receives `SIGINT` or `SIGTERM` while a non-streaming request is active
- **THEN** it rejects new connections, permits the active request to finish within the configured grace period, closes the listener, and exits with a zero status

#### Scenario: Shutdown with an active stream

- **WHEN** the running process receives `SIGINT` or `SIGTERM` while a streaming response is open
- **THEN** it aborts the adapter work, ends the response without `[DONE]`, releases admission capacity, closes the listener within the grace period, and exits with a zero status

#### Scenario: Shutdown with an active key lifecycle mutation

- **WHEN** the running process receives `SIGINT` or `SIGTERM` while a virtual-key lifecycle write is in flight
- **THEN** it refuses new registry mutations, waits for the active persistence write to complete within the grace period without leaving a partial registry file, closes the listener, and exits with a zero status

#### Scenario: Shutdown with an active team lifecycle mutation

- **WHEN** the running process receives `SIGINT` or `SIGTERM` while a team registry write is in flight
- **THEN** it refuses new registry mutations, waits for the active persistence write to complete within the grace period without leaving a partial registry file, closes the listener, and exits with a zero status

### Requirement: Bounded shutdown failure
The process SHALL bound graceful shutdown by the configured grace period and SHALL report a non-zero exit status if listener closure does not complete within that period.

#### Scenario: Shutdown exceeds grace period
- **WHEN** listener closure remains incomplete at the end of the configured shutdown grace period
- **THEN** the process reports the shutdown failure and terminates with a non-zero exit status

### Requirement: Provider credential startup and shutdown

The service SHALL load and validate the provider credential store before opening an HTTP listener. A credential-store failure SHALL prevent listener startup and produce a non-zero exit status. The credential store SHALL perform no credential writes and hold no long-lived handles, timers, sockets, or workers, so graceful shutdown SHALL NOT wait on credential I/O.

#### Scenario: Valid credential store starts

- **WHEN** the process starts with a valid credential file and key ring
- **THEN** it loads the store, opens one HTTP listener, and serves requests

#### Scenario: Invalid credential store prevents startup

- **WHEN** the credential file is missing, malformed, over a bound, or references an absent master key
- **THEN** the process opens no HTTP listener and exits with a non-zero status

#### Scenario: Startup failure leaves no temporary file

- **WHEN** startup rejects a credential file
- **THEN** no temporary credential file is created or left behind

#### Scenario: Shutdown with a loaded credential store

- **WHEN** the running process receives `SIGINT` or `SIGTERM` after loading credentials
- **THEN** it closes the listener within the configured grace period and exits with a zero status without waiting for credential I/O

#### Scenario: Server does not write credentials

- **WHEN** the server runs with a credential store
- **THEN** it does not modify the credential file; provisioning and rewrap remain offline operations

### Requirement: Resilience cleanup during shutdown

During graceful shutdown, the process SHALL cancel outstanding resilience attempts, clear circuit timers, and ensure no retry or fallback work continues after the listener closes.

#### Scenario: Shutdown cancels attempts

- **WHEN** SIGINT or SIGTERM is received while a resilience attempt is active
- **THEN** the attempt is cancelled and no further retry or fallback occurs

#### Scenario: Shutdown clears circuit timers

- **WHEN** the listener closes
- **THEN** circuit timers are cleared and no timer remains active

### Requirement: Accounting lifecycle neutrality

Token accounting in this slice SHALL introduce no timers, workers, handles, queues, or shutdown drain work. Accounting records SHALL be request-scoped in-memory values released with their request. Graceful shutdown SHALL NOT wait on token accounting.

#### Scenario: No new handles

- **WHEN** the process serves token-accounted requests
- **THEN** no timer, worker, socket, or queue is created for accounting

#### Scenario: Shutdown does not drain accounting

- **WHEN** SIGINT or SIGTERM is received
- **THEN** shutdown does not wait on token accounting and exits within the configured grace period

### Requirement: Budget ledger lifecycle neutrality

The budget ledger SHALL introduce no timers, workers, sockets, handles, queues, background drain, or persistence. Ledger state SHALL be process-lifetime memory initialized at startup from the tenant registry. Graceful shutdown SHALL NOT wait on the budget ledger, and consumption SHALL reset to zero on restart.

#### Scenario: No new handles

- **WHEN** the process serves reserved requests
- **THEN** no timer, worker, socket, handle, or queue is created for budget enforcement

#### Scenario: Shutdown does not drain budgets

- **WHEN** SIGINT or SIGTERM is received
- **THEN** shutdown does not wait on the budget ledger and exits within the configured grace period

#### Scenario: Restart resets consumption

- **WHEN** the process restarts with the same registry
- **THEN** every tenant counter starts at zero while the configured limits reload unchanged

### Requirement: Usage telemetry lifecycle and bounded drain

Asynchronous usage telemetry SHALL hold at most one bounded queue, one unref'd flush timer, and one sink handle when enabled, and none when disabled. Graceful shutdown SHALL stop enqueueing, cancel the timer, drain the bounded queue within the existing grace period, close the sink, and leave no background work that outlives the listener.

#### Scenario: Enabled telemetry creates bounded handles

- **WHEN** telemetry is enabled and requests complete
- **THEN** the process holds at most one queue, one flush timer, and one open sink file for telemetry

#### Scenario: Disabled telemetry creates no handles

- **WHEN** telemetry is not configured
- **THEN** no telemetry queue, timer, worker, socket, or file handle exists

#### Scenario: Shutdown drains within grace

- **WHEN** SIGINT or SIGTERM is received with pending telemetry events
- **THEN** the queue is written and the sink is closed within the configured grace period before shutdown completes

#### Scenario: Shutdown cancels the timer

- **WHEN** the listener closes
- **THEN** the telemetry flush timer is cleared and no timer remains active

#### Scenario: No orphaned delivery after shutdown

- **WHEN** shutdown completes
- **THEN** no telemetry write, retry, or scheduled flush continues in the background

#### Scenario: Request semantics are unchanged by shutdown

- **WHEN** shutdown begins while requests are active
- **THEN** non-streaming requests still drain and active streams still abort exactly as before, with the same exit status behavior
