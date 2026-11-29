# Spec Delta

## ADDED Requirements

### Requirement: Token accounting attribution

For every completed chat completion, the endpoint SHALL create one in-memory token accounting record attributed to the trusted tenant context and selected deployment. Non-streaming records SHALL use the validated response usage with `stream: false`; streaming records SHALL use the validated stream usage, if present, with `stream: true`. Missing or invalid usage SHALL follow the existing `invalid_provider_response` path and SHALL NOT create a record.

#### Scenario: Non-streaming attribution

- **WHEN** an authenticated and authorized non-streaming request completes successfully
- **THEN** one token accounting record is created with the trusted tenant ID, key ID, optional team ID, selected deployment ID, `stream: false`, and validated usage

#### Scenario: Streaming attribution

- **WHEN** an authenticated and authorized streaming request completes successfully
- **THEN** one token accounting record is created with the trusted tenant ID, key ID, optional team ID, selected deployment ID, `stream: true`, and validated usage if a usage event was emitted

#### Scenario: Invalid usage does not account

- **WHEN** provider usage is missing, malformed, or inconsistent
- **THEN** no token accounting record is created and the request follows `invalid_provider_response`

#### Scenario: Partial stream does not account

- **WHEN** a stream is aborted, times out, errors, disconnects, or shuts down before completion
- **THEN** no token accounting record is created

### Requirement: Accounting response parity

Token accounting SHALL NOT alter chat completion responses, SSE frames, status codes, headers, or error envelopes.

#### Scenario: Response bytes are unchanged

- **WHEN** token accounting runs for a successful or failed request
- **THEN** the HTTP response and SSE frame bytes remain identical to the behavior without accounting