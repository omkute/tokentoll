export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options?.body ? { "content-type": "application/json" } : {}),
    ...(options?.headers as Record<string, string> | undefined),
  };

  const response = await fetch(path, {
    ...options,
    credentials: "include",
    headers,
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const data = (await response.json()) as {
        error?: string | { message?: string };
      };
      if (typeof data.error === "string") {
        message = data.error;
      } else if (data.error?.message) {
        message = data.error.message;
      }
    } catch {
      // ignore non-json errors
    }
    throw new ApiError(response.status, message);
  }

  return (await response.json()) as T;
}

export function getLogsWebSocketUrl(): string {
  if (typeof window === "undefined") {
    return "ws://127.0.0.1:3000/api/ws/logs";
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const host = window.location.hostname;
  const apiPort = process.env.NEXT_PUBLIC_API_PORT || "3000";
  return `${proto}//${host}:${apiPort}/api/ws/logs`;
}

export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined) {
    return "Unlimited";
  }
  return new Intl.NumberFormat("en-US").format(n);
}
