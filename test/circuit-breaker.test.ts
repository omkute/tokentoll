import { expect, test } from "bun:test";

import { createCircuitBreaker } from "../src/domain/circuit-registry.js";

test("circuit starts closed", () => {
  const breaker = createCircuitBreaker({
    failureThreshold: 2,
    failureWindowMs: 1000,
    resetTimeoutMs: 10,
    halfOpenProbeLimit: 1,
  });
  expect(breaker.state).toBe("closed");
  expect(breaker.isOpen()).toBe(false);
});

test("circuit opens after threshold failures", () => {
  const breaker = createCircuitBreaker({
    failureThreshold: 2,
    failureWindowMs: 1000,
    resetTimeoutMs: 1000,
    halfOpenProbeLimit: 1,
  });
  breaker.recordFailure();
  expect(breaker.state).toBe("closed");
  breaker.recordFailure();
  expect(breaker.state).toBe("open");
});

test("open circuit becomes half-open after reset timeout", async () => {
  const breaker = createCircuitBreaker({
    failureThreshold: 1,
    failureWindowMs: 1000,
    resetTimeoutMs: 10,
    halfOpenProbeLimit: 1,
  });
  breaker.recordFailure();
  expect(breaker.state).toBe("open");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(breaker.state).toBe("half-open");
});

test("half-open closes on success", async () => {
  const breaker = createCircuitBreaker({
    failureThreshold: 1,
    failureWindowMs: 1000,
    resetTimeoutMs: 10,
    halfOpenProbeLimit: 1,
  });
  breaker.recordFailure();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(breaker.state).toBe("half-open");
  expect(breaker.canExecute()).toBe(true);
  breaker.recordSuccess();
  expect(breaker.state).toBe("closed");
});

test("half-open reopens on failure", async () => {
  const breaker = createCircuitBreaker({
    failureThreshold: 1,
    failureWindowMs: 1000,
    resetTimeoutMs: 10,
    halfOpenProbeLimit: 1,
  });
  breaker.recordFailure();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(breaker.state).toBe("half-open");
  breaker.canExecute();
  breaker.recordFailure();
  expect(breaker.state).toBe("open");
});

test("failures outside window do not open", () => {
  const now = { value: 0 };
  const breaker = createCircuitBreaker({
    failureThreshold: 2,
    failureWindowMs: 10,
    resetTimeoutMs: 1000,
    halfOpenProbeLimit: 1,
    now: () => now.value,
  });
  breaker.recordFailure();
  now.value = 100;
  breaker.recordFailure();
  expect(breaker.state).toBe("closed");
});

test("half-open probe limit bounds probes", async () => {
  const breaker = createCircuitBreaker({
    failureThreshold: 1,
    failureWindowMs: 1000,
    resetTimeoutMs: 1,
    halfOpenProbeLimit: 1,
  });
  breaker.recordFailure();
  const resetPromise = new Promise((resolve) => setTimeout(resolve, 5));
  await resetPromise;
  expect(breaker.state).toBe("half-open");
  expect(breaker.canExecute()).toBe(true);
  expect(breaker.canExecute()).toBe(false);
});
