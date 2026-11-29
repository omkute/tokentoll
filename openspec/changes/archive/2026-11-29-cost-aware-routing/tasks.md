# Tasks

## 1. Rate validation and catalog consistency

- [x] 1.1 Strengthen model-deployment price validation for unsupported currency, unsupported unit, unsafe integers, missing rates, and provider-specific fields; verify `bun test test/model-deployment.test.ts` covers each rejection with path-based, value-free diagnostics.
- [x] 1.2 Add catalog-level currency and unit consistency validation; verify `bun test test/deployment-catalog.test.ts` rejects mixed currency and mixed unit before adapter resolution diagnostics.
- [x] 1.3 Preserve fail-closed startup behavior for empty, duplicate, unresolved adapter, unresolved credential, and inconsistent-rate catalogs; verify `bun test test/deployment-catalog.test.ts` and `bun run typecheck`.

## 2. Cost estimation and selection

- [x] 2.1 Add a conservative request-cost estimate helper using input bytes plus framing, supplied or 8192 output tokens, and zero cache-read tokens; verify unit tests cover multi-byte content, omitted output, supplied output, and zero cache-read.
- [x] 2.2 Update the deployment router to select the eligible deployment with the lowest estimated cost; verify tests prove cheapest eligible selection and exclusion of ineligible cheaper deployments.
- [x] 2.3 Add deterministic tie-breaking by validated catalog position after equal estimated cost; verify tests cover equal-cost ties, provider-identity differences, and no randomness or time dependence.
- [x] 2.4 Document and test the neutral default for health, availability, and circuit state; verify an eligible deployment without those inputs remains selectable and no resilience behavior is invoked.

## 3. HTTP integration and parity

- [x] 3.1 Preserve eligibility-before-cost ordering in the chat handler and keep `deployment_unavailable` behavior; verify HTTP tests cover known-model 503, no adapter invocation, and admission precedence.
- [x] 3.2 Verify streaming and non-streaming requests use the same eligibility and cost-aware selection policy, differing only by required capabilities; verify `bun test test/chat-stream.test.ts test/chat-http.test.ts`.
- [x] 3.3 Verify tenant authentication and authorization remain before selection and no client-supplied tenant identifier affects deployment choice; verify `bun test test/chat-auth.test.ts`.
- [x] 3.4 Verify selection performs no adapter calls or I/O; verify focused router tests assert adapter invocation counts remain zero.

## 4. Tests for required behaviors

- [x] 4.1 Add eligibility-then-cost precedence tests; verify the lowest-cost ineligible deployment is never selected.
- [x] 4.2 Add cheapest eligible selection tests; verify the selected deployment and adapter match the lowest estimated cost.
- [x] 4.3 Add tie-breaking tests; verify equal-cost deployments resolve by catalog position.
- [x] 4.4 Add non-cost preference tests; verify catalog order decides ties and provider identity does not.
- [x] 4.5 Add malformed and inconsistent rate tests; verify descriptor and catalog validation reject each case.
- [x] 4.6 Add tenant/key policy preservation tests; verify authorization and credential behavior remain unchanged.
- [x] 4.7 Add streaming and non-streaming parity tests; verify both paths select the same deployment for equivalent eligible sets.

## 5. Documentation and architectural decision

- [x] 5.1 Document cost-aware selection, conservative token estimates, deterministic tie-breaking, catalog order preference, rate validation, neutral resilience defaults, and exclusions in `README.md`; verify documented behavior matches implemented routes and errors.
- [x] 5.2 Propose ADR-0010 for the cost comparison model and deterministic tie-break; verify it is recorded as proposed, not accepted, and links FR-007, ARC-002, and this change.

## 6. Integration verification

- [x] 6.1 Run `bun run check` and `openspec validate cost-aware-routing --strict`; report exact formatting, lint, typecheck, test, build, and validation results.
- [x] 6.2 Review the implementation for sensitive logging, secret exposure, admission accounting, timer and listener lifecycle, and startup failure paths; record findings and follow-ups.

## Workflow follow-up

- Archive the change after implementation, review, and verification are approved.
- Update the M5 implementation status in docs/roadmap.md after archive.