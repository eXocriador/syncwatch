import { verifiedPayload, type KeyFor } from './jwt.js';

// Provider-initiated erase and export of a person's data: the provider POSTs a short-lived token signed with its
// ID-token keys (`typ: account+jwt`, one event `<prefix>erase` or `<prefix>export`, a `jti` used once). Optional:
// on only when the event prefix is configured.

export interface AccountData {
  /** Idempotent. `userId` is null when the subject never signed in here. */
  erase(sub: string, ctx: { userId: string | null }): Promise<void>;
  export(sub: string, ctx: { userId: string | null }): Promise<unknown>;
}

export const ACCOUNT_TYP = 'account+jwt';
const EXPORT_MAX_CHARS = 20 * 1024 * 1024;
const SKEW_S = 30;
/** Tokens live 5 minutes; a longer-lived one is refused. */
const MAX_LIFE_S = 300 + SKEW_S;

export function accountClaims(
  p: Record<string, unknown>,
  o: { issuer: string; clientId: string; event: string; nowS: number },
): { sub: string; jti: string; exp: number } | null {
  if (p.iss !== o.issuer) return null;
  const audience = Array.isArray(p.aud) ? p.aud : [p.aud];
  if (!audience.includes(o.clientId)) return null;
  if (typeof p.exp !== 'number' || p.exp <= o.nowS || p.exp > o.nowS + MAX_LIFE_S) return null;
  if (p.iat !== undefined && (typeof p.iat !== 'number' || p.iat > o.nowS + SKEW_S)) return null;
  const events = p.events;
  if (!events || typeof events !== 'object' || Array.isArray(events)) return null;
  const names = Object.keys(events);
  if (names.length !== 1 || names[0] !== o.event) return null;
  if (typeof p.jti !== 'string' || !p.jti || p.jti.length > 128) return null;
  if (typeof p.sub !== 'string' || !p.sub || p.sub.length > 255) return null;
  return { sub: p.sub, jti: p.jti, exp: p.exp };
}

/** `jti`s seen, kept until their `exp`, in memory: a restart reopens at most a 5-minute window, and erase is idempotent. */
function createJtiCache(now: () => number) {
  const seen = new Map<string, number>();
  return {
    take(jti: string, expS: number): boolean {
      const nowS = now() / 1000;
      for (const [k, exp] of seen) if (exp <= nowS) seen.delete(k);
      if (seen.has(jti)) return false;
      seen.set(jti, expS);
      return true;
    },
    release(jti: string) {
      seen.delete(jti);
    },
  };
}

export interface AccountAnswer {
  status: number;
  text: string;
}

const answer = (status: number, body: unknown): AccountAnswer => ({ status, text: JSON.stringify(body) });

export function createAccountRoute(o: {
  /** The provider's issuer as it writes it (from discovery). */
  issuer: () => Promise<string>;
  clientId: string;
  eventPrefix: string;
  data: AccountData;
  keyFor: KeyFor;
  now: () => number;
  warn: (message: string) => void;
  userBySub: (sub: string) => Promise<string | null>;
  endSessions: (sub: string) => Promise<void>;
}) {
  const jtis = createJtiCache(o.now);
  const refused = answer(400, { error: 'invalid_request' });
  return async function account(kind: 'erase' | 'export', token: string | null): Promise<AccountAnswer> {
    if (!token || token.length > 8192) return refused;
    let payload: Record<string, unknown> | null;
    try {
      payload = await verifiedPayload(token, o.keyFor, ACCOUNT_TYP);
    } catch {
      return answer(503, { error: 'unavailable' });
    }
    let issuer: string;
    try {
      issuer = await o.issuer();
    } catch {
      return answer(503, { error: 'unavailable' });
    }
    const claims =
      payload && accountClaims(payload, { issuer, clientId: o.clientId, event: `${o.eventPrefix}${kind}`, nowS: Math.floor(o.now() / 1000) });
    if (!claims || !jtis.take(claims.jti, claims.exp)) return refused;
    try {
      const userId = await o.userBySub(claims.sub);
      if (kind === 'erase') {
        await o.endSessions(claims.sub);
        await o.data.erase(claims.sub, { userId });
        return answer(200, { erased: true });
      }
      // Serialised here, so a value JSON cannot carry is a failure, not a half-written answer.
      const text = JSON.stringify((await o.data.export(claims.sub, { userId })) ?? null);
      if (text.length > EXPORT_MAX_CHARS) throw new RangeError('export over 20 MB');
      return { status: 200, text };
    } catch (error) {
      // A failed call may come again with the same token inside its 5 minutes: let it.
      jtis.release(claims.jti);
      o.warn(`account ${kind} failed (${error instanceof Error ? error.name : 'error'})`);
      return answer(500, { error: 'failed' });
    }
  };
}
