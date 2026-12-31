/** Returns canonical href for valid https:// URLs, undefined otherwise.
 *  In development, loopback http URLs are also accepted. */
export function sanitizeUrl(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return url.href;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (import.meta.env.DEV && url.protocol === 'http:' && loopback) return url.href;
    return undefined;
  } catch {
    return undefined;
  }
}
