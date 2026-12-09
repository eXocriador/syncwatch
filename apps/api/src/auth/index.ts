import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { AuthConfig } from '../env.js';
import type { AccountData } from './account.js';
import { sha256hex } from './crypto.js';
import { createOidc, type Oidc } from './oidc.js';
import { createSessions } from './sessions.js';
import { sqlStore } from './store.js';
import { createTokenSignIn, type TokenSignIn } from './token.js';
import type { Principal, SignInState } from './types.js';

export { isAdmin, type Principal } from './types.js';

// Sign-in to this service. Routes under /api/account:
//   both modes   GET /me (server.ts), POST /sign-out, GET /list-sessions, POST /revoke-session, POST /revoke-other-sessions
//   token        POST /sign-in/token {token}
//   oidc         GET /sign-in/<name>?rd=, GET /callback/<name>, POST /<name>/logout (back-channel),
//                POST /<name>/erase and /<name>/export (when OIDC_ACCOUNT_EVENTS is set)

export interface AuthOptions {
  config: AuthConfig;
  pool: Pick<Pool, 'query'>;
  baseUrl: string;
  secret: string;
  secureCookie: boolean;
  sessionDays: number;
  cookieName: string;
  accountData?: AccountData;
  now?: () => number;
  fetch?: typeof fetch;
  log: (event: string, fields: Record<string, unknown>) => void;
}

/** What the sign-in screen needs: which form to draw. */
export type SignInInfo = { mode: 'token' } | { mode: 'oidc'; label: string; start: string };

export interface AppAuth {
  info: SignInInfo;
  resolve(headers: FastifyRequest['headers'] | Headers): Promise<{ principal: Principal | null; signIn: SignInState }>;
  getPrincipal(headers: FastifyRequest['headers'] | Headers): Promise<Principal | null>;
  fastifyPlugin: (app: FastifyInstance) => Promise<void>;
  checks: Record<string, () => Promise<'ok' | 'fail' | 'skip'>>;
}

export function toHeaders(source: FastifyRequest['headers'] | Headers): Headers {
  if (source instanceof Headers) return source;
  const headers = new Headers();
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(name === 'cookie' ? '; ' : ', ') : value);
  }
  return headers;
}

const BASE = '/api/account';

export function createAuth(o: AuthOptions): AppAuth {
  const now = o.now ?? Date.now;
  const store = sqlStore(o.pool);
  const say = { info: (message: string) => o.log('signin', { message }), warn: (message: string) => o.log('signin_warn', { message }) };
  const config = o.config;
  // The re-check is the OIDC client's; it is wired after both exist.
  let oidc: Oidc | null = null;
  const sessions = createSessions({
    store,
    cookieName: o.cookieName,
    secureCookie: o.secureCookie,
    sessionDays: o.sessionDays,
    now,
    secret: o.secret,
    marker: config.mode === 'token' ? `token:${sha256hex(config.token)}` : 'oidc',
    ...(config.mode === 'oidc' ? { recheck: (row, sealed, at) => oidc!.recheck(row, sealed, at) } : {}),
  });
  let token: TokenSignIn | null = null;
  if (config.mode === 'oidc') {
    oidc = createOidc({
      issuer: config.issuer,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      name: config.name,
      scopes: config.scopes,
      levelClaim: config.levelClaim,
      adminEmails: config.adminEmails,
      accountEvents: config.accountEvents,
      accountData: o.accountData ?? null,
      baseUrl: o.baseUrl,
      cookieName: o.cookieName,
      secureCookie: o.secureCookie,
      secret: o.secret,
      store,
      sessions,
      now,
      ...(o.fetch ? { fetch: o.fetch } : {}),
      log: say,
    });
  } else {
    token = createTokenSignIn({ token: config.token, email: config.email, store, sessions, now });
  }

  const origin = new URL(o.baseUrl).origin;
  const refused = (reply: FastifyReply, status: number, code: string) => reply.code(status).header('cache-control', 'no-store').send({ code, message: code });
  /** Same-origin JSON only: the CSRF rule for every browser POST here. */
  const sameOriginJson = (request: FastifyRequest) =>
    request.headers.origin === origin && (request.headers['content-type'] ?? '').includes('application/json');
  const bodyOf = (request: FastifyRequest): Record<string, unknown> => {
    const raw = typeof request.body === 'string' ? request.body : '';
    if (request.headers['content-type']?.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(raw));
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const redirect = (reply: FastifyReply, location: string, cookies: string[]) => {
    for (const c of cookies) void reply.header('set-cookie', c);
    return reply.code(302).header('cache-control', 'no-store').header('location', location).send();
  };

  async function plugin(app: FastifyInstance) {
    // Encapsulated: the string body parsers apply to these routes only.
    const raw = (_r: FastifyRequest, body: string, done: (e: Error | null, b?: unknown) => void) => done(null, body);
    app.addContentTypeParser('application/json', { parseAs: 'string' }, raw);
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, raw);
    app.addHook('onSend', async (_request, reply, payload) => {
      void reply.header('cache-control', 'no-store');
      return payload;
    });

    app.post(`${BASE}/sign-out`, async (request, reply) => {
      if (!sameOriginJson(request)) return refused(reply, 403, 'INVALID_ORIGIN');
      const hash = sessions.tokenHashOf(toHeaders(request.headers));
      if (hash) await store.deleteByHash(hash);
      return reply.header('set-cookie', sessions.clear).send({ success: true });
    });

    const signedIn = async (request: FastifyRequest, reply: FastifyReply) => {
      const { row, signIn } = await sessions.session(toHeaders(request.headers));
      if (!row) {
        void refused(reply, 401, signIn === 'unavailable' ? 'signin_unavailable' : 'UNAUTHORIZED');
        return null;
      }
      return row;
    };
    app.get(`${BASE}/list-sessions`, async (request, reply) => {
      const row = await signedIn(request, reply);
      if (!row) return reply;
      const list = await store.devices(row.userId, new Date(now()));
      return {
        sessions: list.map((d) => ({ id: d.id, ip: d.ip, userAgent: d.userAgent, createdAt: d.createdAt.toISOString(), expiresAt: d.expiresAt.toISOString(), current: d.id === row.id })),
      };
    });
    app.post(`${BASE}/revoke-session`, async (request, reply) => {
      if (!sameOriginJson(request)) return refused(reply, 403, 'INVALID_ORIGIN');
      const row = await signedIn(request, reply);
      if (!row) return reply;
      const id = bodyOf(request).id;
      if (typeof id !== 'string' || !id) return refused(reply, 400, 'BAD_REQUEST');
      return (await store.deleteOne(row.userId, id)) ? { status: true } : refused(reply, 404, 'NOT_FOUND');
    });
    app.post(`${BASE}/revoke-other-sessions`, async (request, reply) => {
      if (!sameOriginJson(request)) return refused(reply, 403, 'INVALID_ORIGIN');
      const row = await signedIn(request, reply);
      if (!row) return reply;
      await store.deleteOthers(row.userId, row.id);
      return { status: true };
    });

    if (token) {
      const t = token;
      app.post(`${BASE}/sign-in/token`, async (request, reply) => {
        if (!sameOriginJson(request)) return refused(reply, 403, 'INVALID_ORIGIN');
        const result = await t.signIn(toHeaders(request.headers), request.ip, bodyOf(request).token);
        if (result.outcome === 'limited') return refused(reply, 429, 'TOO_MANY_TRIES');
        if (result.outcome === 'wrong') return refused(reply, 401, 'WRONG_TOKEN');
        return reply.header('set-cookie', result.cookie).send({ success: true });
      });
    }

    if (oidc) {
      const c = oidc;
      app.get(`${BASE}/sign-in/${c.name}`, async (request, reply) => {
        const q = request.query as Record<string, unknown>;
        try {
          const s = await c.start(q.rd, q.error_rd, q.login_hint);
          return redirect(reply, s.url, [s.cookie]);
        } catch {
          return redirect(reply, '/login?login=failed&reason=unavailable', []);
        }
      });
      app.get(`${BASE}/callback/${c.name}`, async (request, reply) => {
        const outcome = await c.callback(new URL(request.url, origin), toHeaders(request.headers), request.ip);
        return redirect(reply, outcome.location, outcome.cookies);
      });
      app.post(`${BASE}/${c.name}/logout`, async (request, reply) => {
        const t = bodyOf(request).logout_token;
        const ok = typeof t === 'string' && t ? await c.backchannel(t) : false;
        return reply.code(ok ? 200 : 400).send(ok ? {} : { error: 'invalid_request' });
      });
      for (const kind of ['erase', 'export'] as const) {
        app.post(`${BASE}/${c.name}/${kind}`, async (request, reply) => {
          if (!c.account) return refused(reply, 404, 'NOT_FOUND');
          const t = bodyOf(request).account_token;
          const { status, text } = await c.account(kind, typeof t === 'string' ? t : null);
          return reply.code(status).type('application/json').send(text);
        });
      }
    }
  }

  return {
    info: config.mode === 'oidc' ? { mode: 'oidc', label: config.label, start: `${BASE}/sign-in/${config.name}` } : { mode: 'token' },
    resolve: (headers) => sessions.resolve(toHeaders(headers)),
    getPrincipal: async (headers) => (await sessions.resolve(toHeaders(headers))).principal,
    fastifyPlugin: plugin,
    checks: oidc ? oidc.checks : {},
  };
}
