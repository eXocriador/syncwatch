import { access, constants, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { AppAuth, Principal } from './auth.js';
import type { SignInInfo } from './auth/index.js';
import type { Env } from './env.js';
import { readExtensions } from './extensions.js';
import { guestPresenceId, guestSecretFrom, resolveGuest, type GuestPrincipal } from './guest.js';
import { createHealth } from './lib/health.js';
import { trustProxyOption } from './lib/proxy.js';
import { securityHeaders } from './security-headers.js';
import type { Store } from './store.js';

export interface Boot {
  me: Pick<Principal, 'id' | 'name' | 'email' | 'level' | 'admin' | 'library'> | null;
  guest: { id: string; name: string; roomId: string } | null;
  // 'unavailable': the provider has not confirmed the session for 12 h; the page says so instead of a sign-in loop.
  signIn: 'ok' | 'unavailable';
  /** Which sign-in form to draw. */
  auth: SignInInfo;
}

export interface BuildServerOptions {
  env: Env;
  auth: AppAuth;
  store: Store;
  guestCookie: string;
  reportError: (error: unknown, context: Record<string, unknown>) => void;
}

async function send(reply: FastifyReply, response: Response): Promise<FastifyReply> {
  for (const [name, value] of response.headers) reply.header(name, value);
  return reply.code(response.status).send(await response.json());
}

// A data block, not a script: CSP does not run it, the SPA reads it synchronously before its first frame.
export function bootTag(boot: Boot): string {
  const json = JSON.stringify(boot).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `<script type="application/json" id="boot">${json}</script>`;
}

const escapeAttr = (value: string) => value.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The landing names this instance's origin (canonical, preview card) and, when one is set, its privacy page. */
export function landingHtml(page: string, env: Pick<Env, 'siteUrl' | 'privacyUrl'>): string {
  const privacy = env.privacyUrl ? `<a href="${escapeAttr(env.privacyUrl)}" class="transition-colors hover:text-fg">Privacy</a>` : '';
  return page.replaceAll('__SITE_URL__', escapeAttr(env.siteUrl)).replace(/<!-- privacy:[^>]*-->/, privacy);
}

export function buildServer(options: BuildServerOptions): FastifyInstance {
  const { env, auth, store } = options;
  const app = Fastify({
    // Off: request lines would carry invite tokens (/join/<token>); errors go through reportError.
    logger: false,
    trustProxy: trustProxyOption(env.trustProxy),
    bodyLimit: 64 * 1024,
  });

  const headers = securityHeaders(env);
  app.addHook('onRequest', async (_request, reply) => {
    void reply.headers(headers);
  });
  const extensions = readExtensions(env.extensionsDir, env.webDist);

  const siteOrigin = new URL(env.siteUrl).origin;
  // A cross-site form or fetch never carries our Origin; the login's own routes check it themselves.
  // Judged by the route that matched, not the raw URL: the router decodes `/%61pi/rooms` to `/api/rooms`.
  app.addHook('onRequest', async (request, reply) => {
    const path = request.routeOptions.url ?? request.url;
    if (request.method === 'GET' || request.method === 'HEAD' || !path.startsWith('/api/') || path.startsWith('/api/account/')) return;
    if (request.headers.origin !== siteOrigin) return reply.code(403).send({ detail: { code: 'origin', params: {}, source: 'syncwatch' } });
  });

  const health = createHealth({
    version: env.version,
    checks: {
      db: () => store.ping(),
      uploads: () => access(env.uploadRoot, constants.W_OK).then(() => true),
      library: () => (env.libraryRoot ? access(env.libraryRoot, constants.R_OK).then(() => true) : 'skip'),
      ...auth.checks,
    },
    // The library is reported, not required: rooms, chat, links and uploads all work without it. `signin` exists
    // in oidc mode only (the provider's discovery).
    required: ['db', 'uploads', ...('signin' in auth.checks ? ['signin'] : [])],
  });
  app.get('/health/live', async (_request, reply) => send(reply, health.live()));
  app.get('/health/ready', async (_request, reply) => send(reply, await health.ready()));

  void app.register(auth.fastifyPlugin as never);

  const guestOf = (request: FastifyRequest) => resolveGuest(store.guests, guestSecretFrom(request.headers.cookie, options.guestCookie));
  const publicMe = (p: Principal | null) =>
    p ? { id: p.id, name: p.name, email: p.email, level: p.level, admin: p.admin, library: p.library } : null;
  const publicGuest = (g: GuestPrincipal | null) => (g ? { id: guestPresenceId(g.id), name: g.name, roomId: g.roomId } : null);

  async function bootOf(request: FastifyRequest): Promise<Boot> {
    const { principal: me, signIn } = await auth.resolve(request.headers);
    return { me: publicMe(me), guest: me ? null : publicGuest(await guestOf(request)), signIn, auth: auth.info };
  }

  app.get('/api/account/me', async (request) => bootOf(request));

  const dist = env.webDist;
  const page = (name: string) => readFile(join(dist, name), 'utf8');
  const hasWeb = !!dist && existsSync(join(dist, 'index.html'));
  // Read once in prod; on every request in dev, where Vite rebuilds them.
  const cache = new Map<string, Promise<string>>();
  const html = (name: string) => {
    if (!env.production) return page(name);
    if (!cache.has(name)) cache.set(name, page(name));
    return cache.get(name)!;
  };

  async function spa(request: FastifyRequest, reply: FastifyReply, status = 200) {
    const boot = await bootOf(request);
    // A visitor with neither a session nor a guest seat gets the static landing at `/`, real HTML for search and previews.
    // `/` is the landing or the app depending on the cookie: never cached, or the browser shows the landing after sign-in.
    if (request.url.split('?')[0] === '/' && !boot.me && !boot.guest) return landing(reply, 'no-store');
    const index = await html('index.html');
    reply.code(status).header('cache-control', 'no-store').type('text/html; charset=utf-8');
    // A function, not a string: a replacement string would expand `$&`, `$'` and friends from a guest's name or head.html.
    return reply.send(index.replace('</head>', () => `${extensions.head}${bootTag(boot)}</head>`));
  }

  async function landing(reply: FastifyReply, cache = 'public, max-age=300') {
    reply.header('cache-control', cache).type('text/html; charset=utf-8');
    return reply.send(landingHtml(await html('welcome.html'), env));
  }

  if (hasWeb) {
    void app.register(fastifyStatic, {
      root: dist,
      // Per request, not a route per file at boot: an extension file below may then take a path the SPA also has.
      // A missing file falls through to the not-found handler (the SPA's pages).
      wildcard: true,
      index: false,
      // Vite names every file under assets/ by its content hash, so a change is a new name; anything else revalidates.
      // Media (/media, /uploads) is served by its own routes with its own caching, never through here.
      setHeaders: (res, path) => {
        const hashed = relative(resolve(dist), path).split(sep)[0] === 'assets';
        void res.header('cache-control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    app.get('/', spa);
    app.get('/welcome', async (_request, reply) => landing(reply));
    // Browsers and checkers still ask for /favicon.ico; the answer is the icon itself, never the shell.
    if (existsSync(join(dist, 'icon.svg'))) app.get('/favicon.ico', async (_request, reply) => reply.sendFile('icon.svg'));
  }

  // EXTENSIONS_DIR/public: files at the site root, beside the SPA's own (extensions.ts says which may override).
  for (const [path, file] of extensions.files) {
    app.get(path, async (_request, reply) => reply.header('cache-control', 'no-cache').sendFile(file.name, file.root, { dotfiles: 'allow' }));
  }
  if (extensions.files.size && !hasWeb) void app.register(fastifyStatic, { root: env.extensionsDir!, serve: false });

  // The paths the SPA draws (router.tsx `load`); any other page path gets the shell with a real 404, and the client
  // draws its not-found screen.
  const PAGES = /^\/(login|profile|admin|(rooms|join|watch)\/[^/]+(\/unlock)?)\/?$/;
  app.setNotFoundHandler(async (request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    const asPage = (request.method === 'GET' || request.method === 'HEAD') && !/^\/(api|health)(\/|$)/.test(path) && !/\.[a-z0-9]+$/i.test(path);
    if (asPage && hasWeb) return spa(request, reply, PAGES.test(path) ? 200 : 404);
    return reply.code(404).send({ detail: { code: 'not-found', params: {}, source: 'syncwatch' } });
  });

  app.setErrorHandler(async (error, request, reply) => {
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) options.reportError(error, { event: 'http', route: request.routeOptions.url ?? 'unknown' });
    return reply.code(status).send({ detail: { code: status >= 500 ? 'server' : 'bad-request', params: {}, source: 'syncwatch' } });
  });

  return app;
}
