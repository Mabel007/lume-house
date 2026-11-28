const key = 'lume-house-admin-return';
const origin = 'https://lume-house.invalid';
const SAFE_ADMIN_QUERY_KEYS = new Set(['status', 'query', 'q', 'page', 'sort', 'direction', 'tab', 'view', 'from', 'to', 'fulfilment', 'payment', 'category', 'publication', 'policy', 'attention', 'order']);

function decodePathname(pathname: string): string | null {
  try {
    const decoded = decodeURI(pathname);
    if (/[\u0000-\u001f\u007f\\]/.test(decoded)) return null; // eslint-disable-line no-control-regex
    return decoded;
  } catch { return null; }
}

export function adminReturnPath(value: string | null | undefined): string | null {
  if (!value?.startsWith('/') || value.startsWith('//')) return null;
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return null; // eslint-disable-line no-control-regex
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    if (/%2f|%5c/i.test(url.pathname)) return null;
    const pathname = decodePathname(url.pathname);
    if (!pathname || !/^\/admin(?:\/|$)/i.test(pathname)) return null;
    const normalizedPath = pathname.replace(/^\/admin/i, '/admin');
    const params = new URLSearchParams();
    for (const [name, paramValue] of url.searchParams.entries()) {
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
