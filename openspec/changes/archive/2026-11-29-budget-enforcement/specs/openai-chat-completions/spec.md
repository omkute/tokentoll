# Spec Delta

## MODIFIED Requirements

### Requirement: Stable HTTP error classification

Authentication failure SHALL return 401 `invalid_api_key`; authorization failure SHALL return 403 `permission_denied`. Request validation SHALL return 400; unsupported media type SHALL return 415; body overflow SHALL return 413; unknown model SHALL return 404; no eligible deployment SHALL return 503 `deployment_unavailable`; exhausted tenant budget SHALL return 429 `insufficient_quota` with code `budget_exhausted`. Authentication SHALL precede authorization, and authorization SHALL precede request validation, model resolution, eligibility, credential resolution, budget reservation, and admission. A budget denial SHALL precede admission saturation, so an exhausted budget is never reported as `gateway_busy`. Neutral failures SHALL map by category regardless of retryability. Unknown exceptions SHALL return 500 `internal_error`, and invalid adapter results SHALL return 502 `invalid_provider_response`. The endpoint SHALL emit no retry instructions or extra provider-derived error fields.

#### Scenario: Authentication failures are classified

- **WHEN** a request lacks a valid bearer virtual key
- **THEN** it returns 401 with type `invalid_request_error`, code `invalid_api_key`, param null, and the fixed safe message

#### Scenario: Authorization failures are classified

- **WHEN** a request has a valid bearer virtual key whose roles do not grant the required permission
- **THEN** it returns 403 with type `permission_error`, code `permission_denied`, param null, and the fixed safe message

#### Scenario: Authorization precedes boundary failures

- **WHEN** a denied key sends a request that would otherwise fail request validation, media-type, overflow, model, or eligibility checks
- **THEN** the response remains 403 `permission_denied` and no admission permit or adapter invocation occurs

#### Scenario: Boundary failures are classified

- **WHEN** an authenticated and authorized request fails boundary validation
- **THEN** the status, type, and code match this table

| Failure | HTTP | Type | Code |
| --- | --- | --- | --- |
| Invalid shape, unsupported field, empty body, malformed JSON | 400 | invalid_request_error | invalid_request |
| Unknown non-blank model | 404 | invalid_request_error | model_not_found |
| Request body overflow | 413 | invalid_request_error | request_too_large |
| Missing or unsupported content type | 415 | invalid_request_error | unsupported_media_type |
| Known model with no eligible deployment | 503 | server_error | deployment_unavailable |
| Exhausted tenant budget | 429 | insufficient_quota | budget_exhausted |

#### Scenario: Adapter failures are classified

- **WHEN** the adapter throws a normalized error or an unexpected exception, or returns invalid output
- **THEN** the status, type, and code match this table, independent of its diagnostic message or retryable flag

| Outcome | HTTP | Type | Code |
| --- | --- | --- | --- |
| invalid_request | 400 | invalid_request_error | invalid_request |
| timeout | 504 | server_error | upstream_timeout |
| rate_limited | 429 | rate_limit_error | upstream_rate_limited |
| provider_unavailable | 503 | server_error | upstream_unavailable |
| provider_error | 502 | server_error | upstream_error |
| Invalid adapter result | 502 | server_error | invalid_provider_response |
| Unexpected thrown exception | 500 | server_error | internal_error |

#### Scenario: Budget exhaustion is classified deterministically

- **WHEN** a valid authenticated and authorized request cannot reserve its projected cost
- **THEN** it returns 429 with type `insufficient_quota`, code `budget_exhausted`, param null, and the fixed safe message

#### Scenario: Budget denial precedes admission saturation

- **WHEN** the budget is exhausted and all 64 admission permits are held
- **THEN** the response is 429 `budget_exhausted` and not 503 `gateway_busy`

## ADDED Requirements

### Requirement: Budget reservation at the endpoint

After eligibility and credential resolution, and before admission or adapter invocation, the endpoint SHALL reserve a conservative projected cost for the initially selected deployment from the trusted tenant context. One reservation SHALL cover the whole request, including every retry and fallback attempt. A denial SHALL invoke no adapter, consume no admission permit, emit no SSE frame, and leave success behavior unchanged.

#### Scenario: Reservation precedes admission and invocation

- **WHEN** a valid request reserves its projected cost successfully
- **THEN** the adapter is invoked only after the reservation succeeds, and admission saturation is evaluated afterwards

#### Scenario: Retry and fallback share one reservation

- **WHEN** a reserved request retries the same deployment or falls back to another eligible deployment
- **THEN** no additional reservation is made and the existing attempt bound and fallback selection are unchanged

#### Scenario: Denial invokes no adapter

- **WHEN** the budget denies a request
- **THEN** no adapter method is called, no admission permit is consumed, and no SSE frame is written

#### Scenario: Successful response parity

- **WHEN** a request succeeds under a reservation
- **THEN** its JSON response or SSE frames, status, and headers are identical to the same request without budget enforcement

#### Scenario: No budget state on the wire

- **WHEN** any request succeeds or is denied
- **THEN** no response field, SSE frame, status, or header contains a budget limit, consumption, remaining amount, currency, or tenant identifier

### Requirement: Budget settlement at the endpoint

The endpoint SHALL settle the reservation exactly once from the completed accounting record's optional cost and SHALL release it when no completed accounting record exists. A streaming reservation SHALL settle or release once at its terminal outcome.

#### Scenario: Settlement uses the accounting record

- **WHEN** a reserved request completes with an accounting record carrying a cost
- **THEN** the reservation is settled from that cost exactly once and the unused portion is released

#### Scenario: Unknown cost consumes the reservation

- **WHEN** a reserved request completes with an accounting record that has no cost
- **THEN** the full reservation is consumed and no cost is fabricated

#### Scenario: Failed request releases the reservation

- **WHEN** a reserved request fails before a completed accounting record exists, including adapter failure, timeout, client abort, and shutdown
- **THEN** the full reservation is released

#### Scenario: Streaming reservation spans the stream

- **WHEN** a reserved streaming request commits and then completes, aborts, or times out
- **THEN** the reservation is settled or released once at the corresponding terminal outcome
