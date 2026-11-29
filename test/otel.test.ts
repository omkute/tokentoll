import { describe, expect, it } from "bun:test";
import type { RequestLogRecord } from "../src/db/types.js";
import { OtelExporter } from "../src/observability/otel.js";

describe("OpenTelemetry OTLP Instrumentation", () => {
  const sampleLog: RequestLogRecord = {
    id: "log-1",
    requestId: "req-1",
    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    userId: "usr-1",
    userEmail: "engineer@company.com",
    roleName: "engineer",
    virtualKeyId: "vk-1",
    provider: "openai",
    model: "gpt-4o",
    statusCode: 200,
    promptTokens: 15,
    completionTokens: 30,
    totalTokens: 45,
    costUsd: 0.0025,
    latencyMs: 120,
    gatewayOverheadMs: 4,
    ttftMs: 45,
    cacheHit: false,
    failoverFrom: null,
    retryCount: 0,
    stream: true,
    errorMessage: null,
    createdAt: "2026-01-15T10:00:00.000Z",
  };

  it("builds compliant OTLP resourceSpans payload with GenAI attributes", () => {
    const exporter = new OtelExporter({
      endpoint: "http://localhost:4318",
      serviceName: "tokentoll-test",
    });

    expect(exporter.endpoint).toBe("http://localhost:4318/v1/traces");

    const payload = exporter.buildPayload([sampleLog]) as {
      resourceSpans: Array<{
        resource: { attributes: Array<{ key: string }> };
        scopeSpans: Array<{
          spans: Array<{
            traceId: string;
            name: string;
            attributes: Array<{
              key: string;
              value: {
                stringValue?: string;
                intValue?: string;
                boolValue?: boolean;
              };
            }>;
            status: { code: number };
          }>;
        }>;
      }>;
    };

    expect(payload.resourceSpans).toHaveLength(1);
    const scopeSpan = payload.resourceSpans[0]!.scopeSpans[0]!;
    expect(scopeSpan.spans).toHaveLength(1);

    const span = scopeSpan.spans[0]!;
    expect(span.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(span.name).toBe("chat.completions openai/gpt-4o");
    expect(span.status.code).toBe(1); // OK

    const attrs = Object.fromEntries(
      span.attributes.map((a) => [
        a.key,
        a.value.stringValue ?? a.value.intValue ?? a.value.boolValue,
      ]),
    );

    expect(attrs["gen_ai.system"]).toBe("openai");
    expect(attrs["gen_ai.request.model"]).toBe("gpt-4o");
    expect(attrs["gen_ai.usage.prompt_tokens"]).toBe("15");
    expect(attrs["gen_ai.usage.completion_tokens"]).toBe("30");
    expect(attrs["gen_ai.usage.total_tokens"]).toBe("45");
    expect(attrs["http.response.status_code"]).toBe("200");
    expect(attrs["tokentoll.user_id"]).toBe("usr-1");
    expect(attrs["tokentoll.role"]).toBe("engineer");
    expect(attrs["tokentoll.stream"]).toBe(true);
    expect(attrs["tokentoll.ttft_ms"]).toBe("45");
  });

  it("normalizes short or non-standard trace IDs to 32 hex chars", () => {
    const exporter = new OtelExporter({
      endpoint: "http://localhost:4318/v1/traces",
    });

    const shortLog: RequestLogRecord = {
      ...sampleLog,
      traceId: "abc123",
    };

    const payload = exporter.buildPayload([shortLog]) as {
      resourceSpans: Array<{
        scopeSpans: Array<{
          spans: Array<{ traceId: string }>;
        }>;
      }>;
    };
    const span = payload.resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect(span.traceId).toHaveLength(32);
    expect(span.traceId.endsWith("abc123")).toBe(true);
  });

  it("exports batch to mock HTTP server gracefully", async () => {
    let receivedPayload: unknown = null;
    const server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        if (req.method === "POST" && req.url.endsWith("/v1/traces")) {
          receivedPayload = await req.json();
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const exporter = new OtelExporter({
        endpoint: `http://127.0.0.1:${server.port}`,
      });

      const success = await exporter.exportBatch([sampleLog]);
      expect(success).toBe(true);
      expect(receivedPayload).not.toBeNull();
      exporter.close();
    } finally {
      server.stop();
    }
  });
});
