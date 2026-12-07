/** Thin fetch wrapper for /api/v1. Cookie session, CSRF client header, If-Match versions, problem+json errors. */
export class ApiError extends Error {
  status: number;
  code: string;
  body: any;
  constructor(status: number, code: string, detail: string, body: any) {
    super(detail);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

const BASE = '/api/v1';

type Opts = { method?: string; body?: unknown; version?: number | null; idempotencyKey?: string; form?: FormData };

let onUnauthenticated: (() => void) | null = null;
export function setUnauthenticatedHandler(fn: () => void) { onUnauthenticated = fn; }

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const method = opts.method || (opts.body !== undefined || opts.form ? 'POST' : 'GET');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') headers['x-pulse-client'] = 'web';
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.version != null) headers['If-Match'] = `"${opts.version}"`;
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  const res = await fetch(BASE + path, {
    method, headers, credentials: 'same-origin',
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) {
    const code = (data && data.code) || 'HTTP_' + res.status;
    if (res.status === 401 && !path.startsWith('/auth/login') && onUnauthenticated) onUnauthenticated();
    throw new ApiError(res.status, code, (data && data.detail) || res.statusText || 'Something went wrong.', data);
  }
  return data as T;
}

export const get = <T = any>(path: string) => api<T>(path);
export const post = <T = any>(path: string, body?: unknown, version?: number | null, idempotencyKey?: string) =>
  api<T>(path, { method: 'POST', body: body ?? {}, version, idempotencyKey });
export const patch = <T = any>(path: string, body: unknown, version?: number | null) =>
  api<T>(path, { method: 'PATCH', body, version });
export const put = <T = any>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body });
export const del = <T = any>(path: string, version?: number | null) => api<T>(path, { method: 'DELETE', version });

/** Follows {items, nextCursor} pages until exhausted. */
export async function getAll<T = any>(path: string): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  const sep = path.includes('?') ? '&' : '?';
  do {
    const page: { items: T[]; nextCursor: string | null } = await get(path + sep + 'limit=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    out.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  return p.length ? '?' + p.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&') : '';
}

export async function download(path: string, filename: string) {
  const res = await fetch(BASE + path, { credentials: 'same-origin' });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, (data && data.code) || 'DOWNLOAD', (data && data.detail) || 'Download failed.', data);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function newKey() {
  return (crypto as any).randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
}
