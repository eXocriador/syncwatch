// Acceptance tests of the public-grade change, written from the spec alone (AC6, AC9 subset, AC11, AC12, AC15,
// AC16). The whole app is built the way index.ts builds it: env → auth → store → buildServer → registerRoutes.
// Postgres-backed blocks skip without TEST_DATABASE_URL; the header, error and extension blocks need no database.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppAuth, type AppAuth, type Principal } from './auth.js';
import { readEnv } from './env.js';
import { guestCookieName } from './guest.js';
import { registerRoutes } from './routes.js';
import { buildServer } from './server.js';
import type { Live } from './socket.js';
import { createStore, type Store } from './store.js';
import { freshDatabase, testDatabaseUrl } from './testing/db.js';
import { startIssuer, type TestIssuer } from './testing/issuer.js';

const SITE = 'http://localhost:3000';
const SECRETS = { SESSION_SECRET: 'sk'.repeat(20), ADMIN_TOKEN: 'at'.repeat(20) };
const GUEST = guestCookieName(false);
const closers: (() => Promise<unknown>)[] = [];

/** A web build on disk: the shell, the landing, one asset, robots.txt. */
function webDist(): string {
  const web = mkdtempSync(join(tmpdir(), 'sw-pg-web-'));
  writeFileSync(join(web, 'index.html'), '<html><head><title>app</title></head><body><div id="root"></div></body></html>');
  writeFileSync(join(web, 'welcome.html'), '<html><head><title>land</title></head><body><h1>Watch together, in sync.</h1></body></html>');
  writeFileSync(join(web, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(web, 'robots.txt'), 'User-agent: *\nDisallow: /app-robots\n');
  writeFileSync(join(web, 'theme.js'), '/* app theme */');
  mkdirSync(join(web, 'assets'));
  writeFileSync(join(web, 'assets', 'index-AbC123.js'), '/* app bundle */');
  return web;
}

const live = { liveRooms: () => [], endGuests: () => {} } as unknown as Live;

interface Built {
  app: FastifyInstance;
  web: string;
  uploads: string;
}

async function wire(env: ReturnType<typeof readEnv>, auth: AppAuth, store: Store, uploads: string): Promise<FastifyInstance> {
  const app = buildServer({ env, auth, store, guestCookie: GUEST, reportError: () => {} });
  registerRoutes(app, {
    auth,
    store,
    live,
    siteHost: env.siteHost,
    guestCookie: GUEST,
    secureCookie: env.secureCookie,
    uploadRoot: uploads,
    diskMinFreeBytes: 0,
    libraryRoot: env.libraryRoot,
    reportError: () => {},
  });
  await app.ready();
  closers.push(() => app.close());
  return app;
}

/** The app with a stand-in sign-in (cookie `sess=<name>` is that person) and a store that answers little. */
async function fakeApp(extra: Record<string, string> = {}, store?: Store): Promise<Built> {
  const web = webDist();
  const uploads = join(web, 'uploads');
  mkdirSync(uploads);
  const people: Record<string, Principal> = {
    owner: { sessionId: 's1', userId: 'owner', sub: 'sub-owner', id: 'owner', name: 'Owner', email: 'owner@example.com', level: 'owner', admin: true, library: true },
  };
  const who = (h: Record<string, string | undefined>) => people[/sess=(\w+)/.exec(h.cookie ?? '')?.[1] ?? ''] ?? null;
  const auth = {
    fastifyPlugin: async () => {},
    getPrincipal: async (h: Record<string, string | undefined>) => who(h),
    resolve: async (h: Record<string, string | undefined>) => ({ principal: who(h), signIn: 'ok' }),
    info: { mode: 'token' },
    checks: {},
  } as unknown as AppAuth;
  const base = {
    guests: { inviteByToken: async () => null, guestByTokenHash: async () => null, countLiveGuests: async () => 0, createGuest: async () => null },
    ping: async () => true,
  };
  const env = readEnv({ ...SECRETS, SITE_URL: SITE, WEB_DIST: web, UPLOAD_ROOT: uploads, APP_VERSION: 'abc1234', ...extra });
  const app = await wire(env, auth, store ?? (base as unknown as Store), uploads);
  return { app, web, uploads };
}

afterAll(async () => {
  for (const close of closers) await close();
});

// ───────────────────────────────── AC11 ─────────────────────────────────
describe('AC11 security headers on every answer', () => {
  let built: Built;
  beforeAll(async () => {
    built = await fakeApp();
  });

  const check = (res: { headers: Record<string, unknown> }, label: string) => {
    const csp = String(res.headers['content-security-policy'] ?? '');
    expect(csp, `${label}: CSP`).toContain("default-src 'self'");
    expect(csp, `${label}: frame-ancestors`).toContain("frame-ancestors 'none'");
    expect(csp, `${label}: form-action`).toMatch(/form-action[^;]*'self'/);
    expect(csp, `${label}: media-src`).toMatch(/media-src[^;]*https?:/);
    expect(csp, `${label}: connect-src`).toMatch(/connect-src[^;]*https?:/);
    expect(String(res.headers['x-frame-options']).toUpperCase(), `${label}: XFO`).toBe('DENY');
    expect(res.headers['x-content-type-options'], `${label}: nosniff`).toBe('nosniff');
    expect(String(res.headers['referrer-policy'] ?? ''), `${label}: referrer`).not.toBe('');
    expect(String(res.headers['permissions-policy'] ?? ''), `${label}: permissions`).toContain('microphone=(self)');
  };

  it('AC11 carries them on an API answer (401), a JSON 404, the app page, a static asset and the landing', async () => {
    const answers: [string, number, Awaited<ReturnType<FastifyInstance['inject']>>][] = [];
    for (const [url, status] of [
      ['/api/rooms', 401],
      ['/api/nope', 404],
      ['/rooms/r1', 200],
      ['/assets/index-AbC123.js', 200],
      ['/assets/missing-0000.js', 404],
      ['/', 200],
      ['/health/live', 200],
    ] as const) {
      answers.push([url, status, await built.app.inject(url)]);
    }
    for (const [url, status, res] of answers) {
      expect(res.statusCode, url).toBe(status);
      check(res, url);
    }
  });

  it('AC11 carries them on the app page of a signed-in person and on a refused cross-origin POST', async () => {
    check(await built.app.inject({ url: '/', headers: { cookie: 'sess=owner' } }), 'signed-in /');
    const cross = await built.app.inject({ method: 'POST', url: '/api/rooms', headers: { origin: 'https://evil.test', cookie: 'sess=owner' }, payload: {} });
    expect(cross.statusCode).toBeGreaterThanOrEqual(400);
    check(cross, 'cross-origin POST');
  });

  it('AC11 form-action names the OIDC issuer in oidc mode', async () => {
    const issuer = await startIssuer();
    closers.push(() => issuer.close());
    const { app } = await fakeApp({
      AUTH_MODE: 'oidc',
      OIDC_ISSUER: issuer.url,
      OIDC_ALLOW_HTTP: '1',
      OIDC_CLIENT_ID: issuer.clientId,
      OIDC_CLIENT_SECRET: issuer.clientSecret,
      OIDC_LEVEL_CLAIM: 'level',
    });
    const csp = String((await app.inject('/api/nope')).headers['content-security-policy']);
    expect(csp).toMatch(new RegExp(`form-action[^;]*${issuer.url.replace(/[.:/]/g, '\\$&')}`));
    expect(csp).toMatch(/form-action[^;]*'self'/);
  });

  it('AC11 CSP_SCRIPT_SRC and CSP_FRAME_SRC extras are added and nothing else is loosened', async () => {
    const { app } = await fakeApp({ CSP_SCRIPT_SRC: 'https://widget.example.com', CSP_FRAME_SRC: 'https://frame.example.com' });
    const csp = String((await app.inject('/rooms/r1')).headers['content-security-policy']);
    expect(csp).toMatch(/script-src[^;]*https:\/\/widget\.example\.com/);
    expect(csp).toMatch(/frame-src[^;]*https:\/\/frame\.example\.com/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-eval'/);
  });
});

// ───────────────────────────────── AC12 ─────────────────────────────────
describe('AC12 an unexpected server error', () => {
  it('AC12 answers 5xx with a code and none of the error text', async () => {
    const LEAK = 'relation "secret_table" does not exist password=hunter2';
    const boom = async () => {
      throw new Error(LEAK);
    };
    const store = new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => (prop === 'then' ? undefined : prop === 'guests' ? { inviteByToken: boom, guestByTokenHash: boom, countLiveGuests: boom, createGuest: boom } : boom),
    }) as unknown as Store;
    const { app } = await fakeApp({}, store);
    let seen5xx = 0;
    for (const url of ['/api/rooms', '/api/library', '/api/admin/rooms', '/rooms/r1']) {
      const res = await app.inject({ url, headers: { cookie: 'sess=owner' } });
      if (res.statusCode < 500) continue;
      seen5xx += 1;
      expect(res.body, url).not.toContain('hunter2');
      expect(res.body, url).not.toContain('secret_table');
      expect(res.body, url).not.toContain('Error:');
      if (url.startsWith('/api/')) {
        const body = res.json() as { code?: unknown; detail?: { code?: unknown } };
        expect(typeof (body.detail?.code ?? body.code), `${url} has a code`).toBe('string');
        expect(JSON.stringify(body)).not.toContain('hunter2');
      }
    }
    expect(seen5xx, 'at least one route reached the failing store and answered 5xx').toBeGreaterThan(0);
  });
});

// ───────────────────────────────── AC16 ─────────────────────────────────
describe('AC16 extensions', () => {
  function extensions(): string {
    const dir = mkdtempSync(join(tmpdir(), 'sw-pg-ext-'));
    writeFileSync(join(dir, 'head.html'), '<meta name="ext-marker" content="EXT-SNIPPET-1">\n');
    mkdirSync(join(dir, 'public', '.well-known'), { recursive: true });
    mkdirSync(join(dir, 'public', 'assets'), { recursive: true });
    writeFileSync(join(dir, 'public', 'x.txt'), 'from-extension');
    writeFileSync(join(dir, 'public', '.well-known', 'exo-theme.json'), '{"ext":true}');
    writeFileSync(join(dir, 'public', 'robots.txt'), 'User-agent: *\nDisallow: /ext-robots\n');
    writeFileSync(join(dir, 'public', 'sitemap.xml'), '<urlset>ext-sitemap</urlset>');
    // paths the app owns: an extension must not replace them
    writeFileSync(join(dir, 'public', 'index.html'), '<html>HIJACK-INDEX</html>');
    writeFileSync(join(dir, 'public', 'welcome.html'), '<html>HIJACK-WELCOME</html>');
    writeFileSync(join(dir, 'public', 'theme.js'), '/* HIJACK-THEME */');
    writeFileSync(join(dir, 'public', 'icon.svg'), '<svg>HIJACK-ICON</svg>');
    writeFileSync(join(dir, 'public', 'assets', 'index-AbC123.js'), '/* HIJACK-ASSET */');
    return dir;
  }

  it('AC16 the app page carries the head snippet before </head>, and /x.txt is served', async () => {
    const { app } = await fakeApp({ EXTENSIONS_DIR: extensions() });
    for (const headers of [{}, { cookie: 'sess=owner' }]) {
      const page = await app.inject({ url: '/rooms/r1', headers });
      expect(page.statusCode).toBe(200);
      const at = page.body.indexOf('EXT-SNIPPET-1');
      expect(at, 'snippet present').toBeGreaterThan(-1);
      expect(at).toBeLessThan(page.body.indexOf('</head>'));
      expect(page.body.split('</head>').length - 1, 'one </head>').toBe(1);
      expect(page.body).toContain('id="root"');
    }
    const x = await app.inject('/x.txt');
    expect(x.statusCode).toBe(200);
    expect(x.body).toBe('from-extension');
    expect((await app.inject('/.well-known/exo-theme.json')).json()).toEqual({ ext: true });
  });

  it('AC16 an extension answer still carries the security headers', async () => {
    const { app } = await fakeApp({ EXTENSIONS_DIR: extensions() });
    const res = await app.inject('/x.txt');
    expect(String(res.headers['content-security-policy'])).toContain("default-src 'self'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('AC16 without EXTENSIONS_DIR nothing changes: no snippet, /x.txt is a 404', async () => {
    const { app } = await fakeApp();
    const page = await app.inject('/rooms/r1');
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toContain('EXT-SNIPPET-1');
    expect(page.body).toContain('id="root"');
    expect((await app.inject('/x.txt')).statusCode).toBe(404);
    expect((await app.inject('/robots.txt')).body).toContain('/app-robots');
  });

  it('AC16 an EXTENSIONS_DIR with no head.html and no public/ changes nothing', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'sw-pg-ext-empty-'));
    const { app } = await fakeApp({ EXTENSIONS_DIR: empty });
    const page = await app.inject('/rooms/r1');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('id="root"');
    expect((await app.inject('/x.txt')).statusCode).toBe(404);
  });

  it('AC16 robots.txt and sitemap.xml may be replaced by an extension', async () => {
    const { app } = await fakeApp({ EXTENSIONS_DIR: extensions() });
    expect((await app.inject('/robots.txt')).body).toContain('/ext-robots');
    expect((await app.inject('/sitemap.xml')).body).toContain('ext-sitemap');
  });

  it('AC16 an extension cannot replace any other app path', async () => {
    const { app } = await fakeApp({ EXTENSIONS_DIR: extensions() });
    expect((await app.inject('/theme.js')).body).toContain('app theme');
    expect((await app.inject('/theme.js')).body).not.toContain('HIJACK');
    expect((await app.inject('/icon.svg')).body).not.toContain('HIJACK');
    expect((await app.inject('/assets/index-AbC123.js')).body).toContain('app bundle');
    expect((await app.inject('/assets/index-AbC123.js')).body).not.toContain('HIJACK');
    for (const url of ['/', '/index.html', '/welcome.html', '/rooms/r1']) {
      const res = await app.inject({ url, headers: { cookie: 'sess=owner' } });
      expect(res.body, url).not.toContain('HIJACK');
    }
    expect((await app.inject('/')).body).not.toContain('HIJACK');
    // and an API path is not shadowed either
    expect((await app.inject('/api/rooms')).statusCode).toBe(401);
  });

  it('AC16 a path that climbs out of public/ is not served', async () => {
    const dir = extensions();
    writeFileSync(join(dir, 'head.html.bak'), 'SECRET-OUTSIDE-PUBLIC');
    const { app } = await fakeApp({ EXTENSIONS_DIR: dir });
    for (const url of ['/../head.html.bak', '/%2e%2e/head.html.bak', '/..%2fhead.html.bak', '/head.html']) {
      const res = await app.inject(url);
      expect(res.body, url).not.toContain('SECRET-OUTSIDE-PUBLIC');
      expect(res.body, url).not.toContain('EXT-SNIPPET-1');
    }
  });
});

// ───────────────────────── real sign-in on a real database ─────────────────────────
describe.skipIf(!testDatabaseUrl)('sign-in through the whole app', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let issuer: TestIssuer;
  const A = '/api/account';
  const jarHeader = (jar: Map<string, string>) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const absorb = (jar: Map<string, string>, res: { cookies: { name: string; value: string; maxAge?: number }[] }) => {
    for (const c of res.cookies) {
      if (c.value === '' || c.maxAge === 0) jar.delete(c.name);
      else jar.set(c.name, c.value);
    }
  };

  beforeAll(async () => {
    db = await freshDatabase();
    issuer = await startIssuer({ user: { sub: 'u-admin', email: 'admin@example.com', email_verified: true, name: 'Admin', level: 'admin' } });
  });
  afterAll(async () => {
    await issuer?.close();
    await db?.drop();
  });

  async function realApp(extra: Record<string, string> = {}): Promise<Built> {
    const web = webDist();
    const uploads = join(web, 'uploads');
    mkdirSync(uploads);
    const env = readEnv({ ...SECRETS, SITE_URL: SITE, WEB_DIST: web, UPLOAD_ROOT: uploads, APP_VERSION: 'abc1234', TRUST_PROXY: '1', ...extra });
    const app = await wire(env, createAppAuth(env, db.pool, () => {}), createStore(db.pool), uploads);
    return { app, web, uploads };
  }
  const oidcEnv = () => ({
    AUTH_MODE: 'oidc',
    OIDC_ISSUER: issuer.url,
    OIDC_ALLOW_HTTP: '1',
    OIDC_CLIENT_ID: issuer.clientId,
    OIDC_CLIENT_SECRET: issuer.clientSecret,
    OIDC_LEVEL_CLAIM: 'level',
  });

  const tryToken = (app: FastifyInstance, token: string, ip: string, jar?: Map<string, string>) =>
    app.inject({
      method: 'POST',
      url: `${A}/sign-in/token`,
      payload: { token },
      headers: { origin: SITE, 'content-type': 'application/json', 'x-forwarded-for': ip, ...(jar ? { cookie: jarHeader(jar) } : {}) },
    });

  async function oidcSignIn(app: FastifyInstance, level: string): Promise<Map<string, string>> {
    issuer.setUser({ sub: `u-${level}`, email: `${level}@example.com`, level });
    const jar = new Map<string, string>();
    const start = await app.inject({ method: 'GET', url: `${A}/sign-in/oidc?rd=/` });
    absorb(jar, start);
    const provider = await fetch(new URL(String(start.headers.location)), { redirect: 'manual' });
    const back = new URL(provider.headers.get('location')!);
    const callback = await app.inject({ method: 'GET', url: `${back.pathname}${back.search}`, headers: { cookie: jarHeader(jar) } });
    absorb(jar, callback);
    return jar;
  }

  // ─────────────── AC6 ───────────────
  describe('AC6 token sign-in', () => {
    it('AC6 a wrong token answers 401 WRONG_TOKEN and sets no session', async () => {
      const { app } = await realApp();
      const res = await tryToken(app, 'definitely-wrong', '10.6.0.1');
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('WRONG_TOKEN');
      expect(res.cookies.filter((c) => c.value !== '')).toEqual([]);
    });

    it('AC6 the 6th wrong try within a minute from one address answers 429; the first five answer 401', async () => {
      const { app } = await realApp();
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await tryToken(app, `wrong-${i}`, '10.6.0.2')).statusCode);
      expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
    });

    it('AC6 the limit is per address: another address still gets 401 for a wrong try and 200 for the right token', async () => {
      const { app } = await realApp();
      for (let i = 0; i < 6; i++) await tryToken(app, `wrong-${i}`, '10.6.0.3');
      expect((await tryToken(app, 'wrong-again', '10.6.0.4')).statusCode).toBe(401);
      expect((await tryToken(app, SECRETS.ADMIN_TOKEN, '10.6.0.5')).statusCode).toBe(200);
    });

    it('AC6 a blocked address cannot sign in even with the right token (no session is set)', async () => {
      const { app } = await realApp();
      for (let i = 0; i < 6; i++) await tryToken(app, `wrong-${i}`, '10.6.0.6');
      const res = await tryToken(app, SECRETS.ADMIN_TOKEN, '10.6.0.6');
      expect(res.statusCode).toBe(429);
      expect(res.cookies.filter((c) => c.value !== '')).toEqual([]);
    });

    it('AC6 the right token sets a session and /api/account/me shows the admin', async () => {
      const { app } = await realApp();
      const anon = await app.inject(`${A}/me`);
      expect(anon.statusCode).toBe(200);
      expect(anon.json().me).toBeNull();

      const jar = new Map<string, string>();
      const res = await tryToken(app, SECRETS.ADMIN_TOKEN, '10.6.0.7');
      expect(res.statusCode).toBe(200);
      absorb(jar, res);
      expect(jar.size).toBeGreaterThan(0);
      const me = await app.inject({ url: `${A}/me`, headers: { cookie: jarHeader(jar) } });
      expect(me.statusCode).toBe(200);
      expect(me.json().me).toMatchObject({ admin: true });
      // and the session opens the API
      expect((await app.inject({ url: '/api/rooms', headers: { cookie: jarHeader(jar) } })).statusCode).toBe(200);
    });
  });

  // ─────────────── AC9 subset ───────────────
  describe('AC9 without a session', () => {
    it('AC9 /api/rooms, /api/library, /api/upload and /api/admin answer 401', async () => {
      const { app } = await realApp({ LIBRARY_ROOT: mkdtempSync(join(tmpdir(), 'sw-pg-lib-')) });
      const json = { origin: SITE, 'content-type': 'application/json' };
      expect((await app.inject('/api/rooms')).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/api/rooms', headers: json, payload: {} })).statusCode).toBe(401);
      expect((await app.inject('/api/library')).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/api/upload', headers: { origin: SITE, 'content-type': 'video/mp4' }, payload: 'x' })).statusCode).toBe(401);
      expect((await app.inject('/api/admin')).statusCode).toBe(401);
    });

    it('AC9 /api/media/auth answers 401 for /media/* and /uploads/* without a session', async () => {
      const { app } = await realApp();
      for (const uri of ['/media/library/a/video.mp4', '/uploads/a.mp4']) {
        const res = await app.inject({ url: '/api/media/auth', headers: { 'x-original-uri': uri } });
        expect(res.statusCode, uri).toBe(401);
      }
    });

    it('AC9 a forged or garbage session cookie is no session', async () => {
      const { app } = await realApp();
      for (const cookie of ['syncwatch_sid=forged', '__Host-syncwatch=forged', 'syncwatch=forged']) {
        expect((await app.inject({ url: '/api/rooms', headers: { cookie } })).statusCode, cookie).toBe(401);
        expect((await app.inject({ url: '/api/library', headers: { cookie } })).statusCode, cookie).toBe(401);
      }
    });
  });

  // ─────────────── AC15 ───────────────
  describe('AC15 library', () => {
    it('AC15 LIBRARY_ROOT empty: /api/library is 404 even for the admin', async () => {
      const { app } = await realApp({ LIBRARY_ROOT: '' });
      const jar = new Map<string, string>();
      absorb(jar, await tryToken(app, SECRETS.ADMIN_TOKEN, '10.15.0.1'));
      expect((await app.inject({ url: '/api/account/me', headers: { cookie: jarHeader(jar) } })).json().me).toMatchObject({ admin: true });
      expect((await app.inject({ url: '/api/library', headers: { cookie: jarHeader(jar) } })).statusCode).toBe(404);
    });

    it('AC15 LIBRARY_ROOT unset behaves as empty', async () => {
      const { app } = await realApp();
      const jar = new Map<string, string>();
      absorb(jar, await tryToken(app, SECRETS.ADMIN_TOKEN, '10.15.0.2'));
      expect((await app.inject({ url: '/api/library', headers: { cookie: jarHeader(jar) } })).statusCode).toBe(404);
    });

    it('AC15 LIBRARY_ROOT set: the admin gets 200 with a list', async () => {
      const root = mkdtempSync(join(tmpdir(), 'sw-pg-lib-'));
      const { app } = await realApp({ LIBRARY_ROOT: root });
      const jar = new Map<string, string>();
      absorb(jar, await tryToken(app, SECRETS.ADMIN_TOKEN, '10.15.0.3'));
      const res = await app.inject({ url: '/api/library', headers: { cookie: jarHeader(jar) } });
      expect(res.statusCode).toBe(200);
      expect(typeof res.json()).toBe('object');
    });

    it('AC15 LIBRARY_ROOT set: a signed-in non-admin gets 404, an admin through OIDC gets 200', async () => {
      const root = mkdtempSync(join(tmpdir(), 'sw-pg-lib-'));
      const { app } = await realApp({ ...oidcEnv(), LIBRARY_ROOT: root });
      const member = await oidcSignIn(app, 'member');
      const who = await app.inject({ url: '/api/account/me', headers: { cookie: jarHeader(member) } });
      expect(who.json().me, 'member is signed in').toMatchObject({ admin: false });
      expect((await app.inject({ url: '/api/library', headers: { cookie: jarHeader(member) } })).statusCode).toBe(404);

      const admin = await oidcSignIn(app, 'admin');
      expect((await app.inject({ url: '/api/library', headers: { cookie: jarHeader(admin) } })).statusCode).toBe(200);
    });
  });
});

// Review finding F3: the head snippet and the boot data go into the page as they are; `$` patterns of
// String.prototype.replace are not expanded.
describe('page assembly keeps `$` text literal', () => {
  it('a head.html with $& and $\' lands verbatim, once, before </head>', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-pg-dollar-'));
    const snippet = "<script>window.x = '$&|$`|$\\'|$$';</script>";
    writeFileSync(join(dir, 'head.html'), snippet);
    const { app } = await fakeApp({ EXTENSIONS_DIR: dir });
    const page = await app.inject({ url: '/rooms/r1', headers: { cookie: 'sess=owner' } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(snippet);
    expect(page.body.split('</head>').length - 1).toBe(1);
    expect(page.body.indexOf(snippet)).toBeLessThan(page.body.indexOf('</head>'));
  });
});

describe('the Origin check on state-changing /api routes', () => {
  it('refuses a cross-origin POST whose path is percent-encoded (the router decodes /%61pi to /api)', async () => {
    const { app } = await fakeApp();
    for (const url of ['/api/rooms', '/%61pi/rooms', '/%61%70%69/rooms']) {
      const res = await app.inject({ method: 'POST', url, headers: { origin: 'https://evil.test', cookie: 'sess=owner', 'content-type': 'application/json' }, payload: {} });
      expect(res.statusCode, url).toBe(403);
      expect(res.json().detail.code, url).toBe('origin');
    }
  });

  it('refuses a percent-encoded DELETE without the app origin', async () => {
    const { app } = await fakeApp();
    const res = await app.inject({ method: 'DELETE', url: '/%61pi/admin/rooms/r1', headers: { cookie: 'sess=owner' } });
    expect(res.statusCode).toBe(403);
  });
});
