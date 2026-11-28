/** Pure HTTP transport: kept separate from Expo SQLite for unit tests. */
export function validateApiBaseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('API URL 不正確'); }
  if (url.username || url.password || url.search || url.hash) throw new Error('API URL 不得包含帳密或查詢參數');
  if (url.protocol !== 'https:') {
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '10.0.2.2', '[::1]'].includes(url.hostname);
    if (!local) throw new Error('遠端 API 必須使用 HTTPS，以避免 Demo Token 明文傳輸');
  }
  return url.toString().replace(/\/$/, '');
}
export async function sendBookmark(
  baseUrl: string, token: string, originalUrl: string, clientRequestId: string,
  http: typeof fetch = fetch,
  timeoutMs = 15000,
): Promise<string> {
  const safeUrl = validateApiBaseUrl(baseUrl);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs 必須為正數');
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await http(safeUrl + '/api/v1/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ url: originalUrl, clientRequestId }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const body: unknown = await response.json();
    const id = (body as {data?: {id?: unknown}})?.data?.id;
    if (typeof id !== 'string' || !id) throw new Error('API 回應缺少有效 id');
    return id;
  } catch (error) {
    if (timedOut) throw new Error('同步逾時，收藏已保留在本機，可稍後重試');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}


/**
 * Coalesce concurrent attempts (foreground auto-retry + the manual button).
 * Once a request succeeds or fails, the next attempt may run again.
 * This is an in-process safeguard; backend URL deduplication remains necessary.
 */
export function createSingleFlight<A extends unknown[], R>(
  operation: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  let inFlight: Promise<R> | null = null;
  return (...args: A) => {
    if (inFlight) return inFlight;
    const next = Promise.resolve().then(() => operation(...args));
    inFlight = next;
    void next.then(
      () => { if (inFlight === next) inFlight = null; },
      () => { if (inFlight === next) inFlight = null; },
    );
    return next;
  };
}
