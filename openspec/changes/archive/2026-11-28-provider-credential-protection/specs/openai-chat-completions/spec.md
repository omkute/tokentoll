# Spec Delta

## ADDED Requirements

### Requirement: Provider credential failure classification

When a selected deployment references a credential that cannot be resolved or authenticated, the endpoint SHALL return HTTP 503 with type `server_error`, code `credential_unavailable`, param `null`, and a fixed message before adapter invocation or SSE commitment. The response or error frame MUST NOT include credential material, file paths, credential IDs, or exception detail.

#### Scenario: Non-streaming resolution failure

- **WHEN** an authenticated and authorized non-streaming request selects a deployment whose credential fails authentication or decryption
- **THEN** the response is HTTP 503 `credential_unavailable` with the fixed safe envelope and no adapter invocation

#### Scenario: Streaming resolution failure

- **WHEN** an authenticated and authorized streaming request selects a deployment whose credential fails authentication or decryption
- **THEN** the response is HTTP 503 `credential_unavailable` before any SSE frame is written and no `[DONE]` frame is emitted

#### Scenario: Resolution failure precedes admission

- **WHEN** credential resolution fails while the application is at its admission limit
- **THEN** the response remains `credential_unavailable` and no admission permit is consumed

#### Scenario: Credential failure stays safe

- **WHEN** a resolution failure carries a unique sentinel in the plaintext, ciphertext, key, IV, tag, credential ID, or file path
- **THEN** the response and any error frame contain none of that sentinel and only the defined error fields

#### Scenario: Credentialed deployment succeeds

- **WHEN** an authenticated and authorized request selects a deployment whose credential resolves successfully
- **THEN** the adapter is invoked once with the resolved credential handle and the normal completion or stream response is returned
