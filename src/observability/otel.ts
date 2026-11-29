import { randomBytes } from "node:crypto";
import type { RequestLogRecord } from "../db/types.js";

export interface OtelExporterOptions {
  readonly endpoint: string;
  readonly serviceName?: string;
  readonly headers?: Record<string, string>;
  readonly timeoutMs?: number;
}

interface OtelKeyValue {
  readonly key: string;
  readonly value: {
    readonly stringValue?: string;
    readonly intValue?: string;
    readonly boolValue?: boolean;
    readonly doubleValue?: number;
  };
}

function toOtelAttribute(
  key: string,
  val: string | number | boolean,
): OtelKeyValue {
  if (typeof val === "boolean") {
    return { key, value: { boolValue: val } };
  }
  if (typeof val === "number") {
    if (Number.isInteger(val)) {
      return { key, value: { intValue: String(val) } };
    }
    return { key, value: { doubleValue: val } };
  }
  return { key, value: { stringValue: String(val) } };
}

function normalizeTraceId(id: string): string {
  const clean = id.replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  if (clean.length === 32) {
    return clean;
  }
  if (clean.length > 32) {
    return clean.slice(0, 32);
  }
  return clean.padStart(32, "0");
}

function generateSpanId(): string {
  return randomBytes(8).toString("hex");
}

export class OtelExporter {
  readonly endpoint: string;
  readonly serviceName: string;
  readonly headers: Record<string, string>;
  readonly timeoutMs: number;
  private isClosed = false;

  constructor(options: OtelExporterOptions) {
    let ep = options.endpoint.trim();
    if (!ep.endsWith("/v1/traces")) {
      ep = `${ep.replace(/\/+$/, "")}/v1/traces`;
    }
    this.endpoint = ep;
    this.serviceName = options.serviceName || "tokentoll-gateway";
    this.headers = {
      "content-type": "application/json",
      ...(options.headers ?? {}),
    };
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  buildPayload(logs: readonly RequestLogRecord[]): unknown {
    const spans = logs.map((log) => {
      const traceId = normalizeTraceId(log.traceId);
      const spanId = generateSpanId();
      const endNano = BigInt(Date.parse(log.createdAt)) * 1_000_000n;
      const startNano =
        endNano - BigInt(Math.max(1, log.latencyMs)) * 1_000_000n;

      const attributes: OtelKeyValue[] = [
        toOtelAttribute("gen_ai.system", log.provider),
        toOtelAttribute("gen_ai.request.model", log.model),
        toOtelAttribute("gen_ai.response.model", log.model),
        toOtelAttribute("gen_ai.usage.prompt_tokens", log.promptTokens),
        toOtelAttribute("gen_ai.usage.completion_tokens", log.completionTokens),
        toOtelAttribute("gen_ai.usage.total_tokens", log.totalTokens),
        toOtelAttribute("http.response.status_code", log.statusCode),
        toOtelAttribute("tokentoll.user_id", log.userId),
        toOtelAttribute("tokentoll.user_email", log.userEmail),
        toOtelAttribute("tokentoll.role", log.roleName),
        toOtelAttribute("tokentoll.latency_ms", log.latencyMs),
        toOtelAttribute("tokentoll.gateway_overhead_ms", log.gatewayOverheadMs),
        toOtelAttribute("tokentoll.cache_hit", log.cacheHit),
        toOtelAttribute("tokentoll.retry_count", log.retryCount),
        toOtelAttribute("tokentoll.cost_usd", log.costUsd),
        toOtelAttribute("tokentoll.stream", log.stream),
      ];

      if (log.virtualKeyId) {
        attributes.push(
          toOtelAttribute("tokentoll.virtual_key_id", log.virtualKeyId),
        );
      }
      if (log.failoverFrom) {
        attributes.push(
          toOtelAttribute("tokentoll.failover_from", log.failoverFrom),
        );
      }
      if (log.ttftMs !== null) {
        attributes.push(toOtelAttribute("tokentoll.ttft_ms", log.ttftMs));
      }
      if (log.errorMessage) {
        attributes.push(toOtelAttribute("error.message", log.errorMessage));
      }

      return {
        traceId,
        spanId,
        name: `chat.completions ${log.provider}/${log.model}`,
        kind: 2, // SPAN_KIND_SERVER
        startTimeUnixNano: startNano.toString(),
        endTimeUnixNano: endNano.toString(),
        attributes,
        status: {
          code: log.statusCode < 400 ? 1 : 2, // 1: OK, 2: ERROR
          ...(log.errorMessage ? { message: log.errorMessage } : {}),
        },
      };
    });

    return {
      resourceSpans: [
        {
          resource: {
            attributes: [
              toOtelAttribute("service.name", this.serviceName),
              toOtelAttribute("telemetry.sdk.language", "nodejs"),
              toOtelAttribute("telemetry.sdk.name", "tokentoll-otel"),
            ],
          },
          scopeSpans: [
            {
              scope: {
                name: "tokentoll.gateway",
                version: "1.0.0",
              },
              spans,
            },
          ],
        },
      ],
    };
  }

  async exportBatch(logs: readonly RequestLogRecord[]): Promise<boolean> {
    if (this.isClosed || logs.length === 0) {
      return false;
    }
    const payload = this.buildPayload(logs);
    try {
      const res = await fetch(this.endpoint, {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return res.ok;
    } catch {
      // Non-blocking telemetry delivery
      return false;
    }
  }

  close(): void {
    this.isClosed = true;
  }
}
