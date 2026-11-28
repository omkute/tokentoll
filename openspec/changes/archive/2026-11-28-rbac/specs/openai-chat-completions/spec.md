# Spec Delta

## MODIFIED Requirements

### Requirement: Supported endpoint and model

The service SHALL expose `POST /v1/chat/completions` and SHALL require a valid tenant virtual key authorized for `chat.completions.create` on every request. It SHALL accept only the exact model alias `mock-chat`, resolved to an ordered catalog of candidate deployments for that alias. It SHALL return HTTP 404 with code `model_not_found` for any other non-blank string model. Model discovery and other generation endpoints SHALL remain unavailable.

#### Scenario: Fixed model is available

- **WHEN** a client posts a valid request for `mock-chat` with a valid bearer virtual key whose role grants chat permission
- **THEN** the request succeeds through an eligible mock adapter without provider credentials or network access

#### Scenario: Authentication is required

- **WHEN** a client posts a valid request for `mock-chat` without a valid bearer virtual key
- **THEN** the request returns 401 `invalid_api_key` and no adapter is invoked

#### Scenario: Authorization is required

- **WHEN** a client posts a valid request for `mock-chat` with a valid bearer virtual key whose roles do not grant chat permission
- **THEN** the request returns 403 `permission_denied` and no adapter is invoked

#### Scenario: Unknown model

- **WHEN** an otherwise valid authenticated and authorized request specifies model `other-model`
- **THEN** it returns 404 with code `model_not_found`, param `model`, and no adapter invocation

### Requirement: Strict request subset

The request SHALL be a JSON object with required `model` and `messages`, and only optional `max_completion_tokens`, `stream`, and `stream_options`. Model SHALL be a non-blank string without coercion or trimming for alias matching. Messages SHALL contain 1–128 objects with only `role` and `content`. Roles SHALL be `system`, `user`, or `assistant`; content SHALL be a non-blank string preserved exactly. `stream_options` SHALL be an object containing only `include_usage`, a boolean, and SHALL be accepted only when `stream` is exactly `true`. Unknown fields at either level SHALL be rejected.

#### Scenario: Ordered text messages are preserved

- **WHEN** a request supplies system, user, and assistant messages containing surrounding whitespace and Unicode text
- **THEN** translation preserves their roles, order, and exact content

#### Scenario: Invalid or unsupported request shape

- **WHEN** a body is null, an array, or a scalar; lacks a required field; contains empty or more than 128 messages; has a null/blank/non-string content; uses a tool/developer role or content array; or contains any extra root/message field
- **THEN** it returns 400 with code `invalid_request` and no adapter invocation

#### Scenario: Unsupported controls are rejected

- **WHEN** an authenticated and authorized request includes `max_tokens`, `temperature`, `n`, `tools`, `response_format`, or a client-supplied tenant or role field
- **THEN** it returns 400 with code `invalid_request` without silently dropping the field

#### Scenario: Stream options require streaming

- **WHEN** a request supplies `stream_options` while `stream` is omitted or `false`, or supplies an unknown `stream_options` field or a non-boolean `include_usage`
- **THEN** it returns 400 with code `invalid_request` and no adapter invocation

### Requirement: Stable HTTP error classification

Authentication failure SHALL return 401 `invalid_api_key`; authorization failure SHALL return 403 `permission_denied`. Request validation SHALL return 400; unsupported media type SHALL return 415; body overflow SHALL return 413; unknown model SHALL return 404; no eligible deployment SHALL return 503 `deployment_unavailable`. Authentication SHALL precede authorization, and authorization SHALL precede request validation, model resolution, eligibility, and admission. Neutral failures SHALL map by category regardless of retryability. Unknown exceptions SHALL return 500 `internal_error`, and invalid adapter results SHALL return 502 `invalid_provider_response`. The endpoint SHALL emit no retry instructions or extra provider-derived error fields.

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
