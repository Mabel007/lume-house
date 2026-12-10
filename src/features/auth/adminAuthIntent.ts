const key = 'lume-house-admin-return';
const origin = 'https://lume-house.invalid';
const SAFE_ADMIN_QUERY_KEYS = new Set(['status', 'query', 'q', 'page', 'sort', 'direction', 'tab', 'view', 'from', 'to', 'fulfilment', 'payment', 'category', 'publication', 'policy', 'attention', 'order']);
const SENSITIVE_PARAMS = new Set(['access_token', 'refresh_token', 'token', 'code', 'id_token', 'provider_token', 'error', 'error_code', 'error_description']);

function hasControlOrBackslash(value: string): boolean {
  return /[\u0000-\u001f\u007f\\]/.test(value); // eslint-disable-line no-control-regex
}

function decodePathnameCanonical(rawPathname: string): string | null {
  if (/%2f|%5c|%00/i.test(rawPathname)) return null;
  let decoded = rawPathname;
  for (let i = 0; i < 2; i += 1) {
    let next: string;
    try { next = decodeURI(decoded); } catch { return null; }
    if (next === decoded) break;
    if (i === 1) return null; // ambiguous nested encoding
    decoded = next;
  }
  if (hasControlOrBackslash(decoded)) return null;
  if (/%(?:2f|5c|00)/i.test(decoded)) return null;
  return decoded;
}

function canonicalAdminPathname(pathname: string): string | null {
  const segments = pathname.split('/');
  const normalized: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return null;
    normalized.push(segment);
  }
  const canonical = `/${normalized.join('/')}`;
  if (!/^\/admin(?:\/|$)/i.test(canonical)) return null;
  return canonical.replace(/^\/admin/i, '/admin');
}

export function adminReturnPath(value: string | null | undefined): string | null {
  if (!value?.startsWith('/') || value.startsWith('//')) return null;
  if (hasControlOrBackslash(value)) return null;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    if (url.protocol !== 'https:') return null;
    const decodedPathname = decodePathnameCanonical(url.pathname);
    if (!decodedPathname) return null;
    const normalizedPath = canonicalAdminPathname(decodedPathname);
    if (!normalizedPath) return null;
    const params = new URLSearchParams();
    for (const [name, paramValue] of url.searchParams.entries()) {
      if (SENSITIVE_PARAMS.has(name.toLowerCase())) continue;
      if (SAFE_ADMIN_QUERY_KEYS.has(name)) params.append(name, paramValue);
    }
    const search = params.size ? `?${params.toString()}` : '';
    const canonical = normalizedPath + search;
    const revalidated = adminReturnPathIdempotentCheck(canonical);
    return revalidated === canonical ? canonical : null;
  } catch { return null; }
}

function adminReturnPathIdempotentCheck(value: string): string | null {
  if (!value?.startsWith('/') || value.startsWith('//')) return null;
  if (hasControlOrBackslash(value)) return null;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.username || url.password || url.protocol !== 'https:') return null;
    const decodedPathname = decodePathnameCanonical(url.pathname);
    if (!decodedPathname) return null;
    const normalizedPath = canonicalAdminPathname(decodedPathname);
    if (!normalizedPath) return null;
    const params = new URLSearchParams();
    for (const [name, paramValue] of url.searchParams.entries()) {
      if (SENSITIVE_PARAMS.has(name.toLowerCase())) continue;
      if (SAFE_ADMIN_QUERY_KEYS.has(name)) params.append(name, paramValue);
    }
    const search = params.size ? `?${params.toString()}` : '';
    return normalizedPath + search;
  } catch { return null; }
}
export function setAdminAuthIntent(storage: Pick<Storage, 'setItem' | 'removeItem'>, value?: string) {
  storage.removeItem(key);
  if (value !== undefined) {
    const path = adminReturnPath(value);
    if (!path) throw new Error('Invalid administration return path.');
    storage.setItem(key, path);
  }
}
export function consumeAdminAuthIntent(storage: Pick<Storage, 'getItem' | 'removeItem'>): string | null {
  const value = storage.getItem(key);
  storage.removeItem(key);
  return adminReturnPath(value);
}
