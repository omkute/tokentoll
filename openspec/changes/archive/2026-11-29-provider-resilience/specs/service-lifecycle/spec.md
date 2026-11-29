# Spec Delta

## ADDED Requirements

### Requirement: Resilience cleanup during shutdown

During graceful shutdown, the process SHALL cancel outstanding resilience attempts, clear circuit timers, and ensure no retry or fallback work continues after the listener closes.

#### Scenario: Shutdown cancels attempts

- **WHEN** SIGINT or SIGTERM is received while a resilience attempt is active
- **THEN** the attempt is cancelled and no further retry or fallback occurs

#### Scenario: Shutdown clears circuit timers

- **WHEN** the listener closes
- **THEN** circuit timers are cleared and no timer remains active