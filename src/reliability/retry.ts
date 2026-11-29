export function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

export interface RetryAttemptResult<T> {
  readonly value: T;
  readonly retriesUsed: number;
}

export async function withExponentialRetries<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    readonly maxRetries: number;
    readonly baseDelayMs?: number;
    readonly shouldRetry: (error: unknown) => boolean;
    readonly signal?: AbortSignal;
  },
): Promise<RetryAttemptResult<T>> {
  const baseDelayMs = options.baseDelayMs ?? 150;
  let attempt = 0;

  while (true) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error("Request aborted");
    }
    try {
      const value = await operation(attempt);
      return { value, retriesUsed: attempt };
    } catch (error) {
      if (attempt >= options.maxRetries || !options.shouldRetry(error)) {
        throw error;
      }
      const jitter = Math.floor(Math.random() * 50);
      const delay = baseDelayMs * 2 ** attempt + jitter;
      attempt += 1;
      await sleepWithAbort(delay, options.signal);
    }
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Request aborted"),
      );
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new Error("Request aborted"),
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
