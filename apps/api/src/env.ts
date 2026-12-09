import { bool, enumOf, num, readSchema, str, url, type EnvSource } from './lib/env.js';

// Every setting comes from the environment and is read only here. `.env.example` lists the same names.

export const schema = {
  // ── public face ──
  DOMAIN: str({ optional: true, describe: 'Public host; SITE_URL defaults to https://DOMAIN, and the TURN realm is this host.', example: 'watch.example.com' }),
  SITE_URL: url({ optional: true, describe: 'Public origin. Empty: https://DOMAIN, without DOMAIN http://localhost:3000.', example: 'https://watch.example.com' }),

  PRIVACY_URL: url({ optional: true, describe: 'Optional privacy policy page; the landing footer links to it.', example: 'https://example.com/privacy' }),

  // ── data ──
  DATABASE_URL: url({
    optional: true,
    protocols: ['postgresql', 'postgres'],
    describe: 'Postgres; dbmate reads the same name, so ?sslmode=disable sits in the URL.',
    example: 'postgresql://syncwatch:<password>@postgres:5432/syncwatch?sslmode=disable',
  }),
  UPLOAD_ROOT: str({ default: '/app/uploads', describe: 'Uploaded videos; the media sidecar serves this folder at /uploads/.' }),
  DISK_MIN_FREE_GB: num({ default: 5, min: 0, describe: 'Free space an upload must leave on the disk of UPLOAD_ROOT, GB.' }),
  LIBRARY_ROOT: str({ default: '', describe: 'Optional read-only folder of films (one folder per film, see README). Empty: no library.' }),

  // ── sign-in ──
  AUTH_MODE: enumOf(['token', 'oidc'] as const, { default: 'token', describe: 'token: one admin who knows ADMIN_TOKEN. oidc: any OpenID Connect provider.' }),
  SESSION_SECRET: str({ min: 32, secret: true, describe: 'Flow-cookie HMAC and the key of stored refresh tokens: openssl rand -base64 48. A new value signs everyone out.' }),
  SESSION_DAYS: num({ default: 30, min: 1, describe: 'Session lifetime, days.' }),
  SECURE_COOKIE: bool({ default: true, describe: 'Secure cookie flag; false only for plain http on localhost.' }),
  ADMIN_TOKEN: str({ default: '', secret: true, describe: 'token mode: the admin sign-in token, at least 32 characters (openssl rand -hex 32).' }),
  ADMIN_EMAIL: str({ default: 'admin@localhost', describe: 'token mode: the address shown for the admin.' }),
  OIDC_ISSUER: url({ optional: true, describe: 'oidc mode: issuer URL; endpoints come from its /.well-known/openid-configuration.', example: 'https://id.example.com' }),
  OIDC_CLIENT_ID: str({ default: '', describe: 'oidc mode: client id.' }),
  OIDC_CLIENT_SECRET: str({ default: '', secret: true, describe: 'oidc mode: client secret.' }),
  OIDC_NAME: str({ default: 'oidc', describe: 'oidc mode: route name; the redirect URI is <SITE_URL>/api/account/callback/<name>.' }),
  OIDC_LABEL: str({ default: 'Single sign-on', describe: 'oidc mode: the sign-in button says "Continue with <label>".' }),
  OIDC_SCOPES: str({ default: 'openid email profile', describe: 'oidc mode: scopes. Add offline_access for a refresh token: the session is then re-checked every 10 minutes.' }),
  OIDC_LEVEL_CLAIM: str({ default: '', describe: 'oidc mode: ID token claim with the level (owner, admin, member). Empty: OIDC_ADMIN_EMAILS decides.' }),
  OIDC_ADMIN_EMAILS: str({ default: '', describe: 'oidc mode without a level claim: comma-separated addresses let in as owner; everyone else is refused.' }),
  OIDC_ACCOUNT_EVENTS: str({ default: '', describe: 'oidc mode, optional: event URI prefix of provider-signed erase/export requests. Empty: those routes are off.' }),
  OIDC_ALLOW_HTTP: bool({ default: false, describe: 'oidc mode: accept an http issuer (a local test issuer only).' }),
  TRUST_PROXY: str({ default: '0', describe: 'Proxies in front that set X-Forwarded-For: a hop count (1 behind one reverse proxy) or comma-separated addresses/CIDRs. 0: the socket address is the client.' }),

  // ── voice ──
  TURN_SECRET: str({ optional: true, secret: true, describe: 'coturn static-auth-secret (compose profile voice): openssl rand -base64 32. Empty: voice uses STUN only.' }),
  TURN_URLS: str({ optional: true, describe: 'Comma-separated turn: URLs handed to voice peers.', example: 'turn:watch.example.com:3478?transport=udp,turn:watch.example.com:3478?transport=tcp' }),
  TURN_PUBLIC_IP: str({ optional: true, describe: 'Read by compose for coturn (the address it binds and announces), not by the app.', example: '203.0.113.10' }),

  // ── extensions ──
  EXTENSIONS_DIR: str({ default: '', describe: 'Optional folder: head.html goes before </head> of the app page, public/ is served at the site root. Empty: none.' }),
  CSP_SCRIPT_SRC: str({ default: '', describe: 'Extra script-src sources (space-separated), for a script that EXTENSIONS_DIR adds.' }),
  CSP_FRAME_SRC: str({ default: '', describe: 'Extra frame-src sources (space-separated) besides YouTube and Vimeo.' }),

  SENTRY_DSN: str({ optional: true, secret: true, describe: 'Sentry DSN. Empty: no reporting.' }),

  // ── from the image and compose ──
  PORT: num({ default: 3000, describe: 'HTTP port.' }),
  HOST: str({ default: '0.0.0.0', describe: 'Interface.' }),
  APP_VERSION: str({ default: 'dev', describe: 'Build version: the version field in /health/*.' }),
  WEB_DIST: str({ optional: true, describe: 'Where the SPA is served from. Empty: apps/web/dist next to it.' }),
  LOG_LEVEL: enumOf(['debug', 'info', 'warn', 'error'] as const, { default: 'info', describe: 'Log level.' }),
  NODE_ENV: enumOf(['development', 'test', 'production'] as const, { default: 'development', describe: 'Mode.' }),
};

export type AuthConfig =
  | { mode: 'token'; token: string; email: string }
  | {
      mode: 'oidc';
      issuer: string;
      clientId: string;
      clientSecret: string;
      name: string;
      label: string;
      scopes: string;
      levelClaim: string | null;
      adminEmails: string[];
      accountEvents: string | null;
      allowHttp: boolean;
    };

export interface Env {
  port: number;
  host: string;
  siteUrl: string;
  siteHost: string;
  privacyUrl: string | null;
  databaseUrl: string | null;
  sessionSecret: string;
  sessionDays: number;
  secureCookie: boolean;
  auth: AuthConfig;
  trustProxy: number | string[] | false;
  uploadRoot: string;
  diskMinFreeBytes: number;
  /** null: no library. */
  libraryRoot: string | null;
  extensionsDir: string | null;
  csp: { scriptSrc: string[]; frameSrc: string[] };
  sentryDsn: string | null;
  turn: { secret: string; urls: string } | null;
  version: string;
  webDist: string;
  logLevel: string;
  production: boolean;
}

const ROUTE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
const trimSlash = (s: string) => s.replace(/\/+$/, '');

/** A value copied from a guide or `.env.example` instead of generated: refused for the two secrets. */
export function isPlaceholder(value: string): boolean {
  const v = value.toLowerCase();
  return /^(.)\1*$/.test(v) || /change-?me|replace-?me|placeholder|^(secret|password|token)+$/.test(v) || v.includes('openssl-rand');
}

function secretOf(name: string, value: string): string {
  if (value.length < 32) throw new Error(`environment: ${name} must be at least 32 characters`);
  if (isPlaceholder(value)) throw new Error(`environment: ${name} is a placeholder; generate one (openssl rand -base64 48)`);
  return value;
}

function readAuth(raw: ReturnType<typeof readSchema<typeof schema>>): AuthConfig {
  if (raw.AUTH_MODE === 'token') {
    return { mode: 'token', token: secretOf('ADMIN_TOKEN', raw.ADMIN_TOKEN), email: raw.ADMIN_EMAIL.trim().toLowerCase() };
  }
  const missing = (['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'] as const).filter((name) => !raw[name]);
  if (missing.length) throw new Error(`environment: AUTH_MODE=oidc needs ${missing.join(', ')}`);
  if (!ROUTE_NAME.test(raw.OIDC_NAME)) throw new Error('environment: OIDC_NAME must match [a-z0-9-]{1,32}');
  const issuer = trimSlash(raw.OIDC_ISSUER!);
  if (!issuer.startsWith('https://') && !(raw.OIDC_ALLOW_HTTP && issuer.startsWith('http://'))) {
    throw new Error('environment: OIDC_ISSUER must be https (http only with OIDC_ALLOW_HTTP)');
  }
  const adminEmails = raw.OIDC_ADMIN_EMAILS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!raw.OIDC_LEVEL_CLAIM && adminEmails.length === 0) {
    throw new Error('environment: AUTH_MODE=oidc needs OIDC_LEVEL_CLAIM or OIDC_ADMIN_EMAILS, or nobody can sign in');
  }
  return {
    mode: 'oidc',
    issuer,
    clientId: raw.OIDC_CLIENT_ID,
    clientSecret: raw.OIDC_CLIENT_SECRET,
    name: raw.OIDC_NAME,
    label: raw.OIDC_LABEL,
    scopes: raw.OIDC_SCOPES.split(/\s+/).includes('openid') ? raw.OIDC_SCOPES.trim() : `openid ${raw.OIDC_SCOPES.trim()}`,
    levelClaim: raw.OIDC_LEVEL_CLAIM || null,
    adminEmails,
    accountEvents: raw.OIDC_ACCOUNT_EVENTS || null,
    allowHttp: raw.OIDC_ALLOW_HTTP,
  };
}

function readTrustProxy(value: string): number | string[] | false {
  if (/^\d+$/.test(value)) return Number(value) === 0 ? false : Number(value);
  const cidrs = value.split(',').map((s) => s.trim()).filter(Boolean);
  if (cidrs.every((c) => /^[0-9a-f:.]+(\/\d{1,3})?$/i.test(c))) return cidrs;
  throw new Error('environment: TRUST_PROXY must be a hop count or comma-separated addresses/CIDRs');
}

/** CSP source tokens: a host or scheme source, never a keyword or a quote that would widen the policy. */
function sources(name: string, value: string): string[] {
  const list = value.split(/\s+/).filter(Boolean);
  for (const s of list) if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i.test(s)) throw new Error(`environment: ${name} takes https:// sources only`);
  return list;
}

export function readEnv(source: EnvSource = process.env): Env {
  const raw = readSchema(schema, source);
  const siteUrl = trimSlash(raw.SITE_URL ?? (raw.DOMAIN ? `https://${raw.DOMAIN}` : 'http://localhost:3000'));
  return {
    port: raw.PORT,
    host: raw.HOST,
    siteUrl,
    siteHost: new URL(siteUrl).host,
    privacyUrl: raw.PRIVACY_URL,
    databaseUrl: raw.DATABASE_URL,
    sessionSecret: secretOf('SESSION_SECRET', raw.SESSION_SECRET),
    sessionDays: raw.SESSION_DAYS,
    secureCookie: raw.SECURE_COOKIE,
    auth: readAuth(raw),
    trustProxy: readTrustProxy(raw.TRUST_PROXY),
    uploadRoot: raw.UPLOAD_ROOT,
    diskMinFreeBytes: raw.DISK_MIN_FREE_GB * 1024 ** 3,
    libraryRoot: raw.LIBRARY_ROOT.trim() || null,
    extensionsDir: raw.EXTENSIONS_DIR.trim() || null,
    csp: { scriptSrc: sources('CSP_SCRIPT_SRC', raw.CSP_SCRIPT_SRC), frameSrc: sources('CSP_FRAME_SRC', raw.CSP_FRAME_SRC) },
    sentryDsn: raw.SENTRY_DSN,
    turn: raw.TURN_SECRET && raw.TURN_URLS ? { secret: raw.TURN_SECRET, urls: raw.TURN_URLS } : null,
    version: raw.APP_VERSION,
    webDist: raw.WEB_DIST ?? '',
    logLevel: raw.LOG_LEVEL,
    production: raw.NODE_ENV === 'production',
  };
}
