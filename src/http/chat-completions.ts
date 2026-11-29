import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  estimateContextTokens,
  estimateRequestTokens,
  type DeploymentRouter,
} from "../domain/deployment-eligibility.js";
import {
  createBudgetLedger,
  type BudgetLedger,
  type BudgetReservation,
} from "../domain/budget-ledger.js";
import {
  createGenerationRequest,
  createGenerationResponse,
  NormalizedProviderError,
  type NormalizedGenerationRequest,
  type NormalizedStreamEvent,
} from "../domain/provider-contracts.js";
import {
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  type AuthorizationDecision,
  type TenantContext,
  type TenantRegistry,
} from "../domain/tenant-identity.js";
import type {
  ProviderCredentialStore,
  ResolvedProviderCredential,
} from "../domain/provider-credentials.js";
import { DEFAULT_RESILIENCE_CONFIG, type ResilienceConfig } from "../config.js";
import type { CircuitRegistry } from "../domain/circuit-registry.js";
import {
  mapChatUsage,
  createStreamControl,
  streamChatCompletion,
  type StreamControl,
} from "./sse.js";
import { DomainValidationError } from "../domain/validation.js";
import { normalizeProxyError, ProxyError } from "./proxy-errors.js";
import { createTokenAccountingRecord } from "../domain/token-accounting.js";
import type { TokenAccountingRecord } from "../domain/token-accounting.js";
import type { UsageTelemetryPipeline } from "../domain/usage-telemetry.js";
import {
  calculateProjectedCost,
  calculateTokenCost,
} from "../domain/deployment-pricing.js";

declare module "fastify" {
  interface FastifyRequest {
    tenantContext: TenantContext | null;
    authorizationDecision: AuthorizationDecision | null;
    tokenAccounting:
      import("../domain/token-accounting.js").TokenAccountingRecord | null;
  }
  interface FastifyInstance {
    /** In-process reservation ledger for this app instance. Never serialized. */
    budgetLedger: BudgetLedger;
  }
}

export const CHAT_MODEL = "mock-chat";
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const GENERATION_CAPABILITIES = ["generation"] as const;
const STREAMING_CAPABILITIES = ["generation", "streaming"] as const;
const REQUEST_KEYS = new Set([
  "model",
  "messages",
  "stream",
  "stream_options",
  "max_completion_tokens",
]);

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export interface ParsedChatRequest {
  readonly request: NormalizedGenerationRequest;
  readonly stream: boolean;
  readonly includeUsage: boolean;
}

export function parseChatRequest(input: unknown): ParsedChatRequest {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !REQUEST_KEYS.has(key)) ||
    typeof input.model !== "string" ||
    input.model.trim().length === 0 ||
    !Array.isArray(input.messages) ||
    input.messages.length < 1 ||
    input.messages.length > 128 ||
    (Object.hasOwn(input, "stream") &&
      input.stream !== true &&
      input.stream !== false) ||
    (Object.hasOwn(input, "max_completion_tokens") &&
      (typeof input.max_completion_tokens !== "number" ||
        !Number.isInteger(input.max_completion_tokens) ||
        input.max_completion_tokens < 1 ||
        input.max_completion_tokens > 8192))
  )
    throw new ProxyError("invalid_request");

  const stream = Object.hasOwn(input, "stream") && input.stream === true;
  let includeUsage = false;
  if (Object.hasOwn(input, "stream_options")) {
    const options = input.stream_options;
    if (
      !stream ||
      !isRecord(options) ||
      Object.keys(options).some((key) => key !== "include_usage")
    )
      throw new ProxyError("invalid_request");
    if (Object.hasOwn(options, "include_usage")) {
      if (typeof options.include_usage !== "boolean")
        throw new ProxyError("invalid_request");
      includeUsage = options.include_usage;
    }
  }

  let request: NormalizedGenerationRequest;
  try {
    request = createGenerationRequest({
      messages: input.messages,
      ...(Object.hasOwn(input, "max_completion_tokens")
        ? { maxOutputTokens: input.max_completion_tokens }
        : {}),
    });
  } catch {
    // Domain paths can include arbitrary submitted keys. Never expose them.
    throw new ProxyError("invalid_request");
  }
  if (input.model !== CHAT_MODEL) throw new ProxyError("model_not_found");
  return Object.freeze({ request, stream, includeUsage });
}

export function serializeChatResponse(input: unknown): string {
  try {
    if (
      !isRecord(input) ||
      typeof input.content !== "string" ||
      Buffer.byteLength(input.content, "utf8") > 8192
    ) {
      throw new ProxyError("invalid_provider_response");
    }
    const response = createGenerationResponse(input);
    const usage = mapChatUsage(response.usage);
    const serialized = JSON.stringify({
      id: `chatcmpl-${randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: CHAT_MODEL,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: response.content },
          finish_reason: response.finishReason,
        },
      ],
      usage,
    });
    if (Buffer.byteLength(serialized, "utf8") > 65_536)
      throw new ProxyError("invalid_provider_response");
    return serialized;
  } catch {
    throw new ProxyError("invalid_provider_response");
  }
}

export function registerChatCompletions(
  app: FastifyInstance,
  router: DeploymentRouter,
  tenantRegistry: TenantRegistry,
  credentialStore?: ProviderCredentialStore,
  requestTimeoutMs?: number,
  circuitRegistry?: CircuitRegistry,
  resilienceConfig?: ResilienceConfig,
  usageTelemetry?: UsageTelemetryPipeline,
): void {
  const deadlineMs = requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const resilience = resilienceConfig ?? DEFAULT_RESILIENCE_CONFIG;
  // One ledger per registration, built from the validated registry at
  // startup: one entry per tenant with a configured budget, none created
  // afterwards. Tenants without a budget reserve through it without counters.
  const budgetLedger = createBudgetLedger(tenantRegistry.tenants);
  app.decorate("budgetLedger", budgetLedger);

  /**
   * Finalizes the reservation exactly once from the completed accounting
   * record: a present cost consumes itself and refunds the difference, a
   * completed record with unknown cost consumes the full reservation, and no
   * record — an adapter failure, a deadline, a client abort, or shutdown —
   * refunds everything. Late or duplicate finalization is a no-op.
   */
  function finalizeReservation(
    reservation: BudgetReservation,
    record: TokenAccountingRecord | null,
  ): void {
    if (record === null) {
      budgetLedger.release(reservation);
      return;
    }
    budgetLedger.settle(reservation, record.cost?.totalMicros);
  }

  /**
   * Copies a completed record into the bounded telemetry queue once, from the
   * outer finalization block. Synchronous, non-blocking, and defensive: no
   * telemetry outcome can change the response or the reservation settlement.
   */
  function enqueueUsageTelemetry(record: TokenAccountingRecord | null): void {
    if (record === null || usageTelemetry === undefined) return;
    try {
      usageTelemetry.enqueue(record);
    } catch {
      // Telemetry must never change request behavior.
    }
  }

  function isRetryableError(error: unknown): boolean {
    return (
      error instanceof NormalizedProviderError &&
      error.retryable &&
      error.category !== "invalid_request"
    );
  }

  function mapAdapterError(error: unknown): ProxyError {
    if (error instanceof ProxyError) return error;
    if (error instanceof DomainValidationError)
      return new ProxyError("invalid_provider_response");
    if (error instanceof NormalizedProviderError) {
      return normalizeProxyError(error);
    }
    return new ProxyError("internal_error");
  }
  app.register(async (proxy) => {
    if (!proxy.hasRequestDecorator("tokenAccounting")) {
      proxy.decorateRequest("tokenAccounting", null);
    }
    let active = 0;
    // Set synchronously at the start of preClose. From that moment new
    // streaming requests are rejected before admission, so the stream
    // registry below can only shrink while closing and the preClose loop
    // terminates. Non-streaming requests keep draining as before.
    let closing = false;

    // One entry per admitted streaming request. The registry lives in this
    // plugin closure, so every createApp() instance owns an independent
    // registry and no module-global state is shared across applications.
    interface ActiveStream {
      readonly control: StreamControl;
      readonly settled: Promise<void>;
    }
    const activeStreams = new Set<ActiveStream>();

    // Shutdown aborts every admitted stream — including one whose adapter
    // has not produced its first event yet — and awaits the settlement of
    // each hijacked response, so app.close() completes within the caller's
    // grace period instead of blocking on open sockets. Entries that settle
    // during an await unregister themselves; the loop re-snapshots so late
    // settlements cannot strand a stream. A stream that still fails to
    // settle is left to the existing shutdown timeout path.
    proxy.addHook("preClose", async () => {
      closing = true;
      while (activeStreams.size > 0) {
        const pending = [...activeStreams];
        for (const stream of pending) stream.control.abort("shutdown");
        await Promise.allSettled(pending.map((stream) => stream.settled));
      }
    });

    proxy.setErrorHandler((error, _request, reply) => {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : undefined;
      const failure =
        code === "FST_ERR_CTP_BODY_TOO_LARGE"
          ? new ProxyError("request_too_large")
          : code === "FST_ERR_CTP_INVALID_MEDIA_TYPE"
            ? new ProxyError("unsupported_media_type")
            : code === "FST_ERR_CTP_EMPTY_JSON_BODY" ||
                code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
                code === "FST_ERR_CTP_INVALID_CONTENT_LENGTH"
              ? new ProxyError("invalid_request")
              : normalizeProxyError(error);
      return reply.code(failure.statusCode).send(failure.body);
    });
    proxy.post(
      "/v1/chat/completions",
      {
        bodyLimit: 65_536,
        onRequest: async (request) => {
          const authorization = request.headers.authorization;
          const tenantContext = tenantRegistry.authenticate(
            typeof authorization === "string" ? authorization : undefined,
          );
          if (tenantContext === undefined)
            throw new ProxyError("invalid_api_key");
          request.tenantContext = tenantContext;

          const decision = tenantRegistry.authorize(
            tenantContext,
            PERMISSION_CHAT_COMPLETIONS_CREATE,
          );
          request.authorizationDecision = decision;
          if (!decision.allowed) throw new ProxyError("permission_denied");

          const contentType = request.headers["content-type"];
          const encoding = request.headers["content-encoding"];
          if (
            typeof contentType !== "string" ||
            !/^application\/json(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?\s*$/i.test(
              contentType.trim(),
            ) ||
            (encoding !== undefined &&
              (typeof encoding !== "string" ||
                encoding.trim().toLowerCase() !== "identity"))
          ) {
            throw new ProxyError("unsupported_media_type");
          }
        },
      },
      async (request, reply) => {
        if (request.tenantContext === null)
          throw new ProxyError("internal_error");
        const parsed = parseChatRequest(request.body);
        const requirements = {
          capabilities: parsed.stream
            ? STREAMING_CAPABILITIES
            : GENERATION_CAPABILITIES,
          contextTokens: estimateContextTokens(parsed.request),
          request: parsed.request,
        } as const;

        // Circuit-aware eligibility happens before admission: if every
        // deployment is open, fail with deployment_unavailable and consume
        // no permit.
        const initialSelected = router.select(requirements);
        if (initialSelected === undefined)
          throw new ProxyError("deployment_unavailable");

        // Resolve the initially selected deployment's credential before
        // admission so a credential failure consumes no permit.
        let initialCredential: ResolvedProviderCredential | undefined;
        if (initialSelected.deployment.credentialId !== undefined) {
          try {
            initialCredential = credentialStore?.resolve(
              initialSelected.deployment.credentialId,
            );
          } catch {
            throw new ProxyError("credential_unavailable");
          }
          if (initialCredential === undefined)
            throw new ProxyError("credential_unavailable");
        }

        // Reserve a conservative projection for the initially selected
        // deployment after eligibility and credential resolution, and before
        // the closing and admission checks: a denied request consumes no
        // permit, precedes gateway_busy, and never reaches an adapter.
        const reservation = budgetLedger.reserve(
          request.tenantContext.tenantId,
          calculateProjectedCost(
            initialSelected.deployment.prices,
            estimateRequestTokens(parsed.request),
          ),
        );
        if (reservation === undefined) throw new ProxyError("budget_exhausted");

        // Once closing begins, new streaming requests are refused before
        // admission so they can never outlive the preClose abort loop.
        // Non-streaming requests keep draining through shutdown. A request
        // denied by either check returns its reservation before responding.
        const releaseAndBusy = (): ProxyError => {
          budgetLedger.release(reservation);
          return new ProxyError("gateway_busy");
        };
        if (parsed.stream && closing) throw releaseAndBusy();
        if (active >= 64) throw releaseAndBusy();
        active++;
        try {
          if (!parsed.stream) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), deadlineMs);
            timer.unref();
            const failed = new Set<string>();
            let lastError: unknown;
            try {
              for (
                let attempt = 0;
                attempt < resilience.maxAttempts;
                attempt++
              ) {
                if (controller.signal.aborted) {
                  throw new ProxyError("upstream_timeout");
                }
                const selected = router.select(requirements, [...failed]);
                if (selected === undefined) {
                  if (lastError !== undefined) break;
                  throw new ProxyError("deployment_unavailable");
                }
                const { adapter, deployment } = selected;
                const breaker = circuitRegistry?.get(deployment.deploymentId);
                if (breaker?.isOpen()) {
                  failed.add(deployment.deploymentId);
                  continue;
                }
                if (breaker && !breaker.canExecute()) {
                  failed.add(deployment.deploymentId);
                  continue;
                }

                let credential: ResolvedProviderCredential | undefined;
                if (deployment.credentialId !== undefined) {
                  if (
                    deployment.deploymentId ===
                    initialSelected.deployment.deploymentId
                  ) {
                    credential = initialCredential;
                  } else {
                    try {
                      credential = credentialStore?.resolve(
                        deployment.credentialId,
                      );
                    } catch {
                      throw new ProxyError("credential_unavailable");
                    }
                    if (credential === undefined)
                      throw new ProxyError("credential_unavailable");
                  }
                }

                let generatedResponse: unknown;
                let succeededAttempt = false;
                try {
                  generatedResponse = await adapter.generate({
                    request: parsed.request,
                    deployment,
                    signal: controller.signal,
                    ...(credential !== undefined ? { credential } : {}),
                  });
                  breaker?.recordSuccess();
                  succeededAttempt = true;
                } catch (error) {
                  breaker?.recordFailure();
                  lastError = error;
                  if (!isRetryableError(error)) {
                    throw error instanceof NormalizedProviderError
                      ? normalizeProxyError(error)
                      : new ProxyError("internal_error");
                  }
                  const otherAvailable =
                    router.select(requirements, [
                      ...failed,
                      deployment.deploymentId,
                    ]) !== undefined;
                  if (otherAvailable && attempt >= resilience.maxAttempts - 2) {
                    failed.add(deployment.deploymentId);
                  }
                }
                if (succeededAttempt) {
                  const serialized = serializeChatResponse(generatedResponse);
                  const normalized =
                    createGenerationResponse(generatedResponse);
                  const tenantContext = request.tenantContext;
                  if (tenantContext !== null) {
                    const cost = calculateTokenCost(
                      deployment.prices,
                      normalized.usage,
                    );
                    request.tokenAccounting = createTokenAccountingRecord({
                      tenantId: tenantContext.tenantId,
                      keyId: tenantContext.keyId,
                      ...(tenantContext.teamId !== undefined
                        ? { teamId: tenantContext.teamId }
                        : {}),
                      deploymentId: deployment.deploymentId,
                      stream: false,
                      usage: normalized.usage,
                      ...(cost !== undefined ? { cost } : {}),
                    });
                  }
                  return reply.type("application/json").send(serialized);
                }
              }
              if (lastError !== undefined) {
                throw lastError instanceof NormalizedProviderError
                  ? normalizeProxyError(lastError)
                  : new ProxyError("internal_error");
              }
              throw new ProxyError("deployment_unavailable");
            } finally {
              clearTimeout(timer);
            }
          }

          // Streaming path.
          const control = createStreamControl();
          const deadline = setTimeout(
            () => control.abort("timeout"),
            deadlineMs,
          );
          deadline.unref();
          let markSettled: () => void = () => {};
          const settled = new Promise<void>((resolve) => {
            markSettled = resolve;
          });
          const entry: ActiveStream = { control, settled };
          activeStreams.add(entry);
          try {
            const failed = new Set<string>();
            let lastError: unknown;
            let succeeded = false;
            let streamAttemptCount = 0;
            while (!succeeded && failed.size < 100) {
              if (control.signal.aborted) {
                throw new ProxyError(
                  control.reason === "timeout"
                    ? "upstream_timeout"
                    : "internal_error",
                );
              }
              const selected = router.select(requirements, [...failed]);
              if (selected === undefined) {
                if (lastError !== undefined) break;
                throw new ProxyError("deployment_unavailable");
              }
              const { adapter, deployment } = selected;
              streamAttemptCount += 1;
              const breaker = circuitRegistry?.get(deployment.deploymentId);
              if (breaker?.isOpen()) {
                failed.add(deployment.deploymentId);
                continue;
              }
              if (breaker && !breaker.canExecute()) {
                failed.add(deployment.deploymentId);
                continue;
              }

              const streamOperation = adapter.stream;
              if (streamOperation === undefined) {
                failed.add(deployment.deploymentId);
                continue;
              }

              let credential: ResolvedProviderCredential | undefined;
              if (deployment.credentialId !== undefined) {
                try {
                  credential = credentialStore?.resolve(
                    deployment.credentialId,
                  );
                } catch {
                  throw new ProxyError("credential_unavailable");
                }
                if (credential === undefined)
                  throw new ProxyError("credential_unavailable");
              }

              const invocation = {
                request: parsed.request,
                deployment,
                signal: control.signal,
                ...(credential !== undefined ? { credential } : {}),
              };

              // Prefetch the first event so retry/fallback can occur before
              // any frame is committed.
              const asyncIterable = streamOperation.call(adapter, invocation);
              const iterator = asyncIterable[Symbol.asyncIterator]();
              let first: IteratorResult<NormalizedStreamEvent>;
              try {
                first = await raceFirstEvent(iterator, control);
              } catch (error) {
                breaker?.recordFailure();
                lastError = error;
                if (!isRetryableError(error)) {
                  throw mapAdapterError(error);
                }
                const otherAvailable =
                  router.select(requirements, [
                    ...failed,
                    deployment.deploymentId,
                  ]) !== undefined;
                if (
                  otherAvailable &&
                  streamAttemptCount >= resilience.maxAttempts - 1
                ) {
                  failed.add(deployment.deploymentId);
                }
                await iterator.return?.().catch(() => undefined);
                continue;
              }
              if (first.done) {
                lastError = new ProxyError("invalid_provider_response");
                // Not a normalized provider error; do not retry.
                throw new ProxyError("invalid_provider_response");
              }

              const wrapped: AsyncIterable<NormalizedStreamEvent> = {
                [Symbol.asyncIterator]: () => ({
                  async next() {
                    // First call returns the prefetched event; subsequent
                    // calls delegate to the underlying iterator.
                    if (!prefetchedConsumed) {
                      prefetchedConsumed = true;
                      return first;
                    }
                    return iterator.next();
                  },
                  async return() {
                    return (
                      (await iterator.return?.()) ?? {
                        done: true,
                        value: undefined,
                      }
                    );
                  },
                }),
              };
              let prefetchedConsumed = false;

              try {
                const completedCleanly = await streamChatCompletion(
                  reply,
                  wrapped,
                  control,
                  parsed.includeUsage,
                  CHAT_MODEL,
                  (usage) => {
                    const tenantContext = request.tenantContext;
                    if (tenantContext === null) return;
                    const cost =
                      usage === undefined
                        ? undefined
                        : calculateTokenCost(deployment.prices, usage);
                    request.tokenAccounting = createTokenAccountingRecord({
                      tenantId: tenantContext.tenantId,
                      keyId: tenantContext.keyId,
                      ...(tenantContext.teamId !== undefined
                        ? { teamId: tenantContext.teamId }
                        : {}),
                      deploymentId: deployment.deploymentId,
                      stream: true,
                      ...(usage !== undefined ? { usage } : {}),
                      ...(cost !== undefined ? { cost } : {}),
                    });
                  },
                );
                if (completedCleanly) {
                  breaker?.recordSuccess();
                  succeeded = true;
                } else {
                  breaker?.recordFailure();
                  succeeded = true;
                }
              } catch (error) {
                breaker?.recordFailure();
                lastError = error;
                if (!isRetryableError(error)) {
                  throw mapAdapterError(error);
                }
                const otherAvailable =
                  router.select(requirements, [
                    ...failed,
                    deployment.deploymentId,
                  ]) !== undefined;
                if (
                  otherAvailable &&
                  streamAttemptCount >= resilience.maxAttempts - 1
                ) {
                  failed.add(deployment.deploymentId);
                }
                await iterator.return?.().catch(() => undefined);
              }
            }

            if (!succeeded) {
              if (lastError !== undefined) {
                throw mapAdapterError(lastError);
              }
              throw new ProxyError("deployment_unavailable");
            }
            return;
          } finally {
            clearTimeout(deadline);
            activeStreams.delete(entry);
            markSettled();
          }
        } finally {
          active--;
          const record = request.tokenAccounting;
          finalizeReservation(reservation, record);
          enqueueUsageTelemetry(record);
        }
      },
    );
  });
}

async function raceFirstEvent(
  iterator: AsyncIterator<NormalizedStreamEvent>,
  control: StreamControl,
): Promise<IteratorResult<NormalizedStreamEvent>> {
  const before = control.reason;
  if (before !== undefined) {
    throw new ProxyError(
      before === "timeout" ? "upstream_timeout" : "internal_error",
    );
  }

  let onAbort: (() => void) | undefined;
  const aborted = new Promise<true>((resolve) => {
    if (control.signal.aborted) {
      resolve(true);
      return;
    }
    onAbort = () => resolve(true);
    control.signal.addEventListener("abort", onAbort, { once: true });
  });

  const raced = await Promise.race([
    iterator.next().then(
      (result) => ({ kind: "next" as const, result }),
      (error) => ({ kind: "error" as const, error }),
    ),
    aborted.then(() => ({ kind: "abort" as const })),
  ]);

  if (onAbort !== undefined) {
    control.signal.removeEventListener("abort", onAbort);
  }

  if (raced.kind === "error") {
    throw raced.error;
  }
  if (raced.kind === "abort") {
    const reason = control.reason;
    throw new ProxyError(
      reason === "timeout" ? "upstream_timeout" : "internal_error",
    );
  }
  return raced.result;
}
