const RETRY_STATUS = new Set([429, 500, 502, 503]);
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

export async function postJsonWithRetry(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
  options?: { timeoutMs?: number; maxAttempts?: number },
): Promise<unknown> {
  const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxAttempts = options?.maxAttempts ?? MAX_ATTEMPTS;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (signal?.aborted) {
      throw new Error("aborted");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const linked = () => controller.abort();
    signal?.addEventListener("abort", linked, { once: true });
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        if (RETRY_STATUS.has(response.status) && attempt < maxAttempts - 1) {
          await sleep(250 * (attempt + 1));
          continue;
        }
        throw new Error(`Provider HTTP ${response.status}`);
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (signal?.aborted) {
        throw error;
      }
      if (attempt < maxAttempts - 1) {
        await sleep(250 * (attempt + 1));
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", linked);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Provider request failed");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}