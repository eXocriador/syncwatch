import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AppAuth, Principal } from './auth.js';
import { readEnv } from './env.js';
import { guestCookieName, hashSecret } from './guest.js';
import { registerRoutes } from './routes.js';
import { bootTag, buildServer } from './server.js';
import type { Live } from './socket.js';
import type { Store } from './store.js';
import { memoryGuestStore } from './testing/guests.js';

// The real server and routes; what needs Postgres or a login is swapped: a cookie `sess=<id>` is that person.
const SITE = 'https://watch.test';
const SECRETS = { SESSION_SECRET: 'sk'.repeat(20), ADMIN_TOKEN: 'at'.repeat(20) };
const GUEST = guestCookieName(true);
const people: Record<string, Principal> = {
  owner: { sessionId: 's1', userId: 'owner', sub: 'sub-owner', id: 'owner', name: 'Owner', email: 'owner@example.com', level: 'owner', admin: true, library: true },
  ann: { sessionId: 's2', userId: 'ann', sub: 'sub-ann', id: 'ann', name: 'Ann', email: 'ann@example.com', level: 'member', admin: false, library: false },
};
const rooms = new Map<string, { videoUrl: string | null; members: string[] }>([
  ['r1', { videoUrl: '/media/library/night-train/video.mp4', members: ['owner', 'ann'] }],
  ['r2', { videoUrl: '/media/library/other/video.mp4', members: ['owner'] }],
]);
const guests = memoryGuestStore();
const used: Record<string, number> = {};
const recorded: string[] = [];
let app: FastifyInstance;
let guestSecret = '';

function cookie(id: string | null, guest?: string) {
  return [id ? `sess=${id}` : '', guest ? `${GUEST}=${guest}` : ''].filter(Boolean).join('; ');
}

const who = (h: Record<string, string | undefined>) => people[/sess=(\w+)/.exec(h.cookie ?? '')?.[1] ?? ''] ?? null;

beforeAll(async () => {
  const web = mkdtempSync(join(tmpdir(), 'sw-web-'));
  writeFileSync(join(web, 'index.html'), '<html><head><title>x</title></head><body><div id="root"></div></body></html>');
  writeFileSync(join(web, 'welcome.html'), '<html><body><h1>Watch together, in sync.</h1></body></html>');
  writeFileSync(join(web, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(web, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  writeFileSync(join(web, 'theme.js'), '');
  mkdirSync(join(web, 'assets'));
  writeFileSync(join(web, 'assets', 'index-AbC123.js'), '');
  const uploads = join(web, 'uploads');
  mkdirSync(uploads);
  const env = readEnv({ ...SECRETS, SITE_URL: SITE, WEB_DIST: web, UPLOAD_ROOT: uploads, LIBRARY_ROOT: web, APP_VERSION: 'abc1234' });

  const auth = {
    fastifyPlugin: async () => {},
    getPrincipal: async (h: Record<string, string | undefined>) => who(h),
    resolve: async (h: Record<string, string | undefined>) => ({ principal: who(h), signIn: 'ok' }),
    info: { mode: 'token' },
    checks: {},
  } as unknown as AppAuth;
  const store = {
    guests: guests.store,
    ping: async () => true,
    uploadUsage: async (id: string) => used[id] ?? 0,
    recordUpload: async (name: string) => void recorded.push(name),
    roomBasics: async (id: string) => (rooms.has(id) ? { id, name: id, videoUrl: rooms.get(id)!.videoUrl, position: 0, owner: 'Owner', hasPassword: false } : null),
    memberVideos: async (userId: string) => [...rooms].filter(([, r]) => r.members.includes(userId)).map(([id, r]) => ({ id, videoUrl: r.videoUrl })),
  } as unknown as Store;
  const live = { liveRooms: () => [], endGuests: () => {} } as unknown as Live;

  app = buildServer({ env, auth, store, guestCookie: GUEST, reportError: () => {} });
  registerRoutes(app, {
    auth,
    store,
    live,
    siteHost: env.siteHost,
    guestCookie: GUEST,
    secureCookie: true,
    uploadRoot: uploads,
    diskMinFreeBytes: 0,
    libraryRoot: web,
    reportError: () => {},
  });
  await app.ready();

  const invite = guests.addInvite('r1');
  const { createGuest } = guests.store;
  guestSecret = 'g'.repeat(24);
  await createGuest({ roomId: 'r1', inviteId: invite.id, name: 'Ola', tokenHash: hashSecret(guestSecret), expiresAt: new Date(Date.now() + 3600_000) });
});

afterAll(() => app.close());

const mediaAuth = (uri: string, cookieHeader: string) =>
  app.inject({ method: 'GET', url: '/api/media/auth', headers: { 'x-original-uri': uri, cookie: cookieHeader } });

describe('health', () => {
  it('answers JSON with the image version, outside the login', async () => {
    const res = await app.inject('/health/ready');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', version: 'abc1234' });
    expect((await app.inject('/health/live')).json()).toMatchObject({ version: 'abc1234' });
  });
});

describe('/api/media/auth for nginx', () => {
  it('nobody without a session or a guest seat: 401', async () => {
    expect((await mediaAuth('/media/library/night-train/video.mp4', '')).statusCode).toBe(401);
    expect((await mediaAuth('/uploads/a.mp4', '')).statusCode).toBe(401);
  });
  it('a library member gets any library file, never the rest of /media', async () => {
    expect((await mediaAuth('/media/library/other/video.mp4', cookie('owner'))).statusCode).toBe(204);
    expect((await mediaAuth('/media/downloads/x.mkv', cookie('owner'))).statusCode).toBe(403);
  });
  it('an account outside the library gets only what its rooms play', async () => {
    expect((await mediaAuth('/media/library/night-train/video.mp4', cookie('ann'))).statusCode).toBe(204);
    expect((await mediaAuth('/media/library/other/video.mp4', cookie('ann'))).statusCode).toBe(403);
    expect((await mediaAuth('/uploads/any.mp4', cookie('ann'))).statusCode).toBe(204);
  });
  it('a guest gets only its room video, no dot segments', async () => {
    const g = cookie(null, guestSecret);
    expect((await mediaAuth('/media/library/night-train/video.mp4', g)).statusCode).toBe(204);
    expect((await mediaAuth('/media/library/other/video.mp4', g)).statusCode).toBe(403);
    expect((await mediaAuth('/media/library/night-train/../other/video.mp4', g)).statusCode).toBe(403);
    expect((await mediaAuth('/uploads/any.mp4', g)).statusCode).toBe(403);
  });
});

describe('perimeter', () => {
  it('refuses a state change without our Origin', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/rooms', headers: { cookie: cookie('ann'), 'content-type': 'application/json' }, payload: {} });
    expect(res.statusCode).toBe(403);
    const cross = await app.inject({ method: 'POST', url: '/api/guest/leave', headers: { origin: 'https://evil.test' } });
    expect(cross.statusCode).toBe(403);
  });
  it('the library list is closed without a session', async () => {
    expect((await app.inject('/api/library')).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/library', headers: { cookie: cookie('ann') } })).statusCode).toBe(404);
  });
  it('a guest reaches only its own room', async () => {
    const g = cookie(null, guestSecret);
    expect((await app.inject({ url: '/api/watch/r1', headers: { cookie: g } })).json()).toMatchObject({ room: { id: 'r1' } });
    expect((await app.inject({ url: '/api/watch/r2', headers: { cookie: g } })).statusCode).toBe(410);
    expect((await app.inject({ url: '/api/rooms', headers: { cookie: g } })).statusCode).toBe(401);
  });
});

describe('upload', () => {
  const up = (name: string, size: number, who = 'ann') =>
    app.inject({
      method: 'POST',
      url: '/api/upload',
      headers: { cookie: cookie(who), origin: SITE, 'x-file-name': name, 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(size, 1),
    });
  it('refuses an .m3u8 playlist', async () => {
    const res = await up('list.m3u8', 10);
    expect(res.statusCode).toBe(400);
    expect(res.json().detail.code).toBe('upload-type');
  });
  it('stores an mp4 and records it for the account', async () => {
    const res = await up('a.mp4', 10);
    expect(res.statusCode).toBe(200);
    expect(recorded).toContain(res.json().url.replace('/uploads/', ''));
  });
  it('refuses a file that would cross the per-account quota, with the figures', async () => {
    used.ann = 5 * 1024 ** 3 - 5;
    const res = await up('b.mp4', 10);
    expect(res.statusCode).toBe(413);
    expect(res.json().detail).toMatchObject({ code: 'upload-quota', params: { limit: 5 * 1024 ** 3 } });
    expect((await up('c.mp4', 10, 'owner')).statusCode).toBe(200);
    used.ann = 0;
  });
});

describe('pages', () => {
  it('`/` without a session is the static landing; with one, the app with its session inside', async () => {
    const landing = await app.inject('/');
    expect(landing.body).toContain('Watch together, in sync.');
    expect(landing.headers['cache-control']).toBe('no-store');
    const signed = await app.inject({ url: '/', headers: { cookie: cookie('ann') } });
    expect(signed.body).toContain('id="root"');
    expect(signed.body).toContain('"name":"Ann"');
    expect(signed.headers['cache-control']).toBe('no-store');
    expect(signed.body).not.toContain('sessionId');
  });
  it('deep links get the app shell', async () => {
    expect((await app.inject('/rooms/r1')).body).toContain('id="root"');
    expect((await app.inject('/api/nope')).statusCode).toBe(404);
  });
  it('an unknown page is the shell with a real 404, a missing file or API path is a JSON 404', async () => {
    const missing = await app.inject('/q-zz91x');
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-type']).toMatch(/^text\/html/);
    expect(missing.body).toContain('id="root"');
    for (const url of ['/rooms', '/roomsx/r1', '/assets/old-1234.js', '/api/nope', '/health/nope']) {
      const response = await app.inject(url);
      expect(response.statusCode, url).toBe(404);
    }
    expect((await app.inject('/rooms/r1')).statusCode).toBe(200);
    expect((await app.inject('/profile')).statusCode).toBe(200);
    expect((await app.inject('/api/nope')).headers['content-type']).toMatch(/^application\/json/);
  });
  it('robots.txt is text, the favicon is an image', async () => {
    const robots = await app.inject('/robots.txt');
    expect(robots.statusCode).toBe(200);
    expect(robots.headers['content-type']).toMatch(/^text\/plain/);
    const icon = await app.inject('/favicon.ico');
    expect(icon.statusCode).toBe(200);
    expect(icon.headers['content-type']).toMatch(/^image\/svg\+xml/);
  });
  it('AC1 hashed assets are immutable for a year; other static files revalidate, a missing asset is not immutable', async () => {
    const asset = await app.inject('/assets/index-AbC123.js');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    for (const url of ['/robots.txt', '/icon.svg', '/favicon.ico', '/theme.js']) {
      const response = await app.inject(url);
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['cache-control'], url).toBe('no-cache');
    }
    const missing = await app.inject('/assets/old-1234.js');
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-type']).toMatch(/^application\/json/);
    expect(missing.json().detail.code).toBe('not-found');
    expect(String(missing.headers['cache-control'] ?? '')).not.toContain('immutable');
  });
  it('the boot block cannot close its own tag', () => {
    expect(bootTag({ me: null, guest: { id: 'g', name: '</script><b>', roomId: 'r' }, signIn: 'ok', auth: { mode: 'token' } })).not.toContain('</script><b>');
  });
});
