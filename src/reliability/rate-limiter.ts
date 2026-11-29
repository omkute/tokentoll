import type { GatewayRateLimiter } from "./redis.js";

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetSeconds: number;
}

/**
 * In-memory 60-second sliding-window RPM limiter (Phase 2 swaps to Redis).
 */
export class SlidingWindowRateLimiter implements GatewayRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly windowMs = 60_000;

  check(key: string, limitRpm: number, now = Date.now()): RateLimitResult {
    if (limitRpm <= 0) {
      return { allowed: true, limit: 0, remaining: 0, resetSeconds: 60 };
    }
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= limitRpm) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? now;
      const resetSeconds = Math.max(
        1,
        Math.ceil((oldest + this.windowMs - now) / 1000),
      );
      return {
        allowed: false,
        limit: limitRpm,
        remaining: 0,
        resetSeconds,
      };
    }

    active.push(now);
    this.buckets.set(key, active);
    const oldest = active[0] ?? now;
    return {
      allowed: true,
      limit: limitRpm,
      remaining: Math.max(0, limitRpm - active.length),
      resetSeconds: Math.max(
        1,
        Math.ceil((oldest + this.windowMs - now) / 1000),
      ),
    };
  }
}
