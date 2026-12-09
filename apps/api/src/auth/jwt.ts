import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';

// Talking to the identity provider: bounded fetches, its signing keys, and ID / logout token checks.

/** The provider could not be reached or answered garbage: retried, never a verdict about the person. */
export class Unreachable extends Error {}

const MAX_BODY = 64 * 1024;

export interface IssuerAnswer {
  status: number;
  location: string | null;
  body: Record<string, unknown> | null;
}

export type Fetch = typeof fetch;

/** A fetch to the provider: timeout, no redirects, body capped at 64 KiB. Throws `Unreachable`. */
export async function callIssuer(fetcher: Fetch, url: string, init: RequestInit, timeoutMs: number): Promise<IssuerAnswer> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new Unreachable(url);
  }
  if (response.status >= 500) throw new Unreachable(`${url}: ${response.status}`);
  const location = response.headers.get('location');
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      if (!reader) break;
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw new Unreachable(`${url}: body over 64 KiB`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof Unreachable) throw error;
    throw new Unreachable(url);
  }
  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    body = null;
  }
  return { status: response.status, location, body };
}

/** The algorithms accepted, and the key type each needs. `none` and HMAC never are. */
const ALGS: Record<string, { kty: string; hash: string | null; p1363: boolean }> = {
  EdDSA: { kty: 'OKP', hash: null, p1363: false },
  RS256: { kty: 'RSA', hash: 'sha256', p1363: false },
  ES256: { kty: 'EC', hash: 'sha256', p1363: true },
};

export interface Key {
  key: KeyObject;
  kty: string;
}

export type KeyFor = (kid: string) => Promise<Key | null>;

const KEYS_MS = 10 * 60_000;
const REREAD_MS = 30_000;

/**
 * The provider's signing keys, cached 10 min; an unknown `kid` re-reads at most once per 30 s. Nothing is read at
 * construction. After a failed read a `kid` the last good read knew still verifies; any other throws `Unreachable`
 * until a read succeeds: no keys means "the provider is away", never "this token is forged" — a forged-token
 * verdict on a re-check would end the person's sessions.
 */
export function createKeySet(jwksUri: () => Promise<string>, fetcher: Fetch, now: () => number, onContact: (ok: boolean) => void): KeyFor {
  let keys = new Map<string, Key>();
  let readAt = -Infinity;
  let failed = false;

  async function read() {
    readAt = now();
    failed = true;
    try {
      const { status, body } = await callIssuer(fetcher, await jwksUri(), {}, 3000);
      if (status !== 200 || !Array.isArray(body?.keys)) throw new Unreachable('jwks');
      const next = new Map<string, Key>();
      for (const jwk of body.keys as Record<string, unknown>[]) {
        if (typeof jwk.kid !== 'string' || typeof jwk.kty !== 'string') continue;
        if (jwk.use !== undefined && jwk.use !== 'sig') continue;
        try {
          next.set(jwk.kid, { key: createPublicKey({ key: jwk as never, format: 'jwk' }), kty: jwk.kty });
        } catch {
          // one malformed key does not hide the others
        }
      }
      keys = next;
      failed = false;
      onContact(true);
    } catch (error) {
      onContact(false);
      throw error instanceof Unreachable ? error : new Unreachable('jwks');
    }
  }

  return async function keyFor(kid) {
    if (failed) {
      const kept = keys.get(kid);
      if (kept) return kept;
      if (now() - readAt < REREAD_MS) throw new Unreachable('jwks: last read failed');
      await read();
    }
    if (now() - readAt > KEYS_MS) await read();
    const known = keys.get(kid);
    if (known || now() - readAt < REREAD_MS) return known ?? null;
    await read();
    return keys.get(kid) ?? null;
  };
}

const part = (s: string): unknown => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

/**
 * A compact JWS signed by one of `keyFor`'s keys with an accepted algorithm that matches the key's type, or `null`.
 * `typ` must equal the given one when passed. `jku`, `x5u` and `jwk` in the header are never followed. Throws
 * `Unreachable` only.
 */
export async function verifiedPayload(token: string, keyFor: KeyFor, typ?: string): Promise<Record<string, unknown> | null> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) return null;
  const [head, body, signature] = parts as [string, string, string];
  let header: Record<string, unknown>;
  try {
    header = part(head) as Record<string, unknown>;
  } catch {
    return null;
  }
  const alg = typeof header.alg === 'string' ? ALGS[header.alg] : undefined;
  if (!alg || !Object.hasOwn(ALGS, header.alg as string) || typeof header.kid !== 'string') return null;
  if (typ !== undefined && header.typ !== typ) return null;
  const found = await keyFor(header.kid);
  if (!found || found.kty !== alg.kty) return null;
  const data = Buffer.from(`${head}.${body}`);
  const sig = Buffer.from(signature, 'base64url');
  let ok = false;
  try {
    ok = verifySignature(alg.hash, data, alg.p1363 ? { key: found.key, dsaEncoding: 'ieee-p1363' } : found.key, sig);
  } catch {
    ok = false;
  }
  if (!ok) return null;
  try {
    const payload = part(body);
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const SKEW_S = 30;

export interface IdClaims {
  sub: string;
  email: string;
  name: string | null;
  raw: Record<string, unknown>;
}

/** The ID token's claims after the signature. `nonce: null` (refresh) accepts an absent or any nonce. */
export function checkIdClaims(p: Record<string, unknown>, o: { issuer: string; clientId: string; nonce: string | null; nowS: number }): IdClaims | string {
  if (p.iss !== o.issuer) return 'iss';
  if (Array.isArray(p.aud)) {
    if (!p.aud.includes(o.clientId)) return 'aud';
    if (p.aud.length > 1 && p.azp !== o.clientId) return 'azp';
  } else if (p.aud !== o.clientId) return 'aud';
  if (p.azp !== undefined && p.azp !== o.clientId) return 'azp';
  if (typeof p.exp !== 'number' || p.exp <= o.nowS - SKEW_S) return 'exp';
  if (typeof p.iat !== 'number' || p.iat > o.nowS + SKEW_S) return 'iat';
  if (o.nonce !== null && (typeof p.nonce !== 'string' || p.nonce !== o.nonce)) return 'nonce';
  if (typeof p.sub !== 'string' || !p.sub || p.sub.length > 255) return 'sub';
  if (p.email_verified !== true) return 'email_verified';
  if (typeof p.email !== 'string' || !p.email || p.email.length > 320) return 'email';
  const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 200) : null;
  return { sub: p.sub, email: p.email.trim().toLowerCase(), name, raw: p };
}

const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const LOGOUT_MAX_AGE_S = 120;

/** A back-channel logout token's `sub`, or `null` (OpenID Connect Back-Channel Logout 1.0, §2.6). */
export function logoutSubject(p: Record<string, unknown>, o: { issuer: string; clientId: string; nowS: number }): string | null {
  const audience = Array.isArray(p.aud) ? p.aud : [p.aud];
  if (p.iss !== o.issuer || !audience.includes(o.clientId)) return null;
  if (typeof p.iat !== 'number' || p.iat > o.nowS + SKEW_S || o.nowS - p.iat > LOGOUT_MAX_AGE_S) return null;
  const events = p.events;
  if (!events || typeof events !== 'object' || !(BACKCHANNEL_EVENT in events) || 'nonce' in p) return null;
  return typeof p.sub === 'string' && p.sub && p.sub.length <= 255 ? p.sub : null;
}
