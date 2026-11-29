# Review: cost-aware-routing

## Scope reviewed
- `src/domain/model-deployment.ts`
- `src/domain/deployment-catalog.ts`
- `src/domain/deployment-eligibility.ts`
- `src/http/chat-completions.ts`

## Sensitive logging
No prompts, completions, credentials, authorization headers, or tenant identifiers are logged by the changed code. Diagnostics remain path-based and value-free. No new logging was added.

## Secret exposure
No plaintext credentials or key material are introduced or exposed. Catalog and router changes do not touch credential stores. Deployment credential references remain opaque IDs.

## Admission accounting
Eligibility and cost selection remain before admission in `chat-completions.ts`. A known model with no eligible deployment returns `deployment_unavailable` before consuming a permit. No change to the 64-permit bound or shutdown gating.

## Timer and listener lifecycle
No new timers or listeners were introduced. Selection is pure in-memory and performs no I/O. Existing stream deadline and shutdown behavior are unchanged.

## Startup failure paths
Catalog construction now fails closed on mixed currency or unit in addition to existing empty, duplicate, unresolved adapter, unresolved credential, and malformed descriptor cases. Descriptor validation rejects unsupported currency, unsupported unit, missing or unsafe rates, and provider-specific fields. Failures occur before an HTTP listener opens.

## Findings
No blocking findings. Cleanup applied: cost calculation now has one typed source of truth (`estimateRequestCost(prices, tokens)`), with variadic arg introspection and unused aliases removed. Follow-ups: accept ADR-0010 only after review; exact tokenization and non-cost preference fields remain deferred.