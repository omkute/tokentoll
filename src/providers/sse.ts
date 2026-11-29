/**
 * Streams `data:` payload strings from an SSE ReadableStream until `[DONE]`.
 */
export async function* iterateSseDataPayloads(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const abortListener = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", abortListener, { once: true });

  try {
    while (true) {
      if (signal?.aborted) {
        break;
      }
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith("data:")) {
          continue;
        }
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") {
          return;
        }
        if (payload.length > 0) {
          yield payload;
        }
      }
    }
    if (buffer.trim().startsWith("data:")) {
      const payload = buffer.trim().slice(5).trim();
      if (payload && payload !== "[DONE]") {
        yield payload;
      }
    }
  } finally {
    signal?.removeEventListener("abort", abortListener);
    reader.releaseLock();
  }
}
