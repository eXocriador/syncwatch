import type { Pool } from 'pg';
import type { Level } from './types.js';

// Every statement of sign-in. `now` is always a parameter, so one clock rules a request. The column `users.subject`
// holds the provider's subject (`token:admin` in token mode).

/** A session with no refresh token is never re-checked: its next check is in year 9999. */
export const NEVER = new Date('9999-12-31T00:00:00Z');

export interface SessionRow {
  id: string;
  userId: string;
  sub: string;
  email: string;
  name: string | null;
  level: Level;
  expiresAt: Date;
  checkedAt: Date;
  nextCheckAt: Date;
  /** The sealed refresh token, or the sealed marker of a session that is never re-checked. */
  sealed: Buffer;
}

export interface Device {
  id: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: Date;
  expiresAt: Date;
}

const asDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const asBuffer = (v: unknown): Buffer => (Buffer.isBuffer(v) ? v : Buffer.from(v as Uint8Array));

export function sqlStore(pool: Pick<Pool, 'query'>) {
  const q = async <R extends Record<string, unknown>>(text: string, params: unknown[]) => (await pool.query<R>(text, params)).rows;
  return {
    async find(tokenHash: string): Promise<SessionRow | null> {
      const [r] = await q(
        `SELECT s.id, s.user_id, u.subject, u.email, u.name, s.level, s.expires_at, s.checked_at, s.next_check_at, s.refresh_token
           FROM account_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1`,
        [tokenHash],
      );
      if (!r) return null;
      return {
        id: String(r.id),
        userId: String(r.user_id),
        sub: String(r.subject ?? ''),
        email: String(r.email),
        name: (r.name as string | null) ?? null,
        level: r.level as Level,
        expiresAt: asDate(r.expires_at),
        checkedAt: asDate(r.checked_at),
        nextCheckAt: asDate(r.next_check_at),
        sealed: asBuffer(r.refresh_token),
      };
    },
    /** The one request that wins the due check gets the sealed refresh token; every other gets `null`. */
    async claim(id: string, now: Date): Promise<Buffer | null> {
      const [r] = await q(
        `UPDATE account_sessions SET next_check_at = $2::timestamptz + interval '1 minute'
          WHERE id = $1 AND next_check_at <= $2::timestamptz RETURNING refresh_token`,
        [id, now],
      );
      return r ? asBuffer(r.refresh_token) : null;
    },
    async rotated(id: string, refresh: Buffer) {
      await q('UPDATE account_sessions SET refresh_token = $2 WHERE id = $1', [id, refresh]);
    },
    async checked(id: string, refresh: Buffer, level: Level, now: Date) {
      await q(
        `UPDATE account_sessions SET refresh_token = $2, level = $3, checked_at = $4::timestamptz,
                next_check_at = $4::timestamptz + interval '10 minutes' WHERE id = $1`,
        [id, refresh, level, now],
      );
    },
    async insert(
      s: { id: string; tokenHash: string; userId: string; level: Level; refresh: Buffer; recheck: boolean; expiresAt: Date; ip: string | null; userAgent: string | null },
      now: Date,
    ) {
      await q('DELETE FROM account_sessions WHERE user_id = $1 AND expires_at <= $2::timestamptz', [s.userId, now]);
      const next = s.recheck ? new Date(now.getTime() + 10 * 60_000) : NEVER;
      await q(
        `INSERT INTO account_sessions (id, token_hash, user_id, level, refresh_token, created_at, expires_at,
                                       checked_at, next_check_at, ip, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $6::timestamptz, $8::timestamptz, $9, $10)`,
        [s.id, s.tokenHash, s.userId, s.level, s.refresh, now, s.expiresAt, next, s.ip, s.userAgent],
      );
    },
    async deleteSession(id: string) {
      await q('DELETE FROM account_sessions WHERE id = $1', [id]);
    },
    async deleteByHash(tokenHash: string) {
      await q('DELETE FROM account_sessions WHERE token_hash = $1', [tokenHash]);
    },
    async deleteUser(userId: string) {
      await q('DELETE FROM account_sessions WHERE user_id = $1', [userId]);
    },
    async deleteSub(sub: string) {
      await q('DELETE FROM account_sessions WHERE user_id IN (SELECT id FROM users WHERE subject = $1)', [sub]);
    },
    async deleteOne(userId: string, id: string): Promise<boolean> {
      return (await q('DELETE FROM account_sessions WHERE user_id = $1 AND id::text = $2 RETURNING id', [userId, id])).length > 0;
    },
    async deleteOthers(userId: string, keepId: string) {
      await q('DELETE FROM account_sessions WHERE user_id = $1 AND id <> $2', [userId, keepId]);
    },
    async devices(userId: string, now: Date): Promise<Device[]> {
      const rows = await q(
        `SELECT id, ip, user_agent, created_at, expires_at FROM account_sessions
          WHERE user_id = $1 AND expires_at > $2::timestamptz ORDER BY created_at DESC`,
        [userId, now],
      );
      return rows.map((r) => ({
        id: String(r.id),
        ip: (r.ip as string | null) ?? null,
        userAgent: (r.user_agent as string | null) ?? null,
        createdAt: asDate(r.created_at),
        expiresAt: asDate(r.expires_at),
      }));
    },

    // ── users ──
    async userBySub(sub: string): Promise<string | null> {
      const [r] = await q('SELECT id FROM users WHERE subject = $1', [sub]);
      return r ? String(r.id) : null;
    },
    /** `false` when the new address belongs to another row: the old one is kept. */
    async refreshUser(userId: string, email: string, name: string | null): Promise<boolean> {
      const [r] = await q(
        `UPDATE users u SET name = coalesce($3, u.name), updated_at = now(),
                email = CASE WHEN clash.id IS NULL THEN $2 ELSE u.email END
           FROM (SELECT (SELECT id FROM users WHERE lower(email) = lower($2) AND id <> $1 LIMIT 1) AS id) clash
          WHERE u.id = $1 RETURNING clash.id IS NOT NULL AS clash`,
        [userId, email, name],
      );
      return !r?.clash;
    },
    async link(sub: string, email: string, name: string | null): Promise<string | null> {
      const [r] = await q(
        `UPDATE users SET subject = $1, name = coalesce(name, $3), updated_at = now()
          WHERE lower(email) = lower($2) AND subject IS NULL AND email_verified RETURNING id`,
        [sub, email, name],
      );
      return r ? String(r.id) : null;
    },
    async create(sub: string, email: string, name: string | null): Promise<string | null> {
      const [r] = await q(
        `INSERT INTO users (email, name, email_verified, subject) VALUES ($1, $2, true, $3)
         ON CONFLICT DO NOTHING RETURNING id`,
        [email, name, sub],
      );
      return r ? String(r.id) : null;
    },
  };
}

export type Store = ReturnType<typeof sqlStore>;
