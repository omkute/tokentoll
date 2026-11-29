# Spec Delta

## ADDED Requirements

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
