import { randomUUID } from 'node:crypto';
import { cookie, openRefresh, random, readCookie, sealRefresh, sha256hex } from './crypto.js';
import type { SessionRow, Store } from './store.js';
import type { Level, Principal, SignInState } from './types.js';

// The service's own session, whatever signed the person in: an opaque cookie whose hash finds an
// `account_sessions` row. The only place that issues a session cookie.

const SUSPEND_MS = 12 * 3600_000;
/** The loser of a due check outwaits the winner's token call and key fetch (3 s each): 70 × 100 ms. */
const WINNER_POLLS = 70;
const WINNER_POLL_MS = 100;

export interface SessionOptions {
  store: Store;
  cookieName: string;
  secureCookie: boolean;
  sessionDays: number;
  now: () => number;
  secret: string;
  /**
   * What a session that is never re-checked carries, sealed with `secret`: the mode, and in token mode a hash of
   * ADMIN_TOKEN. A new SESSION_SECRET, a new ADMIN_TOKEN or another AUTH_MODE makes it unreadable or different, and
   * the session ends.
   */
  marker: string;
  /** A re-check of a due session against the provider; returns the row to use, or `null` to end it. */
  recheck?: (row: SessionRow, sealed: Buffer, at: Date) => Promise<SessionRow | null>;
}

export function createSessions(o: SessionOptions) {
  const { store, now } = o;
  const secure = o.secureCookie;
  const sessionCookie = secure ? `__Host-${o.cookieName}` : `${o.cookieName}_sid`;
  const sessionMs = o.sessionDays * 86400_000;

  /**
   * Another request holds the due check. Its row is still good under 12 h; past that it would suspend the session,
   * so the loser re-reads until the winner's verdict lands: a newer check, or the row gone.
   */
  async function awaitWinner(row: SessionRow, hash: string, at: Date): Promise<SessionRow | null> {
    if (at.getTime() - row.checkedAt.getTime() <= SUSPEND_MS) return row;
    for (let i = 0; i < WINNER_POLLS; i++) {
      await new Promise((done) => setTimeout(done, WINNER_POLL_MS));
      const fresh = await store.find(hash);
      if (!fresh || fresh.id !== row.id) return null;
      if (fresh.checkedAt > row.checkedAt) return fresh;
    }
    return row;
  }

  async function session(headers: Headers): Promise<{ row: SessionRow | null; signIn: SignInState }> {
    const token = readCookie(headers.get('cookie'), sessionCookie);
    if (!token) return { row: null, signIn: 'ok' };
    const hash = sha256hex(token);
    let row = await store.find(hash);
    if (!row) return { row: null, signIn: 'ok' };
    const at = new Date(now());
    if (row.expiresAt <= at || !row.sub) {
      await store.deleteByHash(hash);
      return { row: null, signIn: 'ok' };
    }
    const never = row.nextCheckAt.getUTCFullYear() >= 9999;
    if (never && openRefresh(o.secret, row.id, row.sealed) !== o.marker) {
      await store.deleteSession(row.id);
      return { row: null, signIn: 'ok' };
    }
    if (!never && !o.recheck) {
      await store.deleteSession(row.id);
      return { row: null, signIn: 'ok' };
    }
    if (row.nextCheckAt <= at && o.recheck) {
      const sealed = await store.claim(row.id, at);
      row = sealed ? await o.recheck(row, sealed, at) : await awaitWinner(row, hash, at);
    }
    if (!row) return { row: null, signIn: 'ok' };
    // A session that is re-checked and has not been confirmed for 12 h is suspended, not ended.
    if (!never && at.getTime() - row.checkedAt.getTime() > SUSPEND_MS) return { row: null, signIn: 'unavailable' };
    return { row, signIn: 'ok' };
  }

  async function resolve(headers: Headers): Promise<{ principal: Principal | null; signIn: SignInState }> {
    const { row, signIn } = await session(headers);
    if (!row) return { principal: null, signIn };
    return { principal: { sessionId: row.id, userId: row.userId, sub: row.sub, email: row.email, name: row.name, level: row.level }, signIn };
  }

  /**
   * A new session for `userId`; replaces the one the request carried and returns its Set-Cookie. `ip` is the client
   * address as the server sees it (TRUST_PROXY); `refresh` seals the provider's refresh token, or gives `null`.
   */
  async function open(headers: Headers, ip: string | null, s: { userId: string; level: Level; refresh: (sessionId: string) => Buffer | null }): Promise<string> {
    const old = readCookie(headers.get('cookie'), sessionCookie);
    if (old) await store.deleteByHash(sha256hex(old));
    const id = randomUUID();
    const token = random();
    const at = new Date(now());
    await store.insert(
      {
        id,
        tokenHash: sha256hex(token),
        userId: s.userId,
        level: s.level,
        ...(() => {
          const sealed = s.refresh(id);
          return sealed ? { refresh: sealed, recheck: true } : { refresh: sealRefresh(o.secret, id, o.marker), recheck: false };
        })(),
        expiresAt: new Date(at.getTime() + sessionMs),
        ip: ip?.slice(0, 64) ?? null,
        userAgent: headers.get('user-agent')?.slice(0, 512) ?? null,
      },
      at,
    );
    return cookie(sessionCookie, token, Math.floor(sessionMs / 1000), secure);
  }

  return {
    session,
    resolve,
    open,
    clear: cookie(sessionCookie, '', 0, secure),
    tokenHashOf(headers: Headers): string | null {
      const token = readCookie(headers.get('cookie'), sessionCookie);
      return token ? sha256hex(token) : null;
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
