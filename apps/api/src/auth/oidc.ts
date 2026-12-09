import { createAccountRoute, type AccountData } from './account.js';
import { cookie, openFlow, openRefresh, pkceChallenge, random, readCookie, safePath, sameString, sealFlow, sealRefresh } from './crypto.js';
import { Unreachable, callIssuer, checkIdClaims, createKeySet, logoutSubject, verifiedPayload, type Fetch, type IdClaims } from './jwt.js';
import type { Sessions } from './sessions.js';
import type { SessionRow, Store } from './store.js';
import { isLevel, type Level } from './types.js';

// Sign-in through any OpenID Connect provider: authorization code with PKCE, state and nonce in a sealed flow cookie,
// endpoints from discovery. With a refresh token the session is re-checked every 10 minutes: a refused refresh ends
// the person's sessions, a provider that does not answer only suspends them after 12 h.

const FLOW_MS = 10 * 60_000;
const DISCOVERY_MS = 10 * 60_000;

export interface OidcOptions {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Route name: /api/account/sign-in/<name>, /api/account/callback/<name>. */
  name: string;
  scopes: string;
  /** Claim holding the level; `null`: `adminEmails` get `owner`, everyone else is refused. */
  levelClaim: string | null;
  adminEmails: string[];
  accountEvents: string | null;
  accountData: AccountData | null;
  baseUrl: string;
  cookieName: string;
  secureCookie: boolean;
  secret: string;
  store: Store;
  sessions: Sessions;
  now: () => number;
  fetch?: Fetch;
  log: { info: (m: string) => void; warn: (m: string) => void };
}

interface Discovery {
  /** The issuer exactly as the provider writes it (a trailing slash included): what `iss` claims must equal. */
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  issParam: boolean;
}

const plain = (s: string) => s.replace(/[^\x20-\x7e]/g, '').slice(0, 64) || 'error';

export function createOidc(o: OidcOptions) {
  const { issuer, store, sessions, now, log } = o;
  const fetcher = o.fetch ?? fetch;
  const origin = new URL(o.baseUrl).origin;
  const redirectUri = `${origin}/api/account/callback/${o.name}`;
  const secure = o.secureCookie;
  const flowCookie = secure ? `__Host-${o.cookieName}_flow` : `${o.cookieName}_flow`;
  const clearFlow = cookie(flowCookie, '', 0, secure);
  const admins = new Set(o.adminEmails);

  let contact: { ok: boolean; at: number } | null = null;
  let warnedAt = -Infinity;
  const onContact = (ok: boolean) => {
    contact = { ok, at: now() };
    if (!ok && now() - warnedAt > 60_000) {
      warnedAt = now();
      log.warn('oidc: provider unreachable');
    }
  };

  // ── discovery ──
  let discovered: { at: number; value: Discovery } | null = null;
  async function discovery(): Promise<Discovery> {
    if (discovered && now() - discovered.at < DISCOVERY_MS) return discovered.value;
    let answer;
    try {
      answer = await callIssuer(fetcher, `${issuer}/.well-known/openid-configuration`, {}, 3000);
    } catch (error) {
      onContact(false);
      if (discovered) return discovered.value;
      throw error;
    }
    const b = answer.body;
    const endpoint = (key: string) => {
      const value = b?.[key];
      if (typeof value !== 'string') throw new Unreachable(`discovery: no ${key}`);
      const url = new URL(value);
      if (url.protocol !== new URL(issuer).protocol) throw new Unreachable(`discovery: ${key} changes scheme`);
      return value;
    };
    if (answer.status !== 200 || typeof b?.issuer !== 'string' || b.issuer.replace(/\/+$/, '') !== issuer) {
      onContact(false);
      if (discovered) return discovered.value;
      throw new Unreachable('discovery: wrong issuer or status');
    }
    const value: Discovery = {
      issuer: b.issuer,
      authorization_endpoint: endpoint('authorization_endpoint'),
      token_endpoint: endpoint('token_endpoint'),
      jwks_uri: endpoint('jwks_uri'),
      issParam: b.authorization_response_iss_parameter_supported === true,
    };
    onContact(true);
    discovered = { at: now(), value };
    return value;
  }

  const keyFor = createKeySet(async () => (await discovery()).jwks_uri, fetcher, now, onContact);
  const basic = () => `Basic ${Buffer.from(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`).toString('base64')}`;

  async function tokenCall(form: Record<string, string>, timeoutMs: number) {
    const { token_endpoint } = await discovery();
    try {
      const answer = await callIssuer(
        fetcher,
        token_endpoint,
        {
          method: 'POST',
          headers: { authorization: basic(), 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: new URLSearchParams(form).toString(),
        },
        timeoutMs,
      );
      onContact(true);
      return answer;
    } catch (error) {
      onContact(false);
      throw error;
    }
  }

  async function idClaims(token: unknown, nonce: string | null): Promise<IdClaims | null> {
    if (typeof token !== 'string') return null;
    const payload = await verifiedPayload(token, keyFor);
    if (!payload) return null;
    const claims = checkIdClaims(payload, { issuer: (await discovery()).issuer, clientId: o.clientId, nonce, nowS: Math.floor(now() / 1000) });
    return typeof claims === 'string' ? null : claims;
  }

  /** The level these claims grant, or `null` when the person is not let in. */
  function levelFor(c: IdClaims): Level | null {
    // A missing or unknown level is a refusal, never a default: a misnamed claim must not let everyone in.
    if (o.levelClaim) {
      const level = c.raw[o.levelClaim];
      return isLevel(level) ? level : null;
    }
    return admins.has(c.email) ? 'owner' : null;
  }

  async function start(rd: unknown, errorRd: unknown, loginHint: unknown): Promise<{ url: string; cookie: string }> {
    const d = await discovery();
    const flow = { state: random(), nonce: random(), verifier: random(), rd: safePath(rd), errorRd: safePath(errorRd ?? '/login?login=failed'), exp: now() + FLOW_MS };
    const url = new URL(d.authorization_endpoint);
    const params: Record<string, string> = {
      response_type: 'code',
      client_id: o.clientId,
      redirect_uri: redirectUri,
      scope: o.scopes,
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: pkceChallenge(flow.verifier),
      code_challenge_method: 'S256',
    };
    if (typeof loginHint === 'string' && loginHint.length <= 320) params.login_hint = loginHint;
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return { url: url.toString(), cookie: cookie(flowCookie, sealFlow(o.secret, flow), FLOW_MS / 1000, secure) };
  }

  const withReason = (path: string, reason: string) => `${path}${path.includes('?') ? '&' : '?'}reason=${encodeURIComponent(reason)}`;

  async function findOrCreate(c: IdClaims): Promise<string | 'conflict'> {
    const known = await store.userBySub(c.sub);
    if (known) {
      if (!(await store.refreshUser(known, c.email, c.name))) log.warn(`oidc: address of user ${known} taken by another row, kept the old one`);
      return known;
    }
    const linked = await store.link(c.sub, c.email, c.name);
    if (linked) return linked;
    const created = (await store.create(c.sub, c.email, c.name)) ?? (await store.userBySub(c.sub));
    if (created) return created;
    log.warn(`oidc: subject not linked: its address belongs to another row`);
    return 'conflict';
  }

  async function callback(url: URL, headers: Headers, ip: string | null): Promise<{ location: string; cookies: string[] }> {
    const flow = openFlow(o.secret, readCookie(headers.get('cookie'), flowCookie), now());
    const q = url.searchParams;
    if (!flow || !sameString(q.get('state') ?? '', flow.state)) return { location: withReason('/login?login=failed', 'state'), cookies: [clearFlow] };
    const fail = (reason: string) => ({ location: withReason(flow.errorRd, reason), cookies: [clearFlow] });
    const error = q.get('error');
    let d: Discovery;
    try {
      d = await discovery();
    } catch (e) {
      if (e instanceof Unreachable) return fail('unavailable');
      throw e;
    }
    // RFC 9207: `iss` is checked when sent, and required for a code when the provider says it sends it. An error
    // redirect without `iss` passes as an error only.
    const iss = q.get('iss');
    if (iss !== null ? iss !== d.issuer : d.issParam && !error) return fail('iss');
    if (error) return fail(plain(error));
    const code = q.get('code');
    if (!code) return fail('code');
    let claims: IdClaims | null;
    let refreshToken: unknown;
    try {
      const answer = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: flow.verifier }, 5000);
      if (answer.status !== 200 || !answer.body) return fail('token');
      claims = await idClaims(answer.body.id_token, flow.nonce);
      refreshToken = answer.body.refresh_token;
    } catch (e) {
      if (e instanceof Unreachable) return fail('unavailable');
      throw e;
    }
    if (!claims) return fail('token');
    const level = levelFor(claims);
    if (!level) return fail('no_access');
    const userId = await findOrCreate(claims);
    if (userId === 'conflict') return fail('conflict');
    const refresh = typeof refreshToken === 'string' && refreshToken ? refreshToken : null;
    const session = await sessions.open(headers, ip, { userId, level, refresh: (id) => (refresh ? sealRefresh(o.secret, id, refresh) : null) });
    return { location: flow.rd, cookies: [clearFlow, session] };
  }

  /** A due session: one refresh. `null` when the provider's verdict ended it. */
  async function recheck(row: SessionRow, sealed: Buffer, at: Date): Promise<SessionRow | null> {
    const refreshToken = openRefresh(o.secret, row.id, sealed);
    if (!refreshToken) {
      await store.deleteSession(row.id);
      return null;
    }
    let answer;
    try {
      answer = await tokenCall({ grant_type: 'refresh_token', refresh_token: refreshToken }, 3000);
    } catch (e) {
      if (e instanceof Unreachable) return row;
      throw e;
    }
    if (answer.status === 400 && answer.body?.error === 'invalid_grant') {
      await store.deleteUser(row.userId);
      log.info(`oidc: provider refused user ${row.userId}, sessions ended`);
      return null;
    }
    // Rotation is optional (RFC 6749 §6): without a new refresh token the old one stays.
    const next = typeof answer.body?.refresh_token === 'string' && answer.body.refresh_token ? answer.body.refresh_token : refreshToken;
    if (answer.status !== 200) return row;
    const sealedNext = sealRefresh(o.secret, row.id, next);
    let claims: IdClaims | null;
    try {
      claims = await idClaims(answer.body?.id_token, null);
    } catch (e) {
      if (!(e instanceof Unreachable)) throw e;
      await store.rotated(row.id, sealedNext);
      return row;
    }
    // A refresh without an ID token confirms the person and keeps the level.
    if (answer.body?.id_token === undefined) {
      await store.checked(row.id, sealedNext, row.level, at);
      return { ...row, checkedAt: at };
    }
    const level = claims && claims.sub === row.sub ? levelFor(claims) : null;
    if (!claims || !level) {
      await store.deleteUser(row.userId);
      log.warn(`oidc: refreshed ID token for user ${row.userId} refused, sessions ended`);
      return null;
    }
    await store.checked(row.id, sealedNext, level, at);
    await store.refreshUser(row.userId, claims.email, claims.name);
    return { ...row, level, email: claims.email, name: claims.name ?? row.name, checkedAt: at };
  }

  async function backchannel(token: string): Promise<boolean> {
    let payload: Record<string, unknown> | null;
    let iss: string;
    try {
      payload = await verifiedPayload(token, keyFor);
      iss = (await discovery()).issuer;
    } catch {
      return false;
    }
    const sub = payload && logoutSubject(payload, { issuer: iss, clientId: o.clientId, nowS: Math.floor(now() / 1000) });
    if (!sub) return false;
    await store.deleteSub(sub);
    return true;
  }

  const account =
    o.accountEvents && o.accountData
      ? createAccountRoute({
          issuer: async () => (await discovery()).issuer,
          clientId: o.clientId,
          eventPrefix: o.accountEvents,
          data: o.accountData,
          keyFor,
          now,
          warn: (m) => log.warn(m),
          userBySub: (sub) => store.userBySub(sub),
          endSessions: (sub) => store.deleteSub(sub),
        })
      : null;

  // ── /health/ready: does the provider accept this client? A bogus refresh token must be refused as a grant
  // (400), never as a client (401 invalid_client: wrong secret).
  let probe: { at: number; state: 'ok' | 'fail' | 'skip'; running: Promise<void> | null } = { at: -Infinity, state: 'skip', running: null };
  async function runProbe() {
    try {
      const t = await tokenCall({ grant_type: 'refresh_token', refresh_token: 'probe' }, 3000);
      const ok = t.status === 400 && t.body?.error !== 'invalid_client';
      if (!ok) log.warn('oidc: the provider does not accept this client (id or secret)');
      probe = { at: now(), state: ok ? 'ok' : 'fail', running: null };
    } catch {
      // Verdict unknown while the provider is away: keep the last one, ask again in 30 s.
      probe = { at: now() - 270_000, state: probe.state, running: null };
    }
  }
  async function probed() {
    if (now() - probe.at < 300_000) return;
    probe.running ??= runProbe();
    await probe.running;
  }

  return {
    name: o.name,
    start,
    callback,
    recheck,
    backchannel,
    account,
    checks: {
      signin: async () => {
        await probed();
        return probe.state;
      },
      provider: async () => {
        await probed();
        return contact?.ok ? ('ok' as const) : ('fail' as const);
      },
    },
  };
}

export type Oidc = ReturnType<typeof createOidc>;
