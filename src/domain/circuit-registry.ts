import type { ResilienceConfig } from "../config.js";

export type CircuitState = "closed" | "open" | "half-open";

export interface CircuitBreaker {
  readonly state: CircuitState;
  recordSuccess(): void;
  recordFailure(): void;
  isOpen(): boolean;
  hasProbeSlot(): boolean;
  canExecute(): boolean;
  dispose(): void;
}

export interface CircuitRegistry {
  get(deploymentId: string): CircuitBreaker;
  dispose(): void;
}

export interface CircuitBreakerOptions {
  readonly failureThreshold: number;
  readonly failureWindowMs: number;
  readonly resetTimeoutMs: number;
  readonly halfOpenProbeLimit: number;
  readonly now?: () => number;
  readonly scheduleTimeout?: (callback: () => void, delayMs: number) => unknown;
  readonly cancelTimeout?: (handle: unknown) => void;
}

const DEFAULT_RESILIENCE: ResilienceConfig = Object.freeze({
  maxAttempts: 3,
  failureThreshold: 5,
  failureWindowMs: 60_000,
  resetTimeoutMs: 30_000,
  halfOpenProbeLimit: 1,
});

function normalizeConfig(input: unknown): ResilienceConfig {
  if (input !== null && typeof input === "object") {
    const record = input as Record<string, unknown>;
    if (
      typeof record.failureThreshold === "number" ||
      typeof record.failureWindowMs === "number" ||
      typeof record.resetTimeoutMs === "number" ||
      typeof record.halfOpenProbeLimit === "number" ||
      typeof record.maxAttempts === "number"
    ) {
      return Object.freeze({
        maxAttempts:
          typeof record.maxAttempts === "number"
            ? record.maxAttempts
            : DEFAULT_RESILIENCE.maxAttempts,
        failureThreshold:
          typeof record.failureThreshold === "number"
            ? record.failureThreshold
            : DEFAULT_RESILIENCE.failureThreshold,
        failureWindowMs:
          typeof record.failureWindowMs === "number"
            ? record.failureWindowMs
            : DEFAULT_RESILIENCE.failureWindowMs,
        resetTimeoutMs:
          typeof record.resetTimeoutMs === "number"
            ? record.resetTimeoutMs
            : DEFAULT_RESILIENCE.resetTimeoutMs,
        halfOpenProbeLimit:
          typeof record.halfOpenProbeLimit === "number"
            ? record.halfOpenProbeLimit
            : DEFAULT_RESILIENCE.halfOpenProbeLimit,
      });
    }
  }
  return DEFAULT_RESILIENCE;
}

export function createCircuitBreaker(
  options: Partial<CircuitBreakerOptions> & {
    readonly failureThreshold?: number;
    readonly failureWindowMs?: number;
    readonly resetTimeoutMs?: number;
    readonly halfOpenProbeLimit?: number;
  } = {},
): CircuitBreaker {
  const failureThreshold =
    options.failureThreshold ?? DEFAULT_RESILIENCE.failureThreshold;
  const failureWindowMs =
    options.failureWindowMs ?? DEFAULT_RESILIENCE.failureWindowMs;
  const resetTimeoutMs =
    options.resetTimeoutMs ?? DEFAULT_RESILIENCE.resetTimeoutMs;
  const halfOpenProbeLimit =
    options.halfOpenProbeLimit ?? DEFAULT_RESILIENCE.halfOpenProbeLimit;
  const now = options.now ?? (() => Date.now());
  const scheduleTimeout =
    options.scheduleTimeout ??
    ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
  const cancelTimeout =
    options.cancelTimeout ??
    ((handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>));

  let state: CircuitState = "closed";
  let openedAt = 0;
  let failureTimes: number[] = [];
  let activeProbes = 0;
  let timerHandle: unknown;
  let timerScheduled = false;
  let disposed = false;

  function pruneFailures(): void {
    const cutoff = now() - failureWindowMs;
    failureTimes = failureTimes.filter((time) => time >= cutoff);
  }

  function cancelTimer(): void {
    if (timerScheduled) {
      cancelTimeout(timerHandle);
      timerScheduled = false;
    }
  }

  function scheduleReset(): void {
    if (timerScheduled || disposed) return;
    timerHandle = scheduleTimeout(() => {
      if (disposed) return;
      if (state === "open") {
        state = "half-open";
      }
      timerScheduled = false;
    }, resetTimeoutMs);
    if (
      timerHandle !== null &&
      typeof timerHandle === "object" &&
      "unref" in (timerHandle as object)
    ) {
      (timerHandle as { unref?: () => void }).unref?.();
    }
    timerScheduled = true;
  }

  function openCircuit(): void {
    state = "open";
    openedAt = now();
    activeProbes = 0;
    cancelTimer();
    scheduleReset();
  }

  function currentState(): CircuitState {
    if (disposed) return state;
    if (state === "open" && now() >= openedAt + resetTimeoutMs) {
      state = "half-open";
      cancelTimer();
    }
    return state;
  }

  return {
    get state(): CircuitState {
      return currentState();
    },
    isOpen(): boolean {
      return currentState() === "open";
    },
    hasProbeSlot(): boolean {
      const current = currentState();
      if (current === "closed") return true;
      if (current === "half-open") {
        return activeProbes < halfOpenProbeLimit;
      }
      return false;
    },
    canExecute(): boolean {
      const current = currentState();
      if (current === "closed") return true;
      if (current === "half-open" && activeProbes < halfOpenProbeLimit) {
        activeProbes += 1;
        return true;
      }
      return false;
    },
    recordSuccess(): void {
      const current = currentState();
      if (current === "half-open") {
        activeProbes = Math.max(0, activeProbes - 1);
        state = "closed";
        failureTimes = [];
        cancelTimer();
      }
    },
    recordFailure(): void {
      const current = currentState();
      if (current === "half-open") {
        activeProbes = Math.max(0, activeProbes - 1);
        openCircuit();
        return;
      }
      if (current === "closed") {
        pruneFailures();
        failureTimes.push(now());
        if (failureTimes.length >= failureThreshold) {
          openCircuit();
        }
      }
    },
    dispose(): void {
      disposed = true;
      cancelTimer();
    },
  };
}

export function createCircuitRegistry(
  config: unknown = DEFAULT_RESILIENCE,
  options: {
    readonly now?: () => number;
    readonly scheduleTimeout?: (
      callback: () => void,
      delayMs: number,
    ) => unknown;
    readonly cancelTimeout?: (handle: unknown) => void;
  } = {},
): CircuitRegistry {
  const normalized = normalizeConfig(config);
  const breakers = new Map<string, CircuitBreaker>();

  return {
    get(deploymentId: string): CircuitBreaker {
      let breaker = breakers.get(deploymentId);
      if (breaker === undefined) {
        const breakerOptions = {
          failureThreshold: normalized.failureThreshold,
          failureWindowMs: normalized.failureWindowMs,
          resetTimeoutMs: normalized.resetTimeoutMs,
          halfOpenProbeLimit: normalized.halfOpenProbeLimit,
          ...(options.now !== undefined ? { now: options.now } : {}),
          ...(options.scheduleTimeout !== undefined
            ? { scheduleTimeout: options.scheduleTimeout }
            : {}),
          ...(options.cancelTimeout !== undefined
            ? { cancelTimeout: options.cancelTimeout }
            : {}),
        };
        breaker = createCircuitBreaker(breakerOptions);
        breakers.set(deploymentId, breaker);
      }
      return breaker;
    },
    dispose(): void {
      for (const breaker of breakers.values()) {
        breaker.dispose();
      }
      breakers.clear();
    },
  };
}
