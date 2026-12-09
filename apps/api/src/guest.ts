import { createHash, randomBytes } from 'node:crypto';

// Guest entry by invite link. Pure on purpose (no SQL), so the socket, the media door and the tests share one
// copy of the rules.
//
// - An invite belongs to one room; it is active until `expiresAt` or `revokedAt`.
// - A guest is a `room_guests` row of that room; the cookie holds a random secret,
//   the row only its sha256. Revoking the invite ends its guests at once; the link
//   merely expiring stops new joins and leaves people already watching alone.

export const guestCookieName = (secure: boolean) => `${secure ? '__Secure-' : ''}syncwatch_guest`;
export const GUEST_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_GUESTS_PER_INVITE = 30;
export const GUEST_NAME_MAX = 32;

export const INVITE_TTLS = { '1d': 1, '7d': 7, '30d': 30 } as const;
export type InviteTtl = keyof typeof INVITE_TTLS;
export const DEFAULT_INVITE_TTL: InviteTtl = '7d';

export function inviteExpiry(ttl: string | null | undefined, now = new Date()): Date {
  const days = INVITE_TTLS[(ttl ?? '') as InviteTtl] ?? INVITE_TTLS[DEFAULT_INVITE_TTL];
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

export function newSecret(): string {
  return randomBytes(24).toString('base64url');
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

const SECRET_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

export function isSecretShaped(value: unknown): value is string {
  return typeof value === 'string' && SECRET_SHAPE.test(value);
}

export function guestSecretFrom(header: string | null | undefined, cookieName: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0 || part.slice(0, eq).trim() !== cookieName) continue;
    const value = part.slice(eq + 1).trim();
    return isSecretShaped(value) ? value : null;
  }
  return null;
}

export interface InviteRow {
  id: string;
  roomId: string;
  token: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export function inviteIsActive(invite: Pick<InviteRow, 'expiresAt' | 'revokedAt'>, now = new Date()): boolean {
  return !invite.revokedAt && invite.expiresAt > now;
}

export interface GuestPrincipal {
  id: string;
  roomId: string;
  inviteId: string;
  name: string;
  expiresAt: Date;
}

export interface GuestRow extends GuestPrincipal {
  tokenHash: string;
  invite: { revokedAt: Date | null };
}

/** What the rules need from storage; SQL in `store.ts`, memory in `testing.ts`. */
export interface GuestStore {
  inviteByToken(token: string): Promise<(InviteRow & { room: { passwordHash: string | null } }) | null>;
  guestByTokenHash(hash: string): Promise<GuestRow | null>;
  countLiveGuests(inviteId: string, now: Date): Promise<number>;
  createGuest(data: { roomId: string; inviteId: string; name: string; tokenHash: string; expiresAt: Date }): Promise<GuestPrincipal>;
}

export async function activeInvite(store: GuestStore, token: unknown, now = new Date()) {
  if (!isSecretShaped(token)) return null;
  const invite = await store.inviteByToken(token);
  return invite && inviteIsActive(invite, now) ? invite : null;
}

export async function resolveGuest(store: GuestStore, secret: string | null, now = new Date()): Promise<GuestPrincipal | null> {
  if (!secret) return null;
  const row = await store.guestByTokenHash(hashSecret(secret));
  if (!row || row.expiresAt <= now || row.invite.revokedAt) return null;
  return { id: row.id, roomId: row.roomId, inviteId: row.inviteId, name: row.name, expiresAt: row.expiresAt };
}

/** Control and format characters (bidi overrides, zero-width) out, whitespace collapsed. */
export function cleanGuestName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.normalize('NFC').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(name);
  if (chars.length === 0) return null;
  return chars.slice(0, GUEST_NAME_MAX).join('');
}

export type AdmitResult =
  | { ok: true; guest: GuestPrincipal; secret: string }
  | { ok: false; error: 'gone' | 'name' | 'password' | 'full' };

export async function admitGuest(
  store: GuestStore,
  input: { token: unknown; name: unknown; passwordOk: (hash: string) => Promise<boolean> },
  now = new Date(),
): Promise<AdmitResult> {
  const invite = await activeInvite(store, input.token, now);
  if (!invite) return { ok: false, error: 'gone' };
  const name = cleanGuestName(input.name);
  if (!name) return { ok: false, error: 'name' };
  if (invite.room.passwordHash && !(await input.passwordOk(invite.room.passwordHash))) {
    return { ok: false, error: 'password' };
  }
  if ((await store.countLiveGuests(invite.id, now)) >= MAX_GUESTS_PER_INVITE) return { ok: false, error: 'full' };

  const secret = newSecret();
  const guest = await store.createGuest({
    roomId: invite.roomId,
    inviteId: invite.id,
    name,
    tokenHash: hashSecret(secret),
    expiresAt: new Date(now.getTime() + GUEST_TTL_MS),
  });
  return { ok: true, guest, secret };
}

// ─── /media/* and /uploads/* for guests ───
//
// nginx hands the raw `$request_uri` in X-Original-URI. Both it and the room's
// video URL go through one strict reading: no dot segments, no backslashes, no
// NUL — refused rather than resolved, so this cannot disagree with what nginx maps
// to a file. A guest may fetch the room's video and its subtitle tracks; for an
// HLS playlist, also the files beside it (segments).

export function mediaPath(raw: string | null | undefined, siteHost?: string): string | null {
  if (!raw) return null;
  let rest = raw;
  const abs = /^https?:\/\/([^/?#]+)(.*)$/i.exec(rest);
  if (abs) {
    if (!siteHost || abs[1]!.toLowerCase() !== siteHost.toLowerCase()) return null;
    rest = abs[2] || '/';
  }
  rest = rest.split(/[?#]/, 1)[0]!;
  if (rest.includes('\\')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const segments = decoded.split('/').filter(Boolean);
  if (segments.some((s) => s === '.' || s === '..')) return null;
  if ((segments[0] !== 'media' && segments[0] !== 'uploads') || segments.length < 2) return null;
  return `/${segments.join('/')}`;
}

export function guestMayFetch(requestUri: string | null | undefined, allowed: string[], siteHost?: string): boolean {
  const wanted = mediaPath(requestUri, siteHost);
  if (!wanted) return false;
  for (const url of allowed) {
    const path = mediaPath(url, siteHost);
    if (!path) continue;
    if (path === wanted) return true;
    if (path.toLowerCase().endsWith('.m3u8')) {
      const dir = path.slice(0, path.lastIndexOf('/') + 1);
      // Uploads are one flat folder of everyone's files (and never playlists): a room pointing at
      // `/uploads/x.m3u8` must not open all of it. Segments live beside a playlist in its own folder only.
      if (dir === '/uploads/') continue;
      if (wanted.startsWith(dir) && !wanted.slice(dir.length).includes('/')) return true;
    }
  }
  return false;
}

/** Membership for accounts; for a guest, its own room and nothing else. */
export function mayJoin(identity: { guestRoomId?: string }, roomId: string, isMember: boolean): boolean {
  if (identity.guestRoomId !== undefined) return identity.guestRoomId === roomId;
  return isMember;
}

/** Guests are kept apart from account ids in presence and chat. */
export function guestPresenceId(guestId: string): string {
  return `guest:${guestId}`;
}
