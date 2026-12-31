/**
 * Fetch-safety checks for PIP-01 schema URLs and escrow-http base URLs.
 *
 * Spec: PIP-01 Schema Fetch Safety; escrow-http-v1 Descriptor Advertisement.
 */

const MAX_FETCH_BYTES = 1_048_576;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
]);

function isDevRuntime(): boolean {
  return import.meta.env.DEV === true;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function ipv4Octets(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return octets;
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (BLOCKED_HOSTS.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }

  const v4 = ipv4Octets(host);
  if (v4) {
    const [a, b] = v4;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (host === '::1' || host === '::') return true;
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
  if (host.startsWith('ff')) return true;
  return false;
}

/**
 * Validate a service URL.
 * Production requires https and a public destination.
 * Development also accepts http://localhost and other loopback hosts.
 */
export function assertSafeServiceUrl(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not include credentials`);
  }

  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol === 'http:' && isDevRuntime() && loopback) {
    return url;
  }
  if (url.protocol !== 'https:') {
    throw new Error(`${label} must use https://`);
  }
  if (isPrivateOrLocalHost(url.hostname)) {
    throw new Error(`${label} must not resolve to a private, loopback, or local destination`);
  }
  return url;
}

/** @deprecated Use assertSafeServiceUrl. Kept for existing call sites. */
export function assertSafeHttpsUrl(value: string, label: string): URL {
  return assertSafeServiceUrl(value, label);
}

/** Descriptor base_url: no trailing slash, safe destination. */
export function assertSafeBaseUrl(value: string): string {
  if (value.endsWith('/')) {
    throw new Error('service.base_url must not include a trailing slash');
  }
  assertSafeServiceUrl(value, 'service.base_url');
  return value;
}

export interface SafeFetchResult {
  url: string;
  contentType: string;
  text: string;
  json: unknown;
}

/** Bounded HTTPS JSON fetch with redirect, size, and content-type checks. */
export async function safeFetchJson(
  url: string,
  label: string,
  init?: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<SafeFetchResult> {
  let current = assertSafeServiceUrl(url, label).href;
  let redirects = 0;

  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchImpl(current, {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...(init?.headers ?? {}),
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) throw new Error(`${label} redirect missing Location`);
        redirects += 1;
        if (redirects > MAX_REDIRECTS) throw new Error(`${label} exceeded redirect limit`);
        current = assertSafeServiceUrl(new URL(location, current).href, label).href;
        continue;
      }

      if (!res.ok) throw new Error(`${label} fetch failed: HTTP ${res.status}`);

      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('json')) {
        throw new Error(`${label} must be JSON, got ${contentType || 'unknown content-type'}`);
      }

      const text = await res.text();
      if (text.length > MAX_FETCH_BYTES) {
        throw new Error(`${label} exceeds ${MAX_FETCH_BYTES} byte limit`);
      }

      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`${label} is not valid JSON`);
      }

      return { url: current, contentType, text, json };
    } finally {
      clearTimeout(timer);
    }
  }
}
