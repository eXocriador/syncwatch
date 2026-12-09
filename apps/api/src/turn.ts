import { createHmac, timingSafeEqual } from 'node:crypto';

// coturn `use-auth-secret` (the TURN REST scheme): username "<unix expiry>:<user>",
// password base64(HMAC-SHA1(secret, username)). coturn checks the expiry on new allocations; a live call
// keeps its relay past it.

export const TURN_TTL_SEC = 3600;

export interface TurnConfig {
  secret: string;
  urls: string[];
  ttlSec?: number;
}

export interface TurnCredentials {
  urls: string[];
  username: string;
  credential: string;
  expiresAt: number; // unix seconds
}

const URL_RE = /^turns?:[a-z0-9.-]+(:\d{1,5})?(\?transport=(udp|tcp))?$/i;

/** TURN_URLS from the environment: comma-separated; anything not a turn:/turns: url is dropped. */
export function parseTurnUrls(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => URL_RE.test(s));
}

function sign(secret: string, username: string) {
  return createHmac('sha1', secret).update(username).digest('base64');
}

export function turnCredentials(cfg: TurnConfig, user: string, nowMs = Date.now()): TurnCredentials {
  const expiresAt = Math.floor(nowMs / 1000) + (cfg.ttlSec ?? TURN_TTL_SEC);
  // ":" separates the expiry; a user id never needs one.
  const username = `${expiresAt}:${user.replace(/:/g, '_')}`;
  return { urls: cfg.urls, username, credential: sign(cfg.secret, username), expiresAt };
}

/** What coturn checks; used by tests and the relay check, not by the app. */
export function turnCredentialValid(secret: string, username: string, credential: string, nowMs = Date.now()) {
  const expiresAt = Number(username.split(':', 1)[0]);
  if (!Number.isInteger(expiresAt) || expiresAt * 1000 <= nowMs) return false;
  const want = Buffer.from(sign(secret, username));
  const got = Buffer.from(credential);
  return want.length === got.length && timingSafeEqual(want, got);
}
