import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isPlaceholder, readEnv, schema } from './env.js';

const SECRET = 'sk'.repeat(20);
const TOKEN = 'at'.repeat(20);
const base = { SESSION_SECRET: SECRET, ADMIN_TOKEN: TOKEN };
const oidc = { SESSION_SECRET: SECRET, AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://id.example.com/', OIDC_CLIENT_ID: 'syncwatch', OIDC_CLIENT_SECRET: 's', OIDC_LEVEL_CLAIM: 'level' };

describe('env', () => {
  it('site origin from DOMAIN, secure by default, token mode by default', () => {
    const env = readEnv({ ...base, DOMAIN: 'watch.example.com' });
    expect(env.siteUrl).toBe('https://watch.example.com');
    expect(env.siteHost).toBe('watch.example.com');
    expect(env.secureCookie).toBe(true);
    expect(env.auth).toEqual({ mode: 'token', token: TOKEN, email: 'admin@localhost' });
    expect(readEnv(base).siteUrl).toBe('http://localhost:3000');
  });

  it('refuses a short or placeholder SESSION_SECRET or ADMIN_TOKEN, naming the variable and never the value', () => {
    for (const bad of ['short', 'x'.repeat(48), 'change-me-change-me-change-me-change-me', 'changemechangemechangemechangeme12']) {
      for (const name of ['SESSION_SECRET', 'ADMIN_TOKEN'] as const) {
        let message = '';
        try {
          readEnv({ ...base, [name]: bad });
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message, `${name}=${bad}`).toContain(name);
        expect(message).not.toContain(bad);
      }
    }
  });

  it('recognises the common placeholders', () => {
    for (const v of ['secretsecretsecretsecretsecretsecret', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'replace-me-with-openssl-rand-base64-48']) expect(isPlaceholder(v), v).toBe(true);
    expect(isPlaceholder(SECRET)).toBe(false);
  });

  it('token mode needs ADMIN_TOKEN; oidc mode does not', () => {
    expect(() => readEnv({ SESSION_SECRET: SECRET })).toThrow(/ADMIN_TOKEN/);
    expect(readEnv(oidc).auth.mode).toBe('oidc');
  });

  it('oidc needs issuer, client id and secret, and a way to decide the level', () => {
    for (const name of ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'] as const) {
      expect(() => readEnv({ ...oidc, [name]: '' }), name).toThrow(new RegExp(name));
    }
    expect(() => readEnv({ ...oidc, OIDC_LEVEL_CLAIM: '' })).toThrow(/OIDC_ADMIN_EMAILS/);
    expect(() => readEnv({ ...oidc, OIDC_ISSUER: 'http://id.example.com' })).toThrow(/https/);
    const env = readEnv(oidc);
    expect(env.auth).toMatchObject({ issuer: 'https://id.example.com', name: 'oidc', label: 'Single sign-on', levelClaim: 'level' });
  });

  it('TURN needs both secret and urls', () => {
    expect(readEnv({ ...base, TURN_SECRET: 's' }).turn).toBeNull();
    expect(readEnv({ ...base, TURN_SECRET: 's', TURN_URLS: 'turn:h:3478' }).turn).toEqual({ secret: 's', urls: 'turn:h:3478' });
  });

  it('the library, extensions and privacy link are off unless set', () => {
    const env = readEnv(base);
    expect(env.libraryRoot).toBeNull();
    expect(env.extensionsDir).toBeNull();
    expect(env.privacyUrl).toBeNull();
    expect(readEnv({ ...base, LIBRARY_ROOT: '/library' }).libraryRoot).toBe('/library');
  });

  it('CSP extras take https sources only', () => {
    expect(readEnv({ ...base, CSP_SCRIPT_SRC: 'https://widget.example.com' }).csp.scriptSrc).toEqual(['https://widget.example.com']);
    expect(() => readEnv({ ...base, CSP_SCRIPT_SRC: "'unsafe-inline'" })).toThrow(/CSP_SCRIPT_SRC/);
    expect(() => readEnv({ ...base, CSP_FRAME_SRC: '*' })).toThrow(/CSP_FRAME_SRC/);
  });

  it('TRUST_PROXY is a hop count or addresses', () => {
    expect(readEnv(base).trustProxy).toBe(false);
    expect(readEnv({ ...base, TRUST_PROXY: '1' }).trustProxy).toBe(1);
    expect(readEnv({ ...base, TRUST_PROXY: '172.18.0.20' }).trustProxy).toEqual(['172.18.0.20']);
    expect(() => readEnv({ ...base, TRUST_PROXY: 'everyone' })).toThrow(/TRUST_PROXY/);
  });
});

describe('.env.example', () => {
  // Read by docker-compose.yml only, never by the app.
  const composeOnly = new Set(['POSTGRES_PASSWORD', 'LIBRARY_DIR']);
  const text = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
  const names = [...text.matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!);

  it('names only variables the app or compose reads', () => {
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) expect(name in schema || composeOnly.has(name), name).toBe(true);
  });

  it('ships no secret value: the app refuses to start on it as is', () => {
    const values = Object.fromEntries([...text.matchAll(/^([A-Z][A-Z0-9_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));
    expect(values.SESSION_SECRET).toBe('');
    expect(values.ADMIN_TOKEN).toBe('');
    expect(() => readEnv(values)).toThrow(/SESSION_SECRET/);
  });
});
