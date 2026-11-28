# Spec Delta

## ADDED Requirements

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
