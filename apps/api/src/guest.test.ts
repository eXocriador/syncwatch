import { describe, expect, it } from 'vitest';
import {
  admitGuest,
  cleanGuestName,
  guestCookieName,
  GUEST_TTL_MS,
  guestMayFetch,
  guestSecretFrom,
  mayJoin,
  MAX_GUESTS_PER_INVITE,
  mediaPath,
  resolveGuest,
} from './guest.js';
import { evaluateEntry } from './room-access.js';
import { memoryGuestStore } from './testing/guests.js';

const NAME = guestCookieName(false);
const anyPassword = async () => true;

async function admitted(h: ReturnType<typeof memoryGuestStore>, token: string, name = 'Ola') {
  const result = await admitGuest(h.store, { token, name, passwordOk: anyPassword });
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe('a guest is bound to the room of its invite', () => {
  it('joins the invited room and no other', async () => {
    const h = memoryGuestStore();
    const invite = h.addInvite('room-a');
    h.addInvite('room-b');

    const { guest, secret } = await admitted(h, invite.token);
    expect(guest.roomId).toBe('room-a');

    const back = await resolveGuest(h.store, secret);
    expect(back?.roomId).toBe('room-a');
    expect(mayJoin({ guestRoomId: back!.roomId }, 'room-a', false)).toBe(true);
    expect(mayJoin({ guestRoomId: back!.roomId }, 'room-b', false)).toBe(false);
    // Membership rows never stand in for a guest's room.
    expect(mayJoin({ guestRoomId: back!.roomId }, 'room-b', true)).toBe(false);
    expect(mayJoin({}, 'room-b', true)).toBe(true);
    expect(mayJoin({}, 'room-b', false)).toBe(false);
  });

  it('keeps only a hash of the secret, and a made-up secret resolves to nobody', async () => {
    const h = memoryGuestStore();
    const { secret } = await admitted(h, h.addInvite('room-a').token);
    expect(h.guests[0]!.tokenHash).not.toContain(secret);
    expect(await resolveGuest(h.store, 'x'.repeat(32))).toBeNull();
    expect(await resolveGuest(h.store, null)).toBeNull();
  });

  it('runs out after GUEST_TTL_MS', async () => {
    const h = memoryGuestStore();
    const now = new Date();
    const { secret } = await admitGuest(h.store, { token: h.addInvite('room-a').token, name: 'Ola', passwordOk: anyPassword }, now).then((r) => {
      if (!r.ok) throw new Error(r.error);
      return r;
    });
    expect(await resolveGuest(h.store, secret, new Date(now.getTime() + GUEST_TTL_MS - 1000))).not.toBeNull();
    expect(await resolveGuest(h.store, secret, new Date(now.getTime() + GUEST_TTL_MS + 1000))).toBeNull();
  });
});

describe('revoked and expired links', () => {
  it('refuses a revoked link, and its guests are out at once', async () => {
    const h = memoryGuestStore();
    const invite = h.addInvite('room-a');
    const { secret } = await admitted(h, invite.token);

    invite.revokedAt = new Date();
    expect(await admitGuest(h.store, { token: invite.token, name: 'Late', passwordOk: anyPassword })).toEqual({ ok: false, error: 'gone' });
    expect(await resolveGuest(h.store, secret)).toBeNull();
  });

  it('refuses an expired link, and leaves people already watching', async () => {
    const h = memoryGuestStore();
    const invite = h.addInvite('room-a');
    const { secret } = await admitted(h, invite.token);

    invite.expiresAt = new Date(Date.now() - 1000);
    expect(await admitGuest(h.store, { token: invite.token, name: 'Late', passwordOk: anyPassword })).toEqual({ ok: false, error: 'gone' });
    expect(await resolveGuest(h.store, secret)).not.toBeNull();
  });

  it('refuses an unknown or malformed token', async () => {
    const h = memoryGuestStore();
    for (const token of ['nope', '../../etc', '', null, 'a'.repeat(200)]) {
      expect(await admitGuest(h.store, { token, name: 'Ola', passwordOk: anyPassword })).toEqual({ ok: false, error: 'gone' });
    }
    expect(await admitGuest(h.store, { token: 'u'.repeat(32), name: 'Ola', passwordOk: anyPassword })).toEqual({ ok: false, error: 'gone' });
  });

  it('lets members in by an active link only', () => {
    const room = { visibility: 'PRIVATE', passwordHash: null };
    expect(evaluateEntry(room, false, true).kind).toBe('may-join');
    expect(evaluateEntry(room, false, false).kind).toBe('denied');
    expect(evaluateEntry({ ...room, passwordHash: 'h' }, false, true).kind).toBe('needs-password');
  });
});

describe('what a guest has to give', () => {
  it('still needs the room password when one is set', async () => {
    const h = memoryGuestStore();
    const invite = h.addInvite('room-a', { passwordHash: 'hash' });
    const wrong = await admitGuest(h.store, { token: invite.token, name: 'Ola', passwordOk: async () => false });
    expect(wrong).toEqual({ ok: false, error: 'password' });
    expect(h.guests).toHaveLength(0);
    const right = await admitGuest(h.store, { token: invite.token, name: 'Ola', passwordOk: async (hash) => hash === 'hash' });
    expect(right.ok).toBe(true);
  });

  it('stops at MAX_GUESTS_PER_INVITE live guests', async () => {
    const h = memoryGuestStore();
    const invite = h.addInvite('room-a');
    for (let i = 0; i < MAX_GUESTS_PER_INVITE; i += 1) await admitted(h, invite.token, `G${i}`);
    expect(await admitGuest(h.store, { token: invite.token, name: 'One more', passwordOk: anyPassword })).toEqual({ ok: false, error: 'full' });
  });

  it('takes a name without control or bidi characters, at most 32 long', () => {
    expect(cleanGuestName('  Ola \n  K ')).toBe('Ola K');
    expect(cleanGuestName('‮nimda')).toBe('nimda');
    expect(cleanGuestName('​​')).toBeNull();
    expect(cleanGuestName(42)).toBeNull();
    expect(Array.from(cleanGuestName('🍿'.repeat(40))!)).toHaveLength(32);
  });
});

describe('the guest cookie', () => {
  it('is read by its exact name only', () => {
    const secret = 'A'.repeat(32);
    expect(guestSecretFrom(`a=1; ${NAME}=${secret}`, NAME)).toBe(secret);
    expect(guestSecretFrom(`x_${NAME}=${secret}`, NAME)).toBeNull();
    expect(guestSecretFrom(`${NAME}=short`, NAME)).toBeNull();
    expect(guestSecretFrom(undefined, NAME)).toBeNull();
  });
});

describe("a guest's /media", () => {
  const video = '/media/library/Night%20Film/night.mp4';
  const allowed = [video, '/media/library/Night%20Film/night.en.vtt'];

  it("fetches the room's video and subtitles, encoded either way, with Range-style queries", () => {
    expect(guestMayFetch(video, allowed)).toBe(true);
    expect(guestMayFetch('/media/library/Night Film/night.mp4', allowed)).toBe(true);
    expect(guestMayFetch(`${video}?t=1`, allowed)).toBe(true);
    expect(guestMayFetch('/media//library/Night%20Film/night.en.vtt', allowed)).toBe(true);
  });

  it('gets nothing else', () => {
    expect(guestMayFetch('/media/library/Other/other.mp4', allowed)).toBe(false);
    expect(guestMayFetch('/media/', allowed)).toBe(false);
    expect(guestMayFetch(null, allowed)).toBe(false);
    expect(guestMayFetch(video, [])).toBe(false);
  });

  it('refuses dot segments, backslashes and NUL instead of resolving them', () => {
    expect(guestMayFetch('/media/library/Other/../Night%20Film/night.mp4', allowed)).toBe(false);
    expect(guestMayFetch('/media/library/Night%20Film/night.mp4/%2e%2e/x.mp4', allowed)).toBe(false);
    expect(guestMayFetch('/media/library/Night%20Film%2F..%2Fx.mp4', allowed)).toBe(false);
    expect(guestMayFetch('/media/library\\Night%20Film\\night.mp4', allowed)).toBe(false);
    expect(guestMayFetch('/media/library/Night%20Film/night.mp4%00', allowed)).toBe(false);
    expect(guestMayFetch('/media/%E0%A4%A', allowed)).toBe(false);
  });

  it('takes an absolute video URL only on this host', () => {
    expect(guestMayFetch(video, [`https://syncwatch.example${video}`], 'syncwatch.example')).toBe(true);
    expect(guestMayFetch(video, [`https://evil.example${video}`], 'syncwatch.example')).toBe(false);
    expect(mediaPath('/other/x.mp4')).toBeNull();
  });

  it("fetches the room's uploaded video and no other upload", () => {
    const up = ['/uploads/0b7e6a1c-1111-4222-8333-444455556666.mp4'];
    expect(guestMayFetch(up[0], up)).toBe(true);
    expect(guestMayFetch('/uploads/0b7e6a1c-1111-4222-8333-444455556667.mp4', up)).toBe(false);
    expect(guestMayFetch('/uploads/', up)).toBe(false);
  });

  it('reaches the segments beside an HLS playlist, not the folder above', () => {
    const hls = ['/media/hls/film/index.m3u8'];
    expect(guestMayFetch('/media/hls/film/seg-001.ts', hls)).toBe(true);
    expect(guestMayFetch('/media/hls/other/seg-001.ts', hls)).toBe(false);
    expect(guestMayFetch('/media/hls/film/sub/seg-001.ts', hls)).toBe(false);
  });

  it('a room pointing at a playlist in the flat uploads folder opens no other upload', () => {
    const room = ['/uploads/0b7e6a1c-1111-4222-8333-444455556666.m3u8'];
    expect(guestMayFetch('/uploads/0b7e6a1c-1111-4222-8333-444455556667.mp4', room)).toBe(false);
    expect(guestMayFetch(room[0], room)).toBe(true);
  });
});
