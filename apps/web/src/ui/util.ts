import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Small client helpers: class names, JSON requests and their refusals.

// The shadow scale of styles.css, so `shadow-float` is read as a shadow size, not a colour.
const merge = extendTailwindMerge({ extend: { theme: { shadow: ['float'] } } });

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}

/** A refused request: `status` 0 means the network failed; `code` is the server's code or `no-session` / `http-error`. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'RequestError';
  }
}

/** `{ detail: { code } }` or `{ code }`; `UNAUTHORIZED` and a codeless 401 are `no-session`. */
export function refusalCode(body: string, status: number): string {
  const fallback = status === 401 ? 'no-session' : 'http-error';
  try {
    const parsed = JSON.parse(body) as { detail?: { code?: unknown }; code?: unknown } | null;
    const code = parsed?.detail?.code ?? parsed?.code;
    if (typeof code !== 'string' || code === '') return fallback;
    return code === 'UNAUTHORIZED' ? 'no-session' : code;
  } catch {
    return fallback;
  }
}

export const errorCode = (error: unknown): string => (error instanceof RequestError ? error.code : 'network');

export async function fetchJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    // `globalThis.fetch` at call time, so a test stub installed after import takes effect.
    response = await globalThis.fetch(url, { credentials: 'same-origin', ...init });
  } catch {
    throw new RequestError(0, 'network');
  }
  const text = await response.text();
  if (!response.ok) throw new RequestError(response.status, refusalCode(text, response.status));
  return (text === '' ? null : JSON.parse(text)) as T;
}

export function jsonBody(body: unknown, method = 'POST'): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

/** "1 member", "2 members": English plural forms. */
export const plural = (n: number, forms: { one: string; other: string }): string =>
  new Intl.PluralRules('en').select(n) === 'one' ? forms.one : forms.other;
