/** A shared URL is an identifier, never a permission to fetch a remote address. */
export type IncomingShareItem = {
  shareType?: 'text' | 'url' | 'audio' | 'image' | 'video' | 'file';
  value?: string;
};
const TRACKING_KEYS = new Set(['fbclid', 'gclid', 'msclkid']);
export function normalizeSharedUrl(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) throw new Error('網址長度不正確');
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('無效的網址'); }
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error('僅支援不含帳密的 HTTP/HTTPS 網址');
  }
  if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) throw new Error('不可收藏 localhost 網址');
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || TRACKING_KEYS.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  return url.toString();
}
export function extractSharedWebUrls(items: readonly IncomingShareItem[]): string[] {
  const found = new Set<string>();
  for (const item of items) {
    if (item.shareType && item.shareType !== 'text' && item.shareType !== 'url') continue;
    for (const match of (item.value ?? '').matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      const candidate = match[0].replace(/[.,!?;:。，！？；：)\]}]+$/u, '');
      try { found.add(normalizeSharedUrl(candidate)); } catch { /* Ignore invalid links in mixed text. */ }
    }
  }
  return [...found];
}
