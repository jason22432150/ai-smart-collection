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
): Promise<string> {
  const safeUrl = validateApiBaseUrl(baseUrl);
  const response = await http(safeUrl + '/api/v1/bookmarks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ url: originalUrl, clientRequestId }),
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const body: unknown = await response.json();
  const id = (body as {data?: {id?: unknown}})?.data?.id;
  if (typeof id !== 'string' || !id) throw new Error('API 回應缺少有效 id');
  return id;
}
