import { generateKeyPairSync, sign } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthConfig } from '../env.js';
import { authApp } from '../testing/auth-app.js';
import { freshDatabase, testDatabaseUrl } from '../testing/db.js';
import { createAuth } from './index.js';
import { verifiedPayload, type Key } from './jwt.js';

const BASE = 'http://127.0.0.1:3000';
const token = (t: string): AuthConfig => ({ mode: 'token', token: t, email: 'admin@example.com' });

describe('ES256 ID tokens', () => {
  it('a P-256 signature verifies against its key and fails against another', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey;
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const input = `${b64({ alg: 'ES256', kid: 'k1' })}.${b64({ sub: 's' })}`;
    const jws = `${input}.${sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    const keyOf = (key: Key['key']) => async (kid: string) => (kid === 'k1' ? { key, kty: 'EC' } : null);
    expect(await verifiedPayload(jws, keyOf(publicKey))).toEqual({ sub: 's' });
    expect(await verifiedPayload(jws, keyOf(other))).toBeNull();
  });
});

describe.skipIf(!testDatabaseUrl)('a session ends with the secret, the token or the mode it was made under', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    db = await freshDatabase();
  });
  afterAll(async () => {
    await db?.drop();
  });

  const app = (config: AuthConfig, secret = 's'.repeat(48)) =>
    authApp(createAuth({ config, pool: db.pool, baseUrl: BASE, secret, secureCookie: false, sessionDays: 30, cookieName: 'syncwatch', log: () => undefined }));

  async function signedCookie(): Promise<string> {
    const a = app(token('a'.repeat(32)));
    const res = await a.inject({ method: 'POST', url: '/api/account/sign-in/token', headers: { origin: BASE, 'content-type': 'application/json' }, payload: { token: 'a'.repeat(32) } });
    expect(res.statusCode).toBe(200);
    return String(res.headers['set-cookie']).split(';')[0]!;
  }
  const me = async (a: ReturnType<typeof app>, cookie: string) => (await a.inject({ method: 'GET', url: '/api/account/me', headers: { cookie } })).json().user;

  it('the same settings keep it', async () => {
    const cookie = await signedCookie();
    expect(await me(app(token('a'.repeat(32))), cookie)).toMatchObject({ level: 'owner' });
  });

  it('a new ADMIN_TOKEN ends it', async () => {
    const cookie = await signedCookie();
    expect(await me(app(token('b'.repeat(32))), cookie)).toBeNull();
  });

  it('a new SESSION_SECRET ends it', async () => {
    const cookie = await signedCookie();
    expect(await me(app(token('a'.repeat(32)), 'n'.repeat(48)), cookie)).toBeNull();
  });

  it('AUTH_MODE=oidc ends a token session', async () => {
    const cookie = await signedCookie();
    const oidc: AuthConfig = { mode: 'oidc', issuer: 'http://127.0.0.1:9', clientId: 'c', clientSecret: 's', name: 'oidc', label: 'x', scopes: 'openid', levelClaim: 'level', adminEmails: [], accountEvents: null, allowHttp: true };
    expect(await me(app(oidc), cookie)).toBeNull();
  });
});
