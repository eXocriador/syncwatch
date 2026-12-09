import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppAuth } from './auth.js';
import { readEnv } from './env.js';
import { guestCookieName } from './guest.js';
import { buildServer } from './server.js';
import { createStore } from './store.js';
import { freshDatabase, testDatabaseUrl } from './testing/db.js';
import { startIssuer, type TestIssuer } from './testing/issuer.js';

/**
 * The identity provider's erase and export calls against a real Postgres and the test issuer (its keys sign the
 * account token). Skipped without TEST_DATABASE_URL.
 */

const EVENTS = 'https://events.example.com/account/';

// Every foreign key into users and what happens to it. A new owner table fails this list until erase covers it.
const USER_FKS = [
  'account_sessions.user_id:CASCADE',
  'chat_messages.userId:RESTRICT',
  'room_invites.createdById:CASCADE',
  'room_members.userId:CASCADE',
  'rooms.createdById:RESTRICT',
  'uploads.user_id:SET NULL',
];

describe.skipIf(!testDatabaseUrl)('account data (provider erase and export)', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  const uploadRoot = mkdtempSync(join(tmpdir(), 'syncwatch-account-'));
  let app: ReturnType<typeof buildServer>;
  const ids: Record<'ann' | 'bob', string> = { ann: '', bob: '' };
  const subs = { ann: 'sub-ann', bob: 'sub-bob' } as Record<string, string>;
  const names = { ann: `${'a'.repeat(8)}-aaaa-aaaa-aaaa-${'a'.repeat(12)}.mp4`, bob: `${'b'.repeat(8)}-bbbb-bbbb-bbbb-${'b'.repeat(12)}.webm` };

  /** A provider-signed account token for the person with this address (their subject), for one client and event. */
  const accountToken = (email: string, clientId: string, kind: 'erase' | 'export', over: { typ?: string } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const sub = subs[email.split('@')[0]!] ?? `sub-${email}`;
    return issuer.signJwt({ iss: issuer.url, aud: clientId, sub, jti: randomUUID(), iat: now, exp: now + 120, events: { [`${EVENTS}${kind}`]: {} } }, over.typ ?? 'account+jwt');
  };
  const stand = { accountToken };

  const post = (kind: 'erase' | 'export', token: string) =>
    app.inject({
      method: 'POST',
      url: `/api/account/oidc/${kind}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ account_token: token }).toString(),
    });
  const n = async (sql: string, params: unknown[] = []) => (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params)).rows[0]!.n;

  async function seedUser(name: 'ann' | 'bob', sub: string) {
    const { rows } = await pool.query<{ id: string }>('INSERT INTO users (email, email_verified, subject) VALUES ($1, true, $2) RETURNING id', [`${name}@example.com`, sub]);
    ids[name] = rows[0]!.id;
    await pool.query(`INSERT INTO account_sessions (token_hash, user_id, level, refresh_token, expires_at) VALUES ($1, $2, 'member', '\\x00', now() + interval '1 day')`, [`t-${name}`, ids[name]]);
    await pool.query('INSERT INTO uploads (filename, user_id, bytes) VALUES ($1, $2, 7)', [names[name], ids[name]]);
    writeFileSync(join(uploadRoot, names[name]), 'video');
  }
  const room = async (id: string, owner: string, members: string[]) => {
    await pool.query(`INSERT INTO rooms (id, name, "passwordHash", "createdById", "updatedAt") VALUES ($1, $1, 'scrypt$secret', $2, now())`, [id, owner]);
    for (const m of members) await pool.query('INSERT INTO room_members (id, "roomId", "userId") VALUES ($1, $2, $3)', [`m-${id}-${m}`, id, m]);
    await pool.query(`INSERT INTO room_invites (id, "roomId", token, "createdById", "expiresAt") VALUES ($1, $2, $3, $4, now() + interval '1 day')`, [`i-${id}`, id, `tok-${id}`, owner]);
  };
  const say = (id: string, roomId: string, user: string, content: string) =>
    pool.query('INSERT INTO chat_messages (id, "roomId", content, "userId") VALUES ($1, $2, $3, $4)', [id, roomId, content, user]);

  beforeAll(async () => {
    db = await freshDatabase();
    pool = db.pool;
    issuer = await startIssuer();
    await seedUser('ann', subs.ann!);
    await seedUser('bob', subs.bob!);
    await room('rA', ids.ann, [ids.ann, ids.bob]);
    await room('rB', ids.bob, [ids.bob, ids.ann]);
    await room('rC', ids.ann, [ids.ann]);
    await pool.query(`UPDATE rooms SET "videoUrl" = $1, position = 42 WHERE id = 'rA'`, [`/uploads/${names.ann}`]);
    await say('c1', 'rA', ids.ann, 'ann in her room');
    await say('c2', 'rA', ids.bob, 'bob in ann room');
    await say('c3', 'rB', ids.ann, 'ann in bob room');
    await say('c4', 'rB', ids.bob, 'bob in his room');
    const env = readEnv({
      APP_VERSION: 't',
      NODE_ENV: 'test',
      SITE_URL: 'http://127.0.0.1:3000',
      SESSION_SECRET: 'ad'.repeat(20),
      UPLOAD_ROOT: uploadRoot,
      LIBRARY_ROOT: uploadRoot,
      AUTH_MODE: 'oidc',
      OIDC_ISSUER: issuer.url,
      OIDC_ALLOW_HTTP: '1',
      OIDC_CLIENT_ID: issuer.clientId,
      OIDC_CLIENT_SECRET: issuer.clientSecret,
      OIDC_LEVEL_CLAIM: 'level',
      OIDC_ACCOUNT_EVENTS: EVENTS,
    });
    app = buildServer({ env, auth: createAppAuth(env, pool, () => {}), store: createStore(pool), guestCookie: guestCookieName(false), reportError: () => {} });
  });

  afterAll(async () => {
    await app?.close();
    await issuer?.close();
    await db?.drop();
    rmSync(uploadRoot, { recursive: true, force: true });
  });

  it('knows every foreign key into users', async () => {
    const { rows } = await pool.query<{ fk: string }>(
      `SELECT c.conrelid::regclass::text || '.' || a.attname || ':' ||
         CASE c.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'r' THEN 'RESTRICT' WHEN 'n' THEN 'SET NULL' WHEN 'a' THEN 'NO ACTION' ELSE 'OTHER' END AS fk
       FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass`,
    );
    expect(rows.map((r) => r.fk.replace(/"/g, '')).sort()).toEqual([...USER_FKS].sort());
  });

  it('refuses a bad, wrong-kind or foreign token and erases nothing', async () => {
    expect((await post('erase', 'bad')).statusCode).toBe(400);
    expect((await post('erase', stand.accountToken('ann@example.com', issuer.clientId, 'erase', { typ: 'JWT' }))).statusCode).toBe(400);
    expect((await post('erase', stand.accountToken('ann@example.com', 'other-product', 'erase'))).statusCode).toBe(400);
    expect((await post('erase', stand.accountToken('ann@example.com', issuer.clientId, 'export'))).statusCode).toBe(400);
    expect((await post('export', 'bad')).statusCode).toBe(400);
    expect(await n('users WHERE id = $1', [ids.ann])).toBe(1);
    expect(existsSync(join(uploadRoot, names.ann))).toBe(true);
  });

  it('takes a token once', async () => {
    const token = stand.accountToken('ann@example.com', issuer.clientId, 'export');
    expect((await post('export', token)).statusCode).toBe(200);
    expect((await post('export', token)).statusCode).toBe(400);
  });

  it('exports only the person: no password hash, no invite token, no other people', async () => {
    const response = await post('export', stand.accountToken('ann@example.com', issuer.clientId, 'export'));
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.user).toMatchObject({ id: ids.ann, email: 'ann@example.com' });
    expect(body.rooms.map((r: { id: string }) => r.id).sort()).toEqual(['rA', 'rC']);
    expect(body.rooms[0]).toMatchObject({ hasPassword: true });
    expect(body.memberships).toHaveLength(3);
    expect(body.invites).toHaveLength(2);
    expect(body.messages.map((m: { content: string }) => m.content).sort()).toEqual(['ann in bob room', 'ann in her room']);
    expect(body.uploads).toHaveLength(1);
    const text = JSON.stringify(body);
    for (const secret of ['scrypt$secret', 'tok-rA', 'bob in', ids.bob]) expect(text).not.toContain(secret);
    expect((await post('export', stand.accountToken('nobody@example.com', issuer.clientId, 'export'))).json()).toEqual({ product: 'syncwatch', user: null });
  });

  it('erases the person, messages and videos; hands a shared room over, deletes a lone one; is idempotent', async () => {
    const response = await post('erase', stand.accountToken('ann@example.com', issuer.clientId, 'erase'));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ erased: true });
    expect(await n('users WHERE id = $1', [ids.ann])).toBe(0);
    for (const t of ['rooms WHERE "createdById"', 'room_members WHERE "userId"', 'room_invites WHERE "createdById"', 'chat_messages WHERE "userId"', 'uploads WHERE user_id', 'account_sessions WHERE user_id'])
      expect(await n(`${t} = $1`, [ids.ann]), t).toBe(0);
    expect(await n(`rooms WHERE id = 'rC'`)).toBe(0);
    expect(existsSync(join(uploadRoot, names.ann))).toBe(false);
    // rA had bob too: it is his now, his message in it kept, the erased video no longer plays
    const rA = (await pool.query(`SELECT "createdById", "videoUrl", position FROM rooms WHERE id = 'rA'`)).rows[0];
    expect(rA).toEqual({ createdById: ids.bob, videoUrl: null, position: 0 });
    expect(await n(`chat_messages WHERE id = 'c2'`)).toBe(1);
    expect(await n(`room_members WHERE "roomId" = 'rA'`)).toBe(1);
    // bob: both rooms, both messages, his upload and file
    expect(await n('users WHERE id = $1', [ids.bob])).toBe(1);
    expect(await n(`rooms WHERE id = 'rB'`)).toBe(1);
    expect(await n('chat_messages WHERE "userId" = $1', [ids.bob])).toBe(2);
    expect(await n('room_members WHERE "userId" = $1', [ids.bob])).toBe(2);
    expect(await n('uploads WHERE user_id = $1', [ids.bob])).toBe(1);
    expect(existsSync(join(uploadRoot, names.bob))).toBe(true);
    for (const email of ['ann@example.com', 'nobody@example.com']) {
      const again = await post('erase', stand.accountToken(email, issuer.clientId, 'erase'));
      expect(again.statusCode, email).toBe(200);
      expect(again.json()).toEqual({ erased: true });
    }
  });

  it('is open without a session or Origin: the token is the guard', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/account/oidc/erase', payload: {} });
    expect(response.statusCode).toBe(400);
  });
});
