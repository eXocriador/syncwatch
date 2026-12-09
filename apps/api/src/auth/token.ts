import { sameSecret } from './crypto.js';
import type { Sessions } from './sessions.js';
import type { Store } from './store.js';

// The default sign-in: one admin who knows ADMIN_TOKEN. A right token opens the same server-side session the OIDC
// mode opens, as level owner. Wrong tries are limited per client address.

const SUBJECT = 'token:admin';
const WINDOW_MS = 60_000;
const MAX_WRONG = 5;

export function createTokenSignIn(o: { token: string; email: string; store: Store; sessions: Sessions; now: () => number }) {
  const wrong = new Map<string, { count: number; until: number }>();

  function limited(ip: string): boolean {
    const at = o.now();
    for (const [k, v] of wrong) if (v.until <= at) wrong.delete(k);
    return (wrong.get(ip)?.count ?? 0) >= MAX_WRONG;
  }

  function miss(ip: string) {
    const at = o.now();
    const entry = wrong.get(ip);
    if (entry && entry.until > at) entry.count += 1;
    else wrong.set(ip, { count: 1, until: at + WINDOW_MS });
  }

  async function adminUser(): Promise<string> {
    const known = await o.store.userBySub(SUBJECT);
    if (known) {
      await o.store.refreshUser(known, o.email, null);
      return known;
    }
    const created = (await o.store.create(SUBJECT, o.email, 'Admin')) ?? (await o.store.userBySub(SUBJECT));
    if (!created) throw new Error('token sign-in: ADMIN_EMAIL belongs to another user; set another address');
    return created;
  }

  /**
   * `limited` (429), `wrong` (401) or the session's Set-Cookie. `address` is the client as the server sees it
   * (TRUST_PROXY decides whether X-Forwarded-For counts).
   */
  async function signIn(headers: Headers, address: string | null, given: unknown): Promise<{ outcome: 'limited' } | { outcome: 'wrong' } | { outcome: 'ok'; cookie: string }> {
    const ip = address ?? 'unknown';
    if (limited(ip)) return { outcome: 'limited' };
    if (typeof given !== 'string' || given.length > 1024 || !sameSecret(given, o.token)) {
      miss(ip);
      return { outcome: 'wrong' };
    }
    wrong.delete(ip);
    const userId = await adminUser();
    return { outcome: 'ok', cookie: await o.sessions.open(headers, address, { userId, level: 'owner', refresh: () => null }) };
  }

  return { signIn };
}

export type TokenSignIn = ReturnType<typeof createTokenSignIn>;
