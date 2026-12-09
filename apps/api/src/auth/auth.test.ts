// One suite over one throwaway database: the token, signed-out and OIDC blocks share its rig (server, cookie jar,
// clock), which is why this file runs past 600 lines.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from '../env.js';
import { authApp } from '../testing/auth-app.js';
import { freshDatabase, testDatabaseUrl } from '../testing/db.js';
import { startIssuer, type TestIssuer } from '../testing/issuer.js';
import { createAuth } from './index.js';

type AuthConfig = Env['auth'];
type Oidc = Extract<AuthConfig, { mode: 'oidc' }>;

const BASE = 'http://127.0.0.1:3000';
const SECRET = 'x'.repeat(48);
const TOKEN = 't'.repeat(40);
const A = '/api/account';

type Jar = Map<string, string>;
const header = (jar: Jar) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
function absorb(jar: Jar, response: { cookies: { name: string; value: string; maxAge?: number }[] }): void {
  for (const c of response.cookies) {
    if (c.value === '' || c.maxAge === 0) jar.delete(c.name);
    else jar.set(c.name, c.value);
  }
}
const sessionCookie = (jar: Jar) => jar.get('syncwatch_sid');

interface Rig {
  app: FastifyInstance;
  clock: { offset: number };
  logs: { event: string; fields: unknown }[];
}

describe.skipIf(!testDatabaseUrl)('sign-in', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  const closers: (() => Promise<unknown>)[] = [];

  beforeAll(async () => {
    db = await freshDatabase();
  });
  afterAll(async () => {
    for (const close of closers) await close();
    await db.drop();
  });

  async function rig(config: AuthConfig, extra: { sessionDays?: number } = {}): Promise<Rig> {
    const clock = { offset: 0 };
    const logs: Rig['logs'] = [];
    const auth = createAuth({
      config,
      pool: db.pool,
      baseUrl: BASE,
      secret: SECRET,
      secureCookie: false,
      sessionDays: extra.sessionDays ?? 30,
      cookieName: 'syncwatch',
      now: () => Date.now() + clock.offset,
      log: (event, fields) => void logs.push({ event, fields }),
    });
    const app = authApp(auth);
    await app.ready();
    closers.push(() => app.close());
    return { app, clock, logs };
  }

  const post = (app: FastifyInstance, path: string, payload: unknown, jar?: Jar, extraHeaders: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: `${A}${path}`,
      payload: payload as object,
      headers: { origin: BASE, 'content-type': 'application/json', ...(jar ? { cookie: header(jar) } : {}), ...extraHeaders },
    });
  const get = (app: FastifyInstance, path: string, jar?: Jar) =>
    app.inject({ method: 'GET', url: `${A}${path}`, headers: jar ? { cookie: header(jar) } : {} });
  const me = async (app: FastifyInstance, jar?: Jar) => (await get(app, '/me', jar)).json() as { user: { id: string; email: string; level: string; sessionId: string; name: string } | null; signIn: string; auth: { mode: string; label?: string; start?: string } };

  // ───────────────────────── token mode ─────────────────────────
  describe('token mode', () => {
    const tokenConfig: AuthConfig = { mode: 'token', token: TOKEN, email: 'admin@example.com' };

    it('the right token signs in as owner and sets the session cookie', async () => {
      const { app } = await rig(tokenConfig);
      const jar: Jar = new Map();
      const response = await post(app, '/sign-in/token', { token: TOKEN }, undefined, { 'x-forwarded-for': '10.1.0.1' });
      expect(response.statusCode).toBe(200);
      absorb(jar, response);
      expect(sessionCookie(jar)).toBeTruthy();
      const body = await me(app, jar);
      expect(body.user?.email).toBe('admin@example.com');
      expect(body.user?.level).toBe('owner');
      expect(body.auth).toEqual({ mode: 'token' });
    });

    it('a wrong token answers 401 WRONG_TOKEN and sets no session', async () => {
      const { app } = await rig(tokenConfig);
      const response = await post(app, '/sign-in/token', { token: 'nope' }, undefined, { 'x-forwarded-for': '10.1.0.2' });
      expect(response.statusCode).toBe(401);
      expect(response.json().code).toBe('WRONG_TOKEN');
      const jar: Jar = new Map();
      absorb(jar, response);
      expect(sessionCookie(jar)).toBeUndefined();
    });

    it('a token that differs only in the last character is refused', async () => {
      const { app } = await rig(tokenConfig);
      const response = await post(app, '/sign-in/token', { token: `${TOKEN.slice(0, -1)}u` }, undefined, { 'x-forwarded-for': '10.1.0.3' });
      expect(response.statusCode).toBe(401);
    });

    it('after 5 wrong tries in a minute the next is 429 TOO_MANY_TRIES, even with the right token', async () => {
      const { app } = await rig(tokenConfig);
      const ip = { 'x-forwarded-for': '10.1.0.4' };
      for (let i = 0; i < 5; i++) {
        expect((await post(app, '/sign-in/token', { token: `wrong-${i}` }, undefined, ip)).statusCode).toBe(401);
      }
      const sixth = await post(app, '/sign-in/token', { token: TOKEN }, undefined, ip);
      expect(sixth.statusCode).toBe(429);
      expect(sixth.json().code).toBe('TOO_MANY_TRIES');
      const jar: Jar = new Map();
      absorb(jar, sixth);
      expect(sessionCookie(jar)).toBeUndefined();
    });

    it('the limit is per client address: another address still signs in', async () => {
      const { app } = await rig(tokenConfig);
      for (let i = 0; i < 6; i++) await post(app, '/sign-in/token', { token: `wrong-${i}` }, undefined, { 'x-forwarded-for': '10.1.0.5' });
      const other = await post(app, '/sign-in/token', { token: TOKEN }, undefined, { 'x-forwarded-for': '10.1.0.6' });
      expect(other.statusCode).toBe(200);
    });

    it('the limit lifts after a minute', async () => {
      const { app, clock } = await rig(tokenConfig);
      const ip = { 'x-forwarded-for': '10.1.0.7' };
      for (let i = 0; i < 6; i++) await post(app, '/sign-in/token', { token: `wrong-${i}` }, undefined, ip);
      clock.offset = 61_000;
      expect((await post(app, '/sign-in/token', { token: TOKEN }, undefined, ip)).statusCode).toBe(200);
    });

    it('sign-out ends the session', async () => {
      const { app } = await rig(tokenConfig);
      const jar: Jar = new Map();
      absorb(jar, await post(app, '/sign-in/token', { token: TOKEN }, undefined, { 'x-forwarded-for': '10.1.1.1' }));
      expect((await me(app, jar)).user).not.toBeNull();
      const old = new Map(jar);
      const out = await post(app, '/sign-out', {}, jar);
      expect(out.statusCode).toBe(200);
      absorb(jar, out);
      expect((await me(app, jar)).user).toBeNull();
      // the old cookie value is dead on the server, not only cleared in the browser
      expect((await me(app, old)).user).toBeNull();
    });

    it('a browser POST without the app Origin is refused', async () => {
      const { app } = await rig(tokenConfig);
      const response = await app.inject({
        method: 'POST',
        url: `${A}/sign-in/token`,
        payload: { token: TOKEN },
        headers: { origin: 'http://other.example.com', 'content-type': 'application/json', 'x-forwarded-for': '10.1.1.2' },
      });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      const jar: Jar = new Map();
      absorb(jar, response);
      expect(sessionCookie(jar)).toBeUndefined();
    });

    it('the devices list shows each session and revoke-session ends one', async () => {
      const { app } = await rig(tokenConfig);
      const ip = { 'x-forwarded-for': '10.1.2.1' };
      const first: Jar = new Map();
      const second: Jar = new Map();
      absorb(first, await post(app, '/sign-in/token', { token: TOKEN }, undefined, ip));
      absorb(second, await post(app, '/sign-in/token', { token: TOKEN }, undefined, ip));
      const listed = await get(app, '/list-sessions', first);
      expect(listed.statusCode).toBe(200);
      const rows = listed.json() as unknown;
      const list = (Array.isArray(rows) ? rows : (rows as { sessions: unknown[] }).sessions) as { id: string }[];
      expect(list.length).toBeGreaterThanOrEqual(2);
      const secondId = (await me(app, second)).user!.sessionId;
      expect(list.map((s) => s.id)).toContain(secondId);

      const revoked = await post(app, '/revoke-session', { id: secondId }, first);
      expect(revoked.statusCode).toBe(200);
      expect((await me(app, second)).user).toBeNull();
      expect((await me(app, first)).user).not.toBeNull();
    });

    it('revoke-other-sessions keeps only the current session', async () => {
      const { app } = await rig(tokenConfig);
      const ip = { 'x-forwarded-for': '10.1.2.2' };
      const a: Jar = new Map();
      const b: Jar = new Map();
      const c: Jar = new Map();
      for (const jar of [a, b, c]) absorb(jar, await post(app, '/sign-in/token', { token: TOKEN }, undefined, ip));
      const response = await post(app, '/revoke-other-sessions', {}, a);
      expect(response.statusCode).toBe(200);
      expect((await me(app, a)).user).not.toBeNull();
      expect((await me(app, b)).user).toBeNull();
      expect((await me(app, c)).user).toBeNull();
    });

    it('the devices list and revoke need a session', async () => {
      const { app } = await rig(tokenConfig);
      expect((await get(app, '/list-sessions')).statusCode).toBe(401);
      expect((await post(app, '/revoke-other-sessions', {})).statusCode).toBe(401);
    });

    it('OIDC routes do not exist in token mode', async () => {
      const { app } = await rig(tokenConfig);
      expect((await get(app, '/sign-in/oidc?rd=/')).statusCode).toBe(404);
    });
  });

  // ───────────────────────── signed-out answers ─────────────────────────
  describe('signed-out answers', () => {
    it('/api/account/me without a cookie answers user null in token mode', async () => {
      const { app } = await rig({ mode: 'token', token: TOKEN, email: 'admin@example.com' });
      const response = await get(app, '/me');
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ user: null, signIn: 'ok', auth: { mode: 'token' } });
    });

    it('a forged or garbage cookie is signed out, not an error', async () => {
      const { app } = await rig({ mode: 'token', token: TOKEN, email: 'admin@example.com' });
      for (const value of ['', 'abc', 'a.b.c', `${randomUUID()}.${'0'.repeat(43)}`]) {
        const response = await app.inject({ method: 'GET', url: `${A}/me`, headers: { cookie: `syncwatch_sid=${value}` } });
        expect(response.statusCode).toBe(200);
        expect(response.json().user).toBeNull();
      }
    });
  });

  // ───────────────────────── OIDC ─────────────────────────
  describe('oidc mode', () => {
    const issuers: TestIssuer[] = [];
    afterAll(async () => {
      for (const issuer of issuers) await issuer.close();
    });

    async function setup(options: { alg?: 'EdDSA' | 'RS256'; sendIss?: boolean; config?: Partial<Oidc>; user?: Record<string, unknown> } = {}) {
      const sub = `sub-${randomUUID()}`;
      const email = (options.user?.email as string | undefined) ?? `person-${randomUUID()}@example.com`;
      const issuer = await startIssuer({
        ...(options.alg ? { alg: options.alg } : {}),
        ...(options.sendIss === undefined ? {} : { sendIss: options.sendIss }),
        user: { sub, email, email_verified: true, name: 'Test Person', level: 'admin', ...options.user },
      });
      issuers.push(issuer);
      const config: Oidc = {
        mode: 'oidc',
        issuer: issuer.url,
        clientId: issuer.clientId,
        clientSecret: issuer.clientSecret,
        name: 'oidc',
        label: 'Test SSO',
        scopes: 'openid email profile offline_access',
        levelClaim: 'level',
        adminEmails: [],
        accountEvents: null,
        allowHttp: true,
        ...options.config,
      };
      const r = await rig(config);
      return { ...r, issuer, config, sub, email };
    }

    interface Flow {
      start: Awaited<ReturnType<FastifyInstance['inject']>>;
      callback: Awaited<ReturnType<FastifyInstance['inject']>>;
      jar: Jar;
      authorizeUrl: URL;
    }
    /** Walks sign-in → provider → callback. `mutate` may alter the callback query (state, iss, code). */
    async function signIn(app: FastifyInstance, rd = '/rooms/r1', mutate?: (q: URLSearchParams) => void): Promise<Flow> {
      const jar: Jar = new Map();
      const start = await app.inject({ method: 'GET', url: `${A}/sign-in/oidc?rd=${encodeURIComponent(rd)}` });
      absorb(jar, start);
      const authorizeUrl = new URL(String(start.headers.location));
      const provider = await fetch(authorizeUrl, { redirect: 'manual' });
      const back = new URL(provider.headers.get('location')!);
      mutate?.(back.searchParams);
      const callback = await app.inject({ method: 'GET', url: `${back.pathname}${back.search}`, headers: { cookie: header(jar) } });
      absorb(jar, callback);
      return { start, callback, jar, authorizeUrl };
    }
    const failedReason = (flow: Flow): string | null => {
      const location = String(flow.callback.headers.location ?? '');
      const url = new URL(location, BASE);
      return url.searchParams.get('login') === 'failed' ? (url.searchParams.get('reason') ?? '') : null;
    };

    it('/me names the provider button and the start path', async () => {
      const { app } = await setup();
      const body = await me(app);
      expect(body.user).toBeNull();
      expect(body.auth.mode).toBe('oidc');
      expect(body.auth.label).toBe('Test SSO');
      expect(body.auth.start).toContain('/api/account/sign-in/oidc');
    });

    it('sign-in redirects to the authorization endpoint with PKCE S256, state, nonce and a flow cookie', async () => {
      const { app, issuer } = await setup();
      const start = await app.inject({ method: 'GET', url: `${A}/sign-in/oidc?rd=/rooms/r1` });
      expect(start.statusCode).toBe(302);
      const url = new URL(String(start.headers.location));
      expect(url.origin + url.pathname).toBe(`${issuer.url}/authorize`);
      expect(url.searchParams.get('response_type')).toBe('code');
      expect(url.searchParams.get('client_id')).toBe(issuer.clientId);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(url.searchParams.get('state')?.length).toBeGreaterThanOrEqual(16);
      expect(url.searchParams.get('nonce')?.length).toBeGreaterThanOrEqual(16);
      expect(url.searchParams.get('redirect_uri')).toBe(`${BASE}/api/account/callback/oidc`);
      expect(url.searchParams.get('scope')?.split(' ')).toContain('openid');
      expect(start.cookies.length).toBeGreaterThan(0);
      // the secret is not sent through the browser
      expect(String(start.headers.location)).not.toContain(issuer.clientSecret);
    });

    it('two sign-ins use different state, nonce and challenge', async () => {
      const { app } = await setup();
      const one = new URL(String((await app.inject({ method: 'GET', url: `${A}/sign-in/oidc?rd=/` })).headers.location));
      const two = new URL(String((await app.inject({ method: 'GET', url: `${A}/sign-in/oidc?rd=/` })).headers.location));
      for (const name of ['state', 'nonce', 'code_challenge']) expect(one.searchParams.get(name)).not.toBe(two.searchParams.get(name));
    });

    it('the code flow ends with a session at the level of the claim, and a redirect to rd', async () => {
      const { app } = await setup();
      const flow = await signIn(app, '/rooms/r1');
      expect(flow.callback.statusCode).toBe(302);
      expect(new URL(String(flow.callback.headers.location), BASE).pathname).toBe('/rooms/r1');
      expect(sessionCookie(flow.jar)).toBeTruthy();
      const body = await me(app, flow.jar);
      expect(body.user?.email).toMatch(/^person-.*@example\.com$/);
      expect(body.user?.level).toBe('admin');
      expect(body.user?.name).toBe('Test Person');
    });

    it('an rd that leaves the site is not followed', async () => {
      const { app } = await setup();
      for (const rd of ['https://evil.example.com/', '//evil.example.com/x']) {
        const flow = await signIn(app, rd);
        const target = new URL(String(flow.callback.headers.location), BASE);
        expect(target.origin).toBe(new URL(BASE).origin);
      }
    });

    it('the level follows the claim: member, owner', async () => {
      for (const level of ['member', 'owner']) {
        const { app } = await setup({ user: { level } });
        const flow = await signIn(app);
        expect((await me(app, flow.jar)).user?.level).toBe(level);
      }
    });

    it('a missing or unknown level claim is refused with reason=no_access and no session', async () => {
      for (const level of [undefined, 'guest']) {
        const { app } = await setup({ user: { level } });
        const flow = await signIn(app);
        expect(failedReason(flow)).toBe('no_access');
        expect(sessionCookie(flow.jar)).toBeUndefined();
        expect((await me(app, flow.jar)).user).toBeNull();
      }
    });

    it('without a level claim, an address on the admin list signs in as owner', async () => {
      const email = `listed-${randomUUID()}@example.com`;
      const { app } = await setup({ config: { levelClaim: null, adminEmails: [email] }, user: { email, level: undefined } });
      const flow = await signIn(app);
      expect(failedReason(flow)).toBeNull();
      expect((await me(app, flow.jar)).user?.level).toBe('owner');
    });

    it('the admin list matches the address ignoring case', async () => {
      const id = randomUUID();
      const { app } = await setup({ config: { levelClaim: null, adminEmails: [`mixed-${id}@example.com`] }, user: { email: `Mixed-${id}@Example.com`, level: undefined } });
      const flow = await signIn(app);
      expect(failedReason(flow)).toBeNull();
      expect((await me(app, flow.jar)).user).not.toBeNull();
    });

    it('without a level claim, an address off the list is refused with reason=no_access and no session', async () => {
      const { app } = await setup({ config: { levelClaim: null, adminEmails: ['someone-else@example.com'] }, user: { level: undefined } });
      const flow = await signIn(app);
      expect(flow.callback.statusCode).toBe(302);
      expect(failedReason(flow)).toBe('no_access');
      expect(sessionCookie(flow.jar)).toBeUndefined();
      expect((await me(app, flow.jar)).user).toBeNull();
    });

    it('an unverified address is refused', async () => {
      const { app } = await setup({ user: { email_verified: false } });
      const flow = await signIn(app);
      expect(failedReason(flow)).not.toBeNull();
      expect(sessionCookie(flow.jar)).toBeUndefined();
    });

    it('a tampered state is refused with reason=state', async () => {
      const { app } = await setup();
      const flow = await signIn(app, '/rooms/r1', (q) => q.set('state', `${q.get('state')}x`));
      expect(failedReason(flow)).toBe('state');
      expect(sessionCookie(flow.jar)).toBeUndefined();
    });

    it('a callback without the flow cookie is refused', async () => {
      const { app } = await setup();
      const start = await app.inject({ method: 'GET', url: `${A}/sign-in/oidc?rd=/` });
      const provider = await fetch(new URL(String(start.headers.location)), { redirect: 'manual' });
      const back = new URL(provider.headers.get('location')!);
      const callback = await app.inject({ method: 'GET', url: `${back.pathname}${back.search}` });
      const target = new URL(String(callback.headers.location), BASE);
      expect(target.searchParams.get('login')).toBe('failed');
      expect(callback.cookies.find((c) => c.name === 'syncwatch_sid' && c.value)).toBeUndefined();
    });

    it('a flow cannot be replayed: the same callback twice signs in once', async () => {
      const { app } = await setup();
      const jar: Jar = new Map();
      const start = await app.inject({ method: 'GET', url: `${A}/sign-in/oidc?rd=/` });
      absorb(jar, start);
      const provider = await fetch(new URL(String(start.headers.location)), { redirect: 'manual' });
      const back = new URL(provider.headers.get('location')!);
      const url = `${back.pathname}${back.search}`;
      const first = await app.inject({ method: 'GET', url, headers: { cookie: header(jar) } });
      expect(new URL(String(first.headers.location), BASE).searchParams.get('login')).toBeNull();
      const second = await app.inject({ method: 'GET', url, headers: { cookie: header(jar) } });
      expect(new URL(String(second.headers.location), BASE).searchParams.get('login')).toBe('failed');
    });

    it('a wrong iss in the authorization response is refused', async () => {
      const { app } = await setup();
      const flow = await signIn(app, '/rooms/r1', (q) => q.set('iss', 'http://evil.example.com'));
      expect(failedReason(flow)).not.toBeNull();
      expect(sessionCookie(flow.jar)).toBeUndefined();
    });

    it('a provider that sends no iss is accepted', async () => {
      const { app } = await setup({ sendIss: false });
      const flow = await signIn(app);
      expect(failedReason(flow)).toBeNull();
      expect(sessionCookie(flow.jar)).toBeTruthy();
    });

    it('an ID token signed by a key that is not in the JWKS is refused', async () => {
      const { app, issuer } = await setup();
      issuer.signWithUnknownKey(true);
      const flow = await signIn(app);
      expect(failedReason(flow)).not.toBeNull();
      expect(sessionCookie(flow.jar)).toBeUndefined();
    });

    it('an ID token with a wrong iss, aud, expired time or nonce is refused', async () => {
      const now = Math.floor(Date.now() / 1000);
      const cases: Record<string, Record<string, unknown>> = {
        iss: { iss: 'http://evil.example.com' },
        aud: { aud: 'someone-elses-client' },
        azp: { aud: ['someone-elses-client', 'syncwatch-test-client'], azp: 'someone-elses-client' },
        exp: { exp: now - 3600 },
        iat: { iat: now + 3600 },
        nonce: { nonce: 'not-the-one-we-sent' },
      };
      for (const [name, claims] of Object.entries(cases)) {
        const { app, issuer } = await setup();
        issuer.overrideClaims(claims);
        const flow = await signIn(app);
        expect(failedReason(flow), `claim ${name}`).not.toBeNull();
        expect(sessionCookie(flow.jar), `claim ${name}`).toBeUndefined();
      }
    });

    it('a provider that fails the code exchange gives a failed sign-in, not a session', async () => {
      const { app, issuer } = await setup();
      issuer.failCodeExchange(true);
      const flow = await signIn(app);
      expect(failedReason(flow)).not.toBeNull();
      expect(sessionCookie(flow.jar)).toBeUndefined();
    });

    it('the code is exchanged with the PKCE verifier (the provider checks it)', async () => {
      const { app, issuer } = await setup();
      await signIn(app);
      const exchange = issuer.requests.find((r) => r.path === '/token' && r.params.grant_type === 'authorization_code');
      expect(exchange?.params.code_verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
    });

    it('an RS256 provider works', async () => {
      const { app } = await setup({ alg: 'RS256' });
      const flow = await signIn(app);
      expect(failedReason(flow)).toBeNull();
      expect((await me(app, flow.jar)).user?.level).toBe('admin');
    });

    it('an RS256 token signed by an unknown key is refused', async () => {
      const { app, issuer } = await setup({ alg: 'RS256' });
      issuer.signWithUnknownKey(true);
      const flow = await signIn(app);
      expect(failedReason(flow)).not.toBeNull();
    });

    it('sign-out ends an OIDC session', async () => {
      const { app } = await setup();
      const flow = await signIn(app);
      expect((await me(app, flow.jar)).user).not.toBeNull();
      const old = new Map(flow.jar);
      const out = await post(app, '/sign-out', {}, flow.jar);
      expect(out.statusCode).toBe(200);
      expect((await me(app, old)).user).toBeNull();
      absorb(flow.jar, out);
      expect((await me(app, flow.jar)).user).toBeNull();
    });

    // ───────────── back-channel logout ─────────────
    it('a back-channel logout token ends every session of the subject, and only that subject', async () => {
      const { app, issuer, sub } = await setup();
      const first = await signIn(app);
      const second = await signIn(app);
      const other = await setup({ user: { sub: `sub-${randomUUID()}` } });
      const stranger = await signIn(other.app);

      const response = await app.inject({
        method: 'POST',
        url: `${A}/oidc/logout`,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: `logout_token=${encodeURIComponent(issuer.signLogoutToken({ sub }))}`,
      });
      expect(response.statusCode).toBe(200);
      expect((await me(app, first.jar)).user).toBeNull();
      expect((await me(app, second.jar)).user).toBeNull();
      expect((await me(other.app, stranger.jar)).user).not.toBeNull();
    });

    it('a back-channel logout token as JSON works too', async () => {
      const { app, issuer, sub } = await setup();
      const flow = await signIn(app);
      const response = await post(app, '/oidc/logout', { logout_token: issuer.signLogoutToken({ sub }) }, undefined, { origin: '' });
      expect(response.statusCode).toBe(200);
      expect((await me(app, flow.jar)).user).toBeNull();
    });

    it('a logout token from another issuer, for another audience, with a nonce, without the event, or unsigned by us is refused', async () => {
      const { app, issuer, sub } = await setup();
      const flow = await signIn(app);
      const bad = [
        issuer.signLogoutToken({ sub, iss: 'http://evil.example.com' }),
        issuer.signLogoutToken({ sub, aud: 'someone-else' }),
        issuer.signLogoutToken({ sub, withNonce: true }),
        issuer.signLogoutToken({ sub, event: false }),
        'not.a.jwt',
      ];
      for (const logout_token of bad) {
        const response = await app.inject({
          method: 'POST',
          url: `${A}/oidc/logout`,
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: `logout_token=${encodeURIComponent(logout_token)}`,
        });
        expect(response.statusCode).toBeGreaterThanOrEqual(400);
      }
      expect((await me(app, flow.jar)).user).not.toBeNull();
    });

    it('a logout token signed with an unknown key is refused', async () => {
      const { app, issuer, sub } = await setup();
      const flow = await signIn(app);
      const good = issuer.signLogoutToken({ sub });
      const [h, p] = good.split('.');
      const forged = `${h}.${p}.${Buffer.alloc(64, 1).toString('base64url')}`;
      const response = await app.inject({
        method: 'POST',
        url: `${A}/oidc/logout`,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: `logout_token=${encodeURIComponent(forged)}`,
      });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect((await me(app, flow.jar)).user).not.toBeNull();
    });

    // ───────────── account events ─────────────
    it('erase and export answer 404 unless OIDC_ACCOUNT_EVENTS is set', async () => {
      const { app } = await setup();
      for (const route of ['erase', 'export']) {
        const response = await app.inject({
          method: 'POST',
          url: `${A}/oidc/${route}`,
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: 'token=whatever',
        });
        expect(response.statusCode).toBe(404);
      }
    });

    it('with OIDC_ACCOUNT_EVENTS set, an unsigned erase request is refused', async () => {
      const { app } = await setup({ config: { accountEvents: 'https://events.example.com/' } });
      const response = await app.inject({
        method: 'POST',
        url: `${A}/oidc/erase`,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'token=not-a-jwt',
      });
      // Refused, never accepted and never a crash. (404 for an invalid token is left to the implementation.)
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
    });

    // ───────────── refresh ─────────────
    it('within 10 minutes the session is not refreshed', async () => {
      const { app, issuer, clock } = await setup();
      const flow = await signIn(app);
      clock.offset = 9 * 60_000;
      await me(app, flow.jar);
      expect(issuer.requests.filter((r) => r.params.grant_type === 'refresh_token')).toHaveLength(0);
    });

    it('after 10 minutes the next request refreshes and the level follows the new ID token', async () => {
      const { app, issuer, clock } = await setup({ user: { level: 'member' } });
      const flow = await signIn(app);
      expect((await me(app, flow.jar)).user?.level).toBe('member');
      issuer.setUser({ level: 'admin' });
      clock.offset = 11 * 60_000;
      const after = await me(app, flow.jar);
      expect(after.user?.level).toBe('admin');
      expect(issuer.requests.filter((r) => r.params.grant_type === 'refresh_token')).toHaveLength(1);
    });

    it('a refresh happens once per window: the following request does not refresh again', async () => {
      const { app, issuer, clock } = await setup();
      const flow = await signIn(app);
      clock.offset = 11 * 60_000;
      await me(app, flow.jar);
      await me(app, flow.jar);
      await me(app, flow.jar);
      expect(issuer.requests.filter((r) => r.params.grant_type === 'refresh_token')).toHaveLength(1);
    });

    it('concurrent requests after 10 minutes produce one refresh (one winner)', async () => {
      const { app, issuer, clock } = await setup();
      const flow = await signIn(app);
      clock.offset = 11 * 60_000;
      const results = await Promise.all(Array.from({ length: 8 }, () => me(app, flow.jar)));
      for (const body of results) expect(body.user).not.toBeNull();
      expect(issuer.requests.filter((r) => r.params.grant_type === 'refresh_token')).toHaveLength(1);
    });

    it('refreshes again after another 10 minutes', async () => {
      const { app, issuer, clock } = await setup();
      const flow = await signIn(app);
      clock.offset = 11 * 60_000;
      await me(app, flow.jar);
      clock.offset = 22 * 60_000;
      await me(app, flow.jar);
      expect(issuer.requests.filter((r) => r.params.grant_type === 'refresh_token')).toHaveLength(2);
    });

    it('a refresh answered with invalid_grant ends every session of that user', async () => {
      const { app, issuer, clock, sub } = await setup();
      const one = await signIn(app);
      const two = await signIn(app);
      const other = await setup({ user: { sub: `sub-${randomUUID()}` } });
      const stranger = await signIn(other.app);
      expect(sub).toBeTruthy();
      issuer.failRefresh(true);
      clock.offset = 11 * 60_000;
      const body = await me(app, one.jar);
      expect(body.user).toBeNull();
      clock.offset = 0;
      expect((await me(app, two.jar)).user).toBeNull();
      expect((await me(other.app, stranger.jar)).user).not.toBeNull();
    });

    it('a provider that is down does not sign the person out at once', async () => {
      const { app, issuer, clock } = await setup();
      const flow = await signIn(app);
      await issuer.close();
      clock.offset = 11 * 60_000;
      const body = await me(app, flow.jar);
      // unreachable provider: the session stays; the page may be told so through signIn
      expect(body.user).not.toBeNull();
    });

    it('a session of a provider without refresh tokens is not refreshed', async () => {
      const sub = `sub-${randomUUID()}`;
      const issuer = await startIssuer({ refreshTokens: false, user: { sub, email: `person-${randomUUID()}@example.com`, email_verified: true, level: 'admin' } });
      issuers.push(issuer);
      const r = await rig({
        mode: 'oidc', issuer: issuer.url, clientId: issuer.clientId, clientSecret: issuer.clientSecret, name: 'oidc', label: 'Test SSO',
        scopes: 'openid email', levelClaim: 'level', adminEmails: [], accountEvents: null, allowHttp: true,
      });
      const flow = await signIn(r.app);
      r.clock.offset = 11 * 60_000;
      expect((await me(r.app, flow.jar)).user).not.toBeNull();
      expect(issuer.requests.filter((q) => q.params.grant_type === 'refresh_token')).toHaveLength(0);
    });

    it('/api/account/me without a cookie answers user null in oidc mode', async () => {
      const { app } = await setup();
      const response = await get(app, '/me');
      expect(response.statusCode).toBe(200);
      expect(response.json().user).toBeNull();
      expect(response.json().signIn).toBe('ok');
    });

  });
});
