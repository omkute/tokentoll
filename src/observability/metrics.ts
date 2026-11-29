import type { CircuitSnapshot } from "../reliability/circuit-breaker.js";

const LATENCY_BUCKETS_MS = [
  1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000,
] as const;

export class MetricsRegistry {
  private readonly requestsByLabel = new Map<string, number>();
  private readonly tokensByLabel = new Map<string, number>();
  private cacheHits = 0;
  private cacheMisses = 0;
  private rateLimitedTotal = 0;
  private budgetRejectedTotal = 0;
  private piiRedactedTotal = 0;
  private guardrailsBlockedTotal = 0;
  private latencyCount = 0;
  private latencySumMs = 0;
  private readonly latencyBuckets = new Array<number>(
    LATENCY_BUCKETS_MS.length,
  ).fill(0);
  private overheadCount = 0;
  private overheadSumMs = 0;
  private readonly overheadBuckets = new Array<number>(
    LATENCY_BUCKETS_MS.length,
  ).fill(0);

  recordRequest(input: {
    readonly provider: string;
    readonly model: string;
    readonly statusCode: number;
    readonly latencyMs: number;
    readonly gatewayOverheadMs: number;
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly cacheHit: boolean;
  }): void {
    const label = `provider="${escapeLabel(input.provider)}",model="${escapeLabel(input.model)}",status="${input.statusCode}"`;
    this.requestsByLabel.set(label, (this.requestsByLabel.get(label) ?? 0) + 1);

    if (input.promptTokens > 0) {
      const pLabel = `provider="${escapeLabel(input.provider)}",type="prompt"`;
      this.tokensByLabel.set(
        pLabel,
        (this.tokensByLabel.get(pLabel) ?? 0) + input.promptTokens,
      );
    }
    if (input.completionTokens > 0) {
      const cLabel = `provider="${escapeLabel(input.provider)}",type="completion"`;
      this.tokensByLabel.set(
        cLabel,
        (this.tokensByLabel.get(cLabel) ?? 0) + input.completionTokens,
      );
    }

    if (input.cacheHit) {
      this.cacheHits += 1;
    } else {
      this.cacheMisses += 1;
    }

    this.latencyCount += 1;
    this.latencySumMs += input.latencyMs;
    for (let i = 0; i < LATENCY_BUCKETS_MS.length; i += 1) {
      const bound = LATENCY_BUCKETS_MS[i]!;
      if (input.latencyMs <= bound) {
        this.latencyBuckets[i] = (this.latencyBuckets[i] ?? 0) + 1;
      }
    }

    this.overheadCount += 1;
    this.overheadSumMs += input.gatewayOverheadMs;
    for (let i = 0; i < LATENCY_BUCKETS_MS.length; i += 1) {
      const bound = LATENCY_BUCKETS_MS[i]!;
      if (input.gatewayOverheadMs <= bound) {
        this.overheadBuckets[i] = (this.overheadBuckets[i] ?? 0) + 1;
      }
    }
  }

  recordRateLimited(): void {
    this.rateLimitedTotal += 1;
  }

  recordBudgetRejected(): void {
    this.budgetRejectedTotal += 1;
  }

  recordPiiRedacted(count = 1): void {
    this.piiRedactedTotal += count;
  }

  recordGuardrailBlocked(): void {
    this.guardrailsBlockedTotal += 1;
  }

  toPrometheusText(extra: {
    readonly inflightRequests: number;
    readonly circuits: readonly CircuitSnapshot[];
  }): string {
    const lines: string[] = [];

    lines.push(
      "# HELP tokentoll_requests_total Total gateway proxy requests",
      "# TYPE tokentoll_requests_total counter",
    );
    for (const [labels, count] of this.requestsByLabel.entries()) {
      lines.push(`tokentoll_requests_total{${labels}} ${count}`);
    }

    lines.push(
      "# HELP tokentoll_tokens_total Total tokens processed by provider and type",
      "# TYPE tokentoll_tokens_total counter",
    );
    for (const [labels, count] of this.tokensByLabel.entries()) {
      lines.push(`tokentoll_tokens_total{${labels}} ${count}`);
    }

    lines.push(
      "# HELP tokentoll_cache_events_total Cache hit and miss counts",
      "# TYPE tokentoll_cache_events_total counter",
      `tokentoll_cache_events_total{result="hit"} ${this.cacheHits}`,
      `tokentoll_cache_events_total{result="miss"} ${this.cacheMisses}`,
      "# HELP tokentoll_rate_limited_total Total requests rejected by rate limiter",
      "# TYPE tokentoll_rate_limited_total counter",
      `tokentoll_rate_limited_total ${this.rateLimitedTotal}`,
      "# HELP tokentoll_budget_rejected_total Total requests rejected by token budget",
      "# TYPE tokentoll_budget_rejected_total counter",
      `tokentoll_budget_rejected_total ${this.budgetRejectedTotal}`,
      "# HELP tokentoll_guardrail_pii_redacted_total Total number of PII entities redacted by guardrails",
      "# TYPE tokentoll_guardrail_pii_redacted_total counter",
      `tokentoll_guardrail_pii_redacted_total ${this.piiRedactedTotal}`,
      "# HELP tokentoll_guardrail_blocked_total Total requests blocked by guardrails",
      "# TYPE tokentoll_guardrail_blocked_total counter",
      `tokentoll_guardrail_blocked_total ${this.guardrailsBlockedTotal}`,
      "# HELP tokentoll_inflight_requests Current in-flight proxy requests",
      "# TYPE tokentoll_inflight_requests gauge",
      `tokentoll_inflight_requests ${extra.inflightRequests}`,
    );

    lines.push(
      "# HELP tokentoll_request_duration_ms End-to-end request latency in milliseconds",
      "# TYPE tokentoll_request_duration_ms histogram",
    );
    for (let i = 0; i < LATENCY_BUCKETS_MS.length; i += 1) {
      lines.push(
        `tokentoll_request_duration_ms_bucket{le="${LATENCY_BUCKETS_MS[i]}"} ${this.latencyBuckets[i] ?? 0}`,
      );
    }
    lines.push(
      `tokentoll_request_duration_ms_bucket{le="+Inf"} ${this.latencyCount}`,
      `tokentoll_request_duration_ms_sum ${this.latencySumMs}`,
      `tokentoll_request_duration_ms_count ${this.latencyCount}`,
    );

    lines.push(
      "# HELP tokentoll_gateway_overhead_ms Gateway processing overhead excluding upstream provider latency",
      "# TYPE tokentoll_gateway_overhead_ms histogram",
    );
    for (let i = 0; i < LATENCY_BUCKETS_MS.length; i += 1) {
      lines.push(
        `tokentoll_gateway_overhead_ms_bucket{le="${LATENCY_BUCKETS_MS[i]}"} ${this.overheadBuckets[i] ?? 0}`,
      );
    }
    lines.push(
      `tokentoll_gateway_overhead_ms_bucket{le="+Inf"} ${this.overheadCount}`,
      `tokentoll_gateway_overhead_ms_sum ${this.overheadSumMs}`,
      `tokentoll_gateway_overhead_ms_count ${this.overheadCount}`,
    );

    lines.push(
      "# HELP tokentoll_circuit_state Circuit breaker state (0=closed, 1=half_open, 2=open)",
      "# TYPE tokentoll_circuit_state gauge",
    );
    for (const c of extra.circuits) {
      const val = c.state === "closed" ? 0 : c.state === "half_open" ? 1 : 2;
      lines.push(
        `tokentoll_circuit_state{provider="${escapeLabel(c.provider)}"} ${val}`,
      );
    }

    return `${lines.join("\n")}\n`;
  }
}

function escapeLabel(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}
