import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

// A small in-process OpenID Connect provider for tests (auth tests, robot and e2e smoke tests). It listens on
// 127.0.0.1 on a random port, signs ID tokens with Ed25519 (alg EdDSA) or RS256, and does only what a relying party
// needs: discovery, JWKS, authorize (redirects straight back with a code for the configured user), token
// (authorization_code with a PKCE check, refresh_token), and signed back-channel logout tokens.
// Config points at it with `issuer: issuer.url` and `allowHttp: true`.

export interface IssuerUser {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  /** Any other claims put into the ID token, e.g. { level: 'admin' }. */
  [claim: string]: unknown;
}

export interface IssuerOptions {
  alg?: 'EdDSA' | 'RS256';
  clientId?: string;
  clientSecret?: string;
  user?: IssuerUser;
  /** Add `iss` to the authorization response (RFC 9207). Default true. */
  sendIss?: boolean;
  /** Return a refresh token from the token endpoint. Default true. */
  refreshTokens?: boolean;
  kid?: string;
}

export interface IssuerRequest {
  path: string;
  method: string;
  params: Record<string, string>;
}

export interface TestIssuer {
  /** Issuer URL, no trailing slash, e.g. http://127.0.0.1:41233 */
  url: string;
  clientId: string;
  clientSecret: string;
  /** Who the next authorization signs in as, and who a refresh describes. Partial update; claims merge. */
  setUser(user: Partial<IssuerUser>): void;
  /** Claims forced into the next ID tokens (authorization_code and refresh), e.g. { aud: 'other' }, { iss: ... }. */
  overrideClaims(claims: Record<string, unknown> | null): void;
  /** Sign the next ID tokens with a key that is not in the JWKS but keeps the advertised kid. */
  signWithUnknownKey(on: boolean): void;
  /** Answer the next refresh_token grants with invalid_grant. */
  failRefresh(on: boolean): void;
  /** Answer the next authorization_code grants with invalid_grant. */
  failCodeExchange(on: boolean): void;
  /** Sign an OIDC back-channel logout token for this issuer and client. */
  signLogoutToken(claims?: { sub?: string; sid?: string; iss?: string; aud?: string; withNonce?: boolean; event?: boolean }): string;
  /** Sign any ID-token-shaped JWT (with the real key); `typ` defaults to JWT. */
  signJwt(claims: Record<string, unknown>, typ?: string): string;
  /** Every request the provider got, in order. */
  requests: IssuerRequest[];
  close(): Promise<void>;
}

const b64u = (input: Buffer | string) => Buffer.from(input).toString('base64url');

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (c: Buffer) => chunks.push(c));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

export async function startIssuer(options: IssuerOptions = {}): Promise<TestIssuer> {
  const alg = options.alg ?? 'EdDSA';
  const kid = options.kid ?? 'test-key-1';
  const clientId = options.clientId ?? 'syncwatch-test-client';
  const clientSecret = options.clientSecret ?? 'client-secret-for-tests';
  const sendIss = options.sendIss ?? true;
  const refreshTokens = options.refreshTokens ?? true;

  const generate = (): { privateKey: KeyObject; publicKey: KeyObject } =>
    alg === 'RS256' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ed25519');
  const keys = generate();
  const strangerKeys = generate();
  const jwk = { ...(keys.publicKey.export({ format: 'jwk' }) as Record<string, string>), kid, use: 'sig', alg };

  let user: IssuerUser = options.user ?? { sub: 'user-1', email: 'person@example.com', email_verified: true, name: 'Test Person' };
  let overrides: Record<string, unknown> | null = null;
  let unknownKey = false;
  let refreshFails = false;
  let codeFails = false;
  const requests: IssuerRequest[] = [];
  const codes = new Map<string, { challenge: string; nonce: string; redirectUri: string; user: IssuerUser }>();
  const refreshes = new Map<string, { user: IssuerUser }>();

  let url = '';

  const signWith = (claims: Record<string, unknown>, stranger: boolean, typ = 'JWT'): string => {
    const header = b64u(JSON.stringify({ alg, typ, kid }));
    const payload = b64u(JSON.stringify(claims));
    const data = Buffer.from(`${header}.${payload}`);
    const key = (stranger ? strangerKeys : keys).privateKey;
    const signature = alg === 'RS256' ? sign('sha256', data, key) : sign(null, data, key);
    return `${header}.${payload}.${b64u(signature)}`;
  };

  const idToken = (subject: IssuerUser, nonce: string | null): string => {
    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
      iss: url,
      aud: clientId,
      iat: now,
      exp: now + 3600,
      ...subject,
      ...(nonce ? { nonce } : {}),
      ...(overrides ?? {}),
    };
    return signWith(claims, unknownKey);
  };

  const server: Server = createServer(async (request, response) => {
    const target = new URL(request.url ?? '/', 'http://127.0.0.1');
    const path = target.pathname;
    const params: Record<string, string> = Object.fromEntries(target.searchParams);
    if (request.method === 'POST') {
      for (const [k, v] of new URLSearchParams(await readBody(request))) params[k] = v;
    }
    requests.push({ path, method: request.method ?? 'GET', params });

    if (path === '/.well-known/openid-configuration') {
      return json(response, 200, {
        issuer: url,
        authorization_endpoint: `${url}/authorize`,
        token_endpoint: `${url}/token`,
        jwks_uri: `${url}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: [alg],
        code_challenge_methods_supported: ['S256'],
        authorization_response_iss_parameter_supported: sendIss,
        backchannel_logout_supported: true,
        backchannel_logout_session_supported: true,
      });
    }
    if (path === '/jwks') return json(response, 200, { keys: [jwk] });

    if (path === '/authorize') {
      const redirectUri = params.redirect_uri ?? '';
      if (params.client_id !== clientId || !redirectUri || params.response_type !== 'code') {
        return json(response, 400, { error: 'invalid_request' });
      }
      if (params.code_challenge_method !== 'S256' || !params.code_challenge) {
        return json(response, 400, { error: 'invalid_request', error_description: 'PKCE S256 is required' });
      }
      const code = randomBytes(16).toString('hex');
      codes.set(code, { challenge: params.code_challenge, nonce: params.nonce ?? '', redirectUri, user });
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      if (params.state) back.searchParams.set('state', params.state);
      if (sendIss) back.searchParams.set('iss', url);
      response.writeHead(302, { location: back.href });
      return response.end();
    }

    if (path === '/token' && request.method === 'POST') {
      const basic = request.headers.authorization?.startsWith('Basic ')
        ? Buffer.from(request.headers.authorization.slice(6), 'base64').toString('utf8').split(':').map(decodeURIComponent)
        : null;
      const id = basic?.[0] ?? params.client_id;
      const secret = basic?.[1] ?? params.client_secret;
      if (id !== clientId || secret !== clientSecret) return json(response, 401, { error: 'invalid_client' });

      if (params.grant_type === 'authorization_code') {
        const entry = codes.get(params.code ?? '');
        codes.delete(params.code ?? '');
        if (codeFails || !entry) return json(response, 400, { error: 'invalid_grant' });
        const expected = createHash('sha256').update(params.code_verifier ?? '').digest('base64url');
        if (!params.code_verifier || expected !== entry.challenge) {
          return json(response, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
        }
        if (params.redirect_uri !== entry.redirectUri) return json(response, 400, { error: 'invalid_grant' });
        const body: Record<string, unknown> = {
          token_type: 'Bearer',
          access_token: randomBytes(16).toString('hex'),
          expires_in: 3600,
          id_token: idToken(entry.user, entry.nonce),
        };
        if (refreshTokens) {
          const token = `r-${randomBytes(16).toString('hex')}`;
          refreshes.set(token, { user: entry.user });
          body.refresh_token = token;
        }
        return json(response, 200, body);
      }

      if (params.grant_type === 'refresh_token') {
        const entry = refreshes.get(params.refresh_token ?? '');
        if (refreshFails || !entry) return json(response, 400, { error: 'invalid_grant' });
        // The provider describes the user as it is now: a changed level shows up here.
        const current: IssuerUser = { ...user, sub: entry.user.sub };
        const body: Record<string, unknown> = {
          token_type: 'Bearer',
          access_token: randomBytes(16).toString('hex'),
          expires_in: 3600,
          id_token: idToken(current, null),
        };
        if (refreshTokens) {
          refreshes.delete(params.refresh_token!);
          const token = `r-${randomBytes(16).toString('hex')}`;
          refreshes.set(token, { user: current });
          body.refresh_token = token;
        }
        return json(response, 200, body);
      }
      return json(response, 400, { error: 'unsupported_grant_type' });
    }

    json(response, 404, { error: 'not_found' });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('issuer: no port');
  url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    clientId,
    clientSecret,
    setUser(next) {
      user = { ...user, ...next } as IssuerUser;
    },
    overrideClaims(claims) {
      overrides = claims;
    },
    signWithUnknownKey(on) {
      unknownKey = on;
    },
    failRefresh(on) {
      refreshFails = on;
    },
    failCodeExchange(on) {
      codeFails = on;
    },
    signLogoutToken(claims = {}) {
      const now = Math.floor(Date.now() / 1000);
      const body: Record<string, unknown> = {
        iss: claims.iss ?? url,
        aud: claims.aud ?? clientId,
        iat: now,
        jti: randomBytes(8).toString('hex'),
        sub: claims.sub ?? user.sub,
        ...(claims.sid ? { sid: claims.sid } : {}),
        ...(claims.withNonce ? { nonce: 'forbidden' } : {}),
      };
      if (claims.event !== false) body.events = { 'http://schemas.openid.net/event/backchannel-logout': {} };
      return signWith(body, false);
    },
    signJwt(claims, typ) {
      return signWith(claims, false, typ);
    },
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
