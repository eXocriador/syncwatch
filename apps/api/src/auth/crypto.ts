import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const random = (): string => randomBytes(32).toString('base64url');
export const sha256hex = (s: string): string => createHash('sha256').update(s).digest('hex');
export const pkceChallenge = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');
const derive = (secret: string, label: string): Buffer => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), label, 32));

export function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Constant time in the length of `expected` as well: both sides are hashed first. */
export function sameSecret(given: string, expected: string): boolean {
  return timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(expected).digest());
}

/** A same-origin path, or `/`. No scheme, no `//` or `/\` (protocol-relative), no control characters. */
export function safePath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  // Control characters and backslashes never reach a redirect: matching them is the point of the pattern.
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return '/';
  return value;
}

export interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  rd: string;
  errorRd: string;
  exp: number;
}

export function sealFlow(secret: string, flow: Flow): string {
  const body = Buffer.from(JSON.stringify(flow)).toString('base64url');
  const mac = createHmac('sha256', derive(secret, 'syncwatch-signin/flow')).update(body).digest('base64url');
  return `${body}.${mac}`;
}

/** The flow, or `null` when the MAC is wrong, the shape is off, or it has expired. */
export function openFlow(secret: string, value: string | null, nowMs: number): Flow | null {
  if (!value) return null;
  const [body, mac, extra] = value.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = createHmac('sha256', derive(secret, 'syncwatch-signin/flow')).update(body).digest('base64url');
  if (!sameString(mac, expected)) return null;
  try {
    const f = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    const fields = ['state', 'nonce', 'verifier', 'rd', 'errorRd'];
    if (fields.some((k) => typeof f[k] !== 'string') || typeof f.exp !== 'number' || f.exp <= nowMs) return null;
    return f as unknown as Flow;
  } catch {
    return null;
  }
}

/** AES-256-GCM, bound to the session id: a row's token cannot be moved onto another row. */
export function sealRefresh(secret: string, sessionId: string, token: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(secret, 'syncwatch-signin/refresh'), iv);
  cipher.setAAD(Buffer.from(sessionId));
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

export function openRefresh(secret: string, sessionId: string, sealed: Buffer): string | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', derive(secret, 'syncwatch-signin/refresh'), sealed.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(sessionId));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const pair of header.split(';')) {
    const eq = pair.indexOf('=');
    if (eq > 0 && pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim() || null;
  }
  return null;
}

export function cookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
