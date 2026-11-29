import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { calculateCostUsd } from "../analytics/pricing.js";
import type { GatewayConfig } from "../config.js";
import { BudgetExceededError, type GatewayStore } from "../db/client.js";
import type { ProviderConfigRecord, ProviderKind } from "../db/types.js";
import type { MetricsRegistry } from "../observability/metrics.js";
import {
  resolveTraceContext,
  type TelemetryPipeline,
} from "../observability/telemetry.js";
import {
  isModelAllowed,
  resolveCandidateProviders,
} from "../providers/router.js";
import {
  UpstreamProviderError,
  estimatePromptTokens,
  type ChatCompletionRequest,
  type ChatMessage,
  type NormalizedChatResponse,
  type ProviderAdapter,
} from "../providers/types.js";
import type { CircuitBreakerRegistry } from "../reliability/circuit-breaker.js";
import type { ConcurrencyGate } from "../reliability/concurrency.js";
import type { GatewayCache, GatewayRateLimiter } from "../reliability/redis.js";
import { withExponentialRetries } from "../reliability/retry.js";
import { decryptSecret, hashToken } from "../security/crypto.js";
import { evaluateGuardrails } from "../security/guardrails.js";

export interface GatewayRuntimeDeps {
  readonly config: GatewayConfig;
  readonly store: GatewayStore;
  readonly adapters: ReadonlyMap<ProviderKind, ProviderAdapter>;
  readonly concurrencyGate: ConcurrencyGate;
  readonly circuitBreakers: CircuitBreakerRegistry;
  readonly rateLimiter: GatewayRateLimiter;
  readonly responseCache: GatewayCache<NormalizedChatResponse>;
  readonly metrics: MetricsRegistry;
  readonly telemetry: TelemetryPipeline;
}

function extractVirtualKeyHeader(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): string | null {
  const vk = headers["x-bf-vk"];
  if (typeof vk === "string" && vk.trim()) {
    return vk.trim();
  }
  const goog = headers["x-goog-api-key"];
  if (typeof goog === "string" && goog.trim().startsWith("sk-bf-")) {
    return goog.trim();
  }
  const auth = headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

function parseChatRequest(body: unknown): ChatCompletionRequest | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (typeof record.model !== "string" || record.model.trim() === "") {
    return null;
  }
  if (!Array.isArray(record.messages) || record.messages.length === 0) {
    return null;
  }
  const messages: ChatMessage[] = [];
  for (const item of record.messages) {
    if (typeof item !== "object" || item === null) {
      return null;
    }
    const m = item as Record<string, unknown>;
    if (
      (m.role !== "system" &&
        m.role !== "user" &&
        m.role !== "assistant" &&
        m.role !== "tool") ||
      typeof m.content !== "string"
    ) {
      return null;
    }
    messages.push({ role: m.role, content: m.content });
  }
  return {
    model: record.model.trim(),
    messages,
    ...(typeof record.temperature === "number"
      ? { temperature: record.temperature }
      : {}),
    ...(typeof record.max_tokens === "number"
      ? { max_tokens: record.max_tokens }
      : {}),
    ...(typeof record.stream === "boolean" ? { stream: record.stream } : {}),
  };
}

function buildCacheKey(userId: string, req: ChatCompletionRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        userId,
        model: req.model,
        messages: req.messages,
        max_tokens: req.max_tokens ?? null,
      }),
    )
    .digest("hex");
}

function defaultBaseUrl(kind: ProviderKind): string {
  switch (kind) {
    case "openai":
      return "https://api.openai.com/v1";
    case "gemini":
      return "https://generativelanguage.googleapis.com/v1beta";
    case "ollama":
      return "http://localhost:11434";
    case "anthropic":
      return "https://api.anthropic.com/v1";
    case "azure":
      return "https://your-resource.openai.azure.com";
    case "bedrock":
      return "https://bedrock-runtime.us-east-1.amazonaws.com";
    case "nemotron":
      return "https://integrate.api.nvidia.com/v1";
    case "mock":
      return "mock://local";
  }
}

function decryptProviderKey(
  provider: ProviderConfigRecord,
  masterKey: Buffer,
): string | null {
  if (!provider.encryptedApiKey) {
    return null;
  }
  return decryptSecret(provider.encryptedApiKey, masterKey);
}

function isRetryableError(error: unknown): boolean {
  if (error instanceof UpstreamProviderError) {
    return error.retryable;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return false;
  }
  return true;
}

export function registerGatewayRoutes(
  app: FastifyInstance,
  deps: GatewayRuntimeDeps,
): void {
  app.get("/metrics", async (_request, reply) => {
    const body = deps.metrics.toPrometheusText({
      inflightRequests: deps.concurrencyGate.inFlight(),
      circuits: deps.circuitBreakers.snapshot(),
    });
    return reply
      .header("content-type", "text/plain; version=0.0.4; charset=utf-8")
      .send(body);
  });

  app.get("/v1/models", async (request, reply) => {
    const rawKey = extractVirtualKeyHeader(request.headers);
    if (!rawKey) {
      return reply.code(401).send({
        error: { message: "Missing virtual key", type: "invalid_api_key" },
      });
    }
    const ctx = await deps.store.lookupVirtualKeyContext(hashToken(rawKey));
    if (!ctx || !ctx.virtualKey.enabled || ctx.user.status !== "active") {
      return reply.code(401).send({
        error: { message: "Invalid or disabled key", type: "invalid_api_key" },
      });
    }
    const providers = (await deps.store.listProviders()).filter(
      (p) => p.enabled,
    );
    const data: Array<{
      id: string;
      object: "model";
      owned_by: string;
    }> = [];

    for (const p of providers) {
      for (const m of p.models) {
        const qualified = m.includes("/") ? m : `${p.provider}/${m}`;
        const roleAllowed = isModelAllowed(qualified, ctx.user.allowedModels);
        const keyAllowed =
          ctx.virtualKey.allowedModels === null ||
          isModelAllowed(qualified, ctx.virtualKey.allowedModels);
        if (roleAllowed && keyAllowed) {
          data.push({ id: qualified, object: "model", owned_by: p.provider });
        }
      }
    }
    return reply.send({ object: "list", data });
  });

  const handleChatCompletions = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const startedNs = performance.now();
    const requestId = `req-${randomUUID().slice(0, 12)}`;
    const trace = resolveTraceContext(request.headers);
    reply.header("x-trace-id", trace.traceId);
    reply.header("traceparent", trace.traceparent);

    if (!deps.concurrencyGate.tryAcquire()) {
      return reply
        .code(503)
        .header("retry-after", "1")
        .send({
          error: {
            message: "Gateway concurrency limit reached",
            type: "server_overloaded",
          },
        });
    }

    let reservedUserId: string | null = null;
    let reservedTokens = 0;

    try {
      const rawKey = extractVirtualKeyHeader(request.headers);
      if (!rawKey) {
        return reply.code(401).send({
          error: {
            message: "Missing virtual key (Authorization: Bearer sk-bf-...)",
            type: "invalid_api_key",
          },
        });
      }

      const keyCtx = await deps.store.lookupVirtualKeyContext(
        hashToken(rawKey),
      );
      if (
        !keyCtx ||
        !keyCtx.virtualKey.enabled ||
        keyCtx.user.status !== "active"
      ) {
        return reply.code(401).send({
          error: {
            message: "Invalid or disabled virtual key",
            type: "invalid_api_key",
          },
        });
      }

      const { virtualKey, user } = keyCtx;
      const effectiveRpm = virtualKey.rateLimitRpm ?? user.rateLimitRpm;
      const rateResult = await deps.rateLimiter.check(
        virtualKey.id,
        effectiveRpm,
      );
      reply.header("x-ratelimit-limit", String(rateResult.limit));
      reply.header("x-ratelimit-remaining", String(rateResult.remaining));
      reply.header("x-ratelimit-reset", String(rateResult.resetSeconds));

      if (!rateResult.allowed) {
        deps.metrics.recordRateLimited();
        return reply
          .code(429)
          .header("retry-after", String(rateResult.resetSeconds))
          .send({
            error: {
              message: `Rate limit exceeded (${effectiveRpm} RPM)`,
              type: "rate_limit_exceeded",
            },
          });
      }

      const rawChatReq = parseChatRequest(request.body);
      if (!rawChatReq) {
        return reply.code(400).send({
          error: {
            message: "Invalid chat completion request payload",
            type: "invalid_request_error",
          },
        });
      }

      const guardrails = await deps.store.getGuardrailsSettings();
      const guardrailRes = evaluateGuardrails(rawChatReq.messages, guardrails);
      if (!guardrailRes.allowed) {
        deps.metrics.recordGuardrailBlocked();
        return reply.code(400).send({
          error: {
            message:
              guardrailRes.reason ?? "Request blocked by enterprise guardrails",
            type: "guardrail_violation",
          },
        });
      }
      if (guardrailRes.piiRedactedCount > 0) {
        deps.metrics.recordPiiRedacted(guardrailRes.piiRedactedCount);
      }

      const chatReq: ChatCompletionRequest =
        guardrailRes.piiRedactedCount > 0
          ? { ...rawChatReq, messages: guardrailRes.sanitizedMessages }
          : rawChatReq;

      const roleAllowed = isModelAllowed(chatReq.model, user.allowedModels);
      const keyAllowed =
        virtualKey.allowedModels === null ||
        isModelAllowed(chatReq.model, virtualKey.allowedModels);
      if (!roleAllowed || !keyAllowed) {
        return reply.code(403).send({
          error: {
            message: `Model "${chatReq.model}" is not allowed for role "${user.roleName}"`,
            type: "permission_denied",
          },
        });
      }

      const candidates = resolveCandidateProviders(
        chatReq.model,
        await deps.store.listProviders(),
      );
      if (candidates.length === 0) {
        return reply.code(503).send({
          error: {
            message: `No enabled provider found for model "${chatReq.model}"`,
            type: "provider_unavailable",
          },
        });
      }

      const estimatedPrompt = estimatePromptTokens(chatReq.messages);
      const estimatedReserve =
        estimatedPrompt + Math.min(chatReq.max_tokens ?? 256, 2048);

      try {
        await deps.store.reserveTokens(user.id, estimatedReserve);
        reservedUserId = user.id;
        reservedTokens = estimatedReserve;
      } catch (error) {
        if (error instanceof BudgetExceededError) {
          deps.metrics.recordBudgetRejected();
          return reply.code(429).send({
            error: {
              message: error.message,
              type: "token_budget_exceeded",
            },
          });
        }
        throw error;
      }

      const cacheEligible =
        !chatReq.stream &&
        (chatReq.temperature === 0 || request.headers["x-bf-cache"] === "true");
      const cacheKey = cacheEligible ? buildCacheKey(user.id, chatReq) : null;

      if (cacheKey) {
        const cached = await deps.responseCache.get(cacheKey);
        if (cached) {
          await deps.store.reconcileTokens(user.id, reservedTokens, 0);
          reservedUserId = null;
          await deps.store.touchVirtualKeyLastUsed(virtualKey.id);

          const totalLatencyMs = Math.max(
            0,
            Math.round(performance.now() - startedNs),
          );
          deps.metrics.recordRequest({
            provider: "cache",
            model: chatReq.model,
            statusCode: 200,
            latencyMs: totalLatencyMs,
            gatewayOverheadMs: totalLatencyMs,
            promptTokens: 0,
            completionTokens: 0,
            cacheHit: true,
          });
          deps.telemetry.enqueue({
            id: `log-${randomUUID().slice(0, 12)}`,
            requestId,
            traceId: trace.traceId,
            userId: user.id,
            userEmail: user.email,
            roleName: user.roleName,
            virtualKeyId: virtualKey.id,
            provider: "cache",
            model: chatReq.model,
            statusCode: 200,
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            costUsd: 0,
            latencyMs: totalLatencyMs,
            gatewayOverheadMs: totalLatencyMs,
            ttftMs: null,
            cacheHit: true,
            failoverFrom: null,
            retryCount: 0,
            stream: false,
            errorMessage: null,
            createdAt: new Date().toISOString(),
          });
          return reply.header("x-cache", "HIT").send(cached);
        }
      }

      reply.header("x-cache", "MISS");

      let upstreamMs = 0;
      let retryCount = 0;
      let failoverFrom: string | null = null;
      let lastError: unknown = null;

      if (!chatReq.stream) {
        for (const candidate of candidates) {
          const providerKind = candidate.config.provider;
          if (!deps.circuitBreakers.canExecute(providerKind)) {
            failoverFrom ??= providerKind;
            continue;
          }
          const adapter = deps.adapters.get(providerKind);
          if (!adapter) {
            continue;
          }
          const apiKey = decryptProviderKey(
            candidate.config,
            deps.config.masterEncryptionKey,
          );
          const baseUrl =
            candidate.config.baseUrl || defaultBaseUrl(providerKind);

          try {
            const upStart = performance.now();
            const retried = await withExponentialRetries(
              async () => {
                const signal = AbortSignal.timeout(
                  deps.config.requestTimeoutMs,
                );
                return adapter.complete(chatReq, {
                  apiKey,
                  baseUrl,
                  model: candidate.model,
                  signal,
                });
              },
              {
                maxRetries: deps.config.maxRetries,
                shouldRetry: isRetryableError,
              },
            );
            upstreamMs += performance.now() - upStart;
            retryCount += retried.retriesUsed;
            deps.circuitBreakers.recordSuccess(providerKind);

            const responsePayload = retried.value;
            const totalTokens = responsePayload.usage.total_tokens;
            await deps.store.reconcileTokens(
              user.id,
              reservedTokens,
              totalTokens,
            );
            reservedUserId = null;
            await deps.store.touchVirtualKeyLastUsed(virtualKey.id);

            if (cacheKey) {
              await deps.responseCache.set(cacheKey, responsePayload);
            }

            const totalLatencyMs = Math.max(
              0,
              Math.round(performance.now() - startedNs),
            );
            const overheadMs = Math.max(
              0,
              Math.round(totalLatencyMs - upstreamMs),
            );

            const costUsd = calculateCostUsd(
              candidate.model,
              responsePayload.usage.prompt_tokens,
              responsePayload.usage.completion_tokens,
            );

            deps.metrics.recordRequest({
              provider: providerKind,
              model: candidate.model,
              statusCode: 200,
              latencyMs: totalLatencyMs,
              gatewayOverheadMs: overheadMs,
              promptTokens: responsePayload.usage.prompt_tokens,
              completionTokens: responsePayload.usage.completion_tokens,
              cacheHit: false,
            });
            deps.telemetry.enqueue({
              id: `log-${randomUUID().slice(0, 12)}`,
              requestId,
              traceId: trace.traceId,
              userId: user.id,
              userEmail: user.email,
              roleName: user.roleName,
              virtualKeyId: virtualKey.id,
              provider: providerKind,
              model: candidate.model,
              statusCode: 200,
              promptTokens: responsePayload.usage.prompt_tokens,
              completionTokens: responsePayload.usage.completion_tokens,
              totalTokens,
              costUsd,
              latencyMs: totalLatencyMs,
              gatewayOverheadMs: overheadMs,
              ttftMs: null,
              cacheHit: false,
              failoverFrom,
              retryCount,
              stream: false,
              errorMessage: null,
              createdAt: new Date().toISOString(),
            });

            return reply
              .header("x-provider-used", providerKind)
              .send(responsePayload);
          } catch (error) {
            lastError = error;
            deps.circuitBreakers.recordFailure(providerKind);
            failoverFrom ??= providerKind;
          }
        }

        // All providers failed
        await deps.store.reconcileTokens(user.id, reservedTokens, 0);
        reservedUserId = null;
        const statusCode =
          lastError instanceof UpstreamProviderError
            ? lastError.statusCode
            : 502;
        const message =
          lastError instanceof Error
            ? lastError.message
            : "All upstream providers failed";
        const totalLatencyMs = Math.max(
          0,
          Math.round(performance.now() - startedNs),
        );
        deps.metrics.recordRequest({
          provider: failoverFrom ?? "unknown",
          model: chatReq.model,
          statusCode,
          latencyMs: totalLatencyMs,
          gatewayOverheadMs: totalLatencyMs,
          promptTokens: 0,
          completionTokens: 0,
          cacheHit: false,
        });
        deps.telemetry.enqueue({
          id: `log-${randomUUID().slice(0, 12)}`,
          requestId,
          traceId: trace.traceId,
          userId: user.id,
          userEmail: user.email,
          roleName: user.roleName,
          virtualKeyId: virtualKey.id,
          provider: failoverFrom ?? "unknown",
          model: chatReq.model,
          statusCode,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          latencyMs: totalLatencyMs,
          gatewayOverheadMs: totalLatencyMs,
          ttftMs: null,
          cacheHit: false,
          failoverFrom,
          retryCount,
          stream: false,
          errorMessage: message,
          createdAt: new Date().toISOString(),
        });
        return reply.code(statusCode).send({
          error: { message, type: "upstream_error" },
        });
      }

      // Streaming SSE path with pre-stream failover
      const abortController = new AbortController();
      request.raw.on("close", () => {
        abortController.abort(new Error("Client closed connection"));
      });

      let chosenProvider: ProviderKind = candidates[0]!.config.provider;
      let chosenModel = candidates[0]!.model;
      let startedStream = false;
      let ttftMs: number | null = null;
      let promptTokens = estimatedPrompt;
      let completionTokens = 0;
      let chunkChars = 0;
      let streamErrorMsg: string | null = null;

      for (const candidate of candidates) {
        const providerKind = candidate.config.provider;
        if (!deps.circuitBreakers.canExecute(providerKind)) {
          failoverFrom ??= providerKind;
          continue;
        }
        const adapter = deps.adapters.get(providerKind);
        if (!adapter) {
          continue;
        }
        const apiKey = decryptProviderKey(
          candidate.config,
          deps.config.masterEncryptionKey,
        );
        const baseUrl =
          candidate.config.baseUrl || defaultBaseUrl(providerKind);
        const timeoutSignal = AbortSignal.timeout(deps.config.requestTimeoutMs);
        const combinedSignal = AbortSignal.any([
          abortController.signal,
          timeoutSignal,
        ]);

        try {
          const upStart = performance.now();
          const iterable = adapter.stream(chatReq, {
            apiKey,
            baseUrl,
            model: candidate.model,
            signal: combinedSignal,
          });
          const iterator = iterable[Symbol.asyncIterator]();
          const first = await iterator.next();

          chosenProvider = providerKind;
          chosenModel = candidate.model;
          startedStream = true;

          reply.hijack();
          reply.raw.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-trace-id": trace.traceId,
            traceparent: trace.traceparent,
            "x-provider-used": providerKind,
            "x-cache": "MISS",
          });

          const emitChunk = (
            chunk: Awaited<ReturnType<typeof iterator.next>>,
          ) => {
            if (chunk.done) {
              return;
            }
            if (ttftMs === null) {
              ttftMs = Math.max(0, Math.round(performance.now() - startedNs));
            }
            const val = chunk.value;
            chunkChars += val.choices[0]?.delta?.content?.length ?? 0;
            if (val.usage) {
              promptTokens = val.usage.prompt_tokens;
              completionTokens = val.usage.completion_tokens;
            }
            reply.raw.write(`data: ${JSON.stringify(val)}\n\n`);
          };

          emitChunk(first);
          while (!combinedSignal.aborted) {
            const next = await iterator.next();
            if (next.done) {
              break;
            }
            emitChunk(next);
          }

          upstreamMs = performance.now() - upStart;
          deps.circuitBreakers.recordSuccess(providerKind);
          if (!combinedSignal.aborted) {
            reply.raw.write("data: [DONE]\n\n");
          }
          reply.raw.end();
          break;
        } catch (error) {
          lastError = error;
          deps.circuitBreakers.recordFailure(providerKind);
          if (startedStream) {
            streamErrorMsg =
              error instanceof Error ? error.message : "Stream interrupted";
            reply.raw.end();
            break;
          }
          failoverFrom ??= providerKind;
        }
      }

      if (!startedStream) {
        await deps.store.reconcileTokens(user.id, reservedTokens, 0);
        reservedUserId = null;
        const statusCode =
          lastError instanceof UpstreamProviderError
            ? lastError.statusCode
            : 502;
        return reply.code(statusCode).send({
          error: {
            message:
              lastError instanceof Error
                ? lastError.message
                : "Stream failed on all providers",
            type: "upstream_error",
          },
        });
      }

      const finalCompletion =
        completionTokens > 0
          ? completionTokens
          : Math.max(1, Math.ceil(chunkChars / 4));
      const totalTokens = promptTokens + finalCompletion;
      await deps.store.reconcileTokens(user.id, reservedTokens, totalTokens);
      reservedUserId = null;
      await deps.store.touchVirtualKeyLastUsed(virtualKey.id);

      const totalLatencyMs = Math.max(
        0,
        Math.round(performance.now() - startedNs),
      );
      const overheadMs = Math.max(0, Math.round(totalLatencyMs - upstreamMs));
      const statusCode = streamErrorMsg ? 500 : 200;

      const costUsd = calculateCostUsd(
        chosenModel,
        promptTokens,
        finalCompletion,
      );

      deps.metrics.recordRequest({
        provider: chosenProvider,
        model: chosenModel,
        statusCode,
        latencyMs: totalLatencyMs,
        gatewayOverheadMs: overheadMs,
        promptTokens,
        completionTokens: finalCompletion,
        cacheHit: false,
      });
      deps.telemetry.enqueue({
        id: `log-${randomUUID().slice(0, 12)}`,
        requestId,
        traceId: trace.traceId,
        userId: user.id,
        userEmail: user.email,
        roleName: user.roleName,
        virtualKeyId: virtualKey.id,
        provider: chosenProvider,
        model: chosenModel,
        statusCode,
        promptTokens,
        completionTokens: finalCompletion,
        totalTokens,
        costUsd,
        latencyMs: totalLatencyMs,
        gatewayOverheadMs: overheadMs,
        ttftMs,
        cacheHit: false,
        failoverFrom,
        retryCount,
        stream: true,
        errorMessage: streamErrorMsg,
        createdAt: new Date().toISOString(),
      });
      return;
    } finally {
      if (reservedUserId !== null && reservedTokens > 0) {
        try {
          await deps.store.reconcileTokens(reservedUserId, reservedTokens, 0);
        } catch {
          // Best-effort release on unexpected error
        }
      }
      deps.concurrencyGate.release();
    }
  };

  app.post("/v1/chat/completions", handleChatCompletions);
  app.post("/openai/v1/chat/completions", handleChatCompletions);
}
