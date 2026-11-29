import { Redis } from "ioredis";
import type { RateLimitResult } from "./rate-limiter.js";

export interface GatewayRateLimiter {
  check(
    key: string,
    limitRpm: number,
    now?: number,
  ): Promise<RateLimitResult> | RateLimitResult;
}

export interface GatewayCache<T> {
  get(key: string, now?: number): Promise<T | undefined> | (T | undefined);
  set(key: string, value: T, now?: number): Promise<void> | void;
  clear?(): Promise<void> | void;
}

export function createRedisClient(url: string): Redis {
  const client = new Redis(url, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: true,
  });
  client.on("error", (err) => {
    console.warn("[tokentoll:redis] Client error:", err.message);
  });
  return client;
}

/**
 * Distributed sliding-window rate limiter using Redis sorted sets.
 */
export class RedisRateLimiter implements GatewayRateLimiter {
  private readonly windowMs = 60_000;

  constructor(
    private readonly redis: Redis,
    private readonly keyPrefix = "tokentoll:ratelimit:",
  ) {}

  async check(
    key: string,
    limitRpm: number,
    now = Date.now(),
  ): Promise<RateLimitResult> {
    if (limitRpm <= 0) {
      return { allowed: true, limit: 0, remaining: 0, resetSeconds: 60 };
    }

    const redisKey = `${this.keyPrefix}${key}`;
    const cutoff = now - this.windowMs;
    const member = `${now}:${Math.random().toString(36).slice(2, 8)}`;

    // Atomic pipeline: remove expired, count active, add current, set TTL
    const pipeline = this.redis.pipeline();
    pipeline.zremrangebyscore(redisKey, 0, cutoff);
    pipeline.zcard(redisKey);
    pipeline.zrange(redisKey, 0, 0, "WITHSCORES");
    pipeline.expire(redisKey, Math.ceil(this.windowMs / 1000) * 2);

    const results = await pipeline.exec();
    const count = (results?.[1]?.[1] as number) ?? 0;
    const oldestItem = results?.[2]?.[1] as string[] | undefined;
    const oldestTimestamp =
      oldestItem && oldestItem.length >= 2 ? Number(oldestItem[1]) : now;

    const resetSeconds = Math.max(
      1,
      Math.ceil((oldestTimestamp + this.windowMs - now) / 1000),
    );

    if (count >= limitRpm) {
      return {
        allowed: false,
        limit: limitRpm,
        remaining: 0,
        resetSeconds,
      };
    }

    // Add current request timestamp
    await this.redis.zadd(redisKey, now, member);

    return {
      allowed: true,
      limit: limitRpm,
      remaining: Math.max(0, limitRpm - (count + 1)),
      resetSeconds,
    };
  }
}

/**
 * Distributed TTL response cache backed by Redis JSON strings.
 */
export class RedisCache<T> implements GatewayCache<T> {
  private hits = 0;
  private misses = 0;

  constructor(
    private readonly redis: Redis,
    private readonly ttlMs: number,
    private readonly keyPrefix = "tokentoll:cache:",
  ) {}

  async get(key: string): Promise<T | undefined> {
    try {
      const raw = await this.redis.get(`${this.keyPrefix}${key}`);
      if (!raw) {
        this.misses += 1;
        return undefined;
      }
      this.hits += 1;
      return JSON.parse(raw) as T;
    } catch {
      this.misses += 1;
      return undefined;
    }
  }

  async set(key: string, value: T): Promise<void> {
    try {
      const serialized = JSON.stringify(value);
      const ttlSec = Math.max(1, Math.ceil(this.ttlMs / 1000));
      await this.redis.set(`${this.keyPrefix}${key}`, serialized, "EX", ttlSec);
    } catch {
      // non-fatal
    }
  }

  async clear(): Promise<void> {
    const keys = await this.redis.keys(`${this.keyPrefix}*`);
    if (keys.length > 0) {
      await this.redis.del(...keys);
    }
  }

  stats(): { hits: number; misses: number } {
    return { hits: this.hits, misses: this.misses };
  }
}
