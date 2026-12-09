import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppAuth, Principal } from './auth.js';
import {
  activeInvite,
  admitGuest,
  guestMayFetch,
  guestSecretFrom,
  hashSecret,
  mediaPath,
  resolveGuest,
  type GuestPrincipal,
} from './guest.js';
import { libraryFile, readLibrary } from './library.js';
import { createAttemptLimiter } from './ratelimit.js';
import { checkRoomPassword, evaluateEntry, throttleState } from './room-access.js';
import { hashPassword } from './password.js';
import { playingUrls, type Live } from './socket.js';
import type { Store, Visibility } from './store.js';
import { createQuota, MAX_UPLOAD, UPLOAD_EXT } from './uploads.js';

const MIN_ROOM_PASSWORD = 4;
const TTLS = new Set(['1d', '7d', '30d']);

export interface RouteDeps {
  auth: AppAuth;
  store: Store;
  live: Live;
  siteHost: string;
  guestCookie: string;
  secureCookie: boolean;
  uploadRoot: string;
  diskMinFreeBytes: number;
  /** null: no library; `/api/library` answers 404 and nobody is a member. */
  libraryRoot: string | null;
  reportError: (error: unknown, context: Record<string, unknown>) => void;
}

export function refuse(reply: FastifyReply, status: number, code: string, params: Record<string, unknown> = {}) {
  return reply.code(status).send({ detail: { code, params, source: 'syncwatch' } });
}

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const body = (request: FastifyRequest) => (request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {});
const visibilityOf = (v: unknown): Visibility => (v === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE');

export function registerRoutes(app: FastifyInstance, deps: RouteDeps) {
  const { auth, store, live } = deps;
  const principal = (request: FastifyRequest) => auth.getPrincipal(request.headers);
  const guestOf = (request: FastifyRequest) => resolveGuest(store.guests, guestSecretFrom(request.headers.cookie, deps.guestCookie));
  const guestJoins = createAttemptLimiter(20, 60 * 60 * 1000);
  const quota = createQuota(store.uploadUsage);

  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<Principal | null> {
    const me = await principal(request);
    if (!me) refuse(reply, 401, 'no-session');
    return me;
  }

  // ── rooms ──
  app.get('/api/rooms', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const [open, joined] = await Promise.all([store.openRooms(), store.memberRoomIds(me.id)]);
    return { open, joined };
  });

  app.post('/api/rooms', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const b = body(request);
    const name = str(b.name, 200).trim().slice(0, 60) || 'New room';
    const password = str(b.password, 200).trim();
    const id = await store.createRoom({
      name,
      visibility: visibilityOf(b.visibility),
      passwordHash: password.length >= MIN_ROOM_PASSWORD ? await hashPassword(password) : null,
      userId: me.id,
    });
    return { id };
  });

  app.get('/api/profile', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const [rooms, stats] = await Promise.all([store.roomsOf(me.id), store.profileStats(me.id)]);
    return { rooms, stats };
  });

  app.get<{ Params: { id: string } }>('/api/rooms/:id', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const room = await store.entryRoom(request.params.id, me.id);
    // Invites arrive through /join/<token>; here only membership and PUBLIC count.
    const verdict = room ? evaluateEntry(room, room.isMember, false) : { kind: 'denied' as const };
    if (!room || verdict.kind === 'denied') return refuse(reply, 404, 'not-found');
    if (verdict.kind === 'needs-password') return { gate: 'password', name: room.name };
    if (verdict.kind === 'may-join') await store.joinRoom(room.id, me.id);
    const invite = await store.currentInvite(room.id);
    return {
      room: {
        id: room.id,
        name: room.name,
        videoUrl: room.videoUrl,
        visibility: room.visibility,
        hasPassword: !!room.passwordHash,
        isOwner: room.createdById === me.id,
        invite: invite ? { token: invite.token, expiresAt: invite.expiresAt } : null,
      },
    };
  });

  app.post<{ Params: { id: string } }>('/api/rooms/:id/unlock', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const b = body(request);
    const room = await store.entryRoom(request.params.id, me.id);
    if (!room) return refuse(reply, 404, 'not-found');
    // Reachability again here: without it this is an oracle for any private room's password.
    const link = await activeInvite(store.guests, b.invite);
    const verdict = evaluateEntry(room, room.isMember, link?.roomId === room.id);
    if (verdict.kind === 'denied') return refuse(reply, 404, 'not-found');
    if (verdict.kind === 'needs-password') {
      const key = `${me.id}:${room.id}`;
      const throttle = throttleState(key);
      if (throttle.blocked) return refuse(reply, 429, 'too-many', { retryInSec: throttle.retryInSec });
      if (!(await checkRoomPassword(key, room.passwordHash!, str(b.password)))) return refuse(reply, 403, 'wrong-password');
    }
    await store.joinRoom(room.id, me.id);
    return { id: room.id };
  });

  app.put<{ Params: { id: string } }>('/api/rooms/:id/access', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const b = body(request);
    const password = str(b.password).trim();
    const passwordHash = b.clearPassword === true ? null : password.length >= MIN_ROOM_PASSWORD ? await hashPassword(password) : undefined;
    if (!(await store.updateAccess(request.params.id, me.id, visibilityOf(b.visibility), passwordHash))) return refuse(reply, 404, 'not-found');
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/rooms/:id/invite', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    if (!(await store.ownsRoom(request.params.id, me.id))) return refuse(reply, 404, 'not-found');
    const ttl = str(body(request).ttl, 8);
    const invite = await store.replaceInvite(request.params.id, me.id, TTLS.has(ttl) ? ttl : null);
    return { token: invite.token, expiresAt: invite.expiresAt };
  });

  app.delete<{ Params: { id: string } }>('/api/rooms/:id/invite', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    if (!(await store.ownsRoom(request.params.id, me.id))) return refuse(reply, 404, 'not-found');
    live.endGuests(await store.revokeInvites(request.params.id));
    return { ok: true };
  });

  // ── guests by link ──
  // POST, not GET: it may make the caller a member, and a cross-site POST carries no Lax cookie.
  app.post<{ Params: { token: string } }>('/api/join/:token', async (request) => {
    const token = request.params.token;
    const invite = await activeInvite(store.guests, token);
    if (!invite) return { gone: true };
    const me = await principal(request);
    if (me) {
      const room = await store.entryRoom(invite.roomId, me.id);
      if (!room) return { gone: true };
      const verdict = evaluateEntry(room, room.isMember, true);
      if (verdict.kind === 'needs-password') return { to: `/rooms/${room.id}?invite=${encodeURIComponent(token)}` };
      if (verdict.kind === 'may-join') await store.joinRoom(room.id, me.id);
      return { to: `/rooms/${room.id}` };
    }
    const already = await guestOf(request);
    if (already?.roomId === invite.roomId) return { to: `/watch/${invite.roomId}` };
    const room = await store.roomBasics(invite.roomId);
    if (!room) return { gone: true };
    const watching = live.liveRooms().find((r) => r.roomId === invite.roomId)?.users ?? [];
    return {
      room: {
        name: room.name,
        owner: room.owner,
        needsPassword: room.hasPassword,
        watching: watching.slice(0, 5).map((u) => ({ id: u.id, name: u.name })),
        watchingCount: watching.length,
      },
    };
  });

  app.post<{ Params: { token: string } }>('/api/join/:token/guest', async (request, reply) => {
    const ip = request.ip;
    const joins = guestJoins.state(ip);
    if (joins.blocked) return refuse(reply, 429, 'too-many', { retryInSec: joins.retryInSec });
    const token = request.params.token;
    const passwordKey = `guest:${ip}:${token}`;
    const throttle = throttleState(passwordKey);
    if (throttle.blocked) return refuse(reply, 429, 'too-many', { retryInSec: throttle.retryInSec });
    const b = body(request);
    const result = await admitGuest(store.guests, {
      token,
      name: b.name,
      passwordOk: (hash) => checkRoomPassword(passwordKey, hash, str(b.password)),
    });
    if (!result.ok) {
      if (result.error === 'password') guestJoins.note(ip);
      return refuse(reply, result.error === 'gone' ? 410 : result.error === 'full' ? 409 : 400, result.error);
    }
    guestJoins.note(ip);
    reply.header('set-cookie', guestCookie(deps, result.secret, result.guest.expiresAt));
    return { roomId: result.guest.roomId };
  });

  app.post('/api/guest/leave', async (request, reply) => {
    const secret = guestSecretFrom(request.headers.cookie, deps.guestCookie);
    if (secret) await store.endGuest(hashSecret(secret));
    reply.header('set-cookie', guestCookie(deps, '', new Date(0)));
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/watch/:id', async (request, reply) => {
    if (await principal(request)) return { to: `/rooms/${request.params.id}` };
    const guest = await guestOf(request);
    if (!guest || guest.roomId !== request.params.id) return refuse(reply, 410, 'gone');
    const room = await store.roomBasics(guest.roomId);
    if (!room) return refuse(reply, 410, 'gone');
    return { room: { id: room.id, name: room.name, videoUrl: room.videoUrl, visibility: 'PRIVATE', hasPassword: false, isOwner: false, invite: null } };
  });

  // ── media ──
  // Target of nginx `auth_request` for /media/* and /uploads/*; X-Original-URI is nginx's own (proxy_set_header
  // overwrites the client's). Asked directly, it only says yes or no and serves nothing.
  //   /uploads/*        — any account; a guest only what its room plays.
  //   /media/library/*  — a library member; anyone else only the video and subtitles of a room they are in.
  //   the rest of /media — nobody.
  app.get('/api/media/auth', async (request, reply) => {
    const raw = request.headers['x-original-uri'];
    const uri = typeof raw === 'string' ? raw : null;
    const path = mediaPath(uri, deps.siteHost);
    const inLibrary = !!libraryFile(uri, deps.siteHost);
    const yes = () => reply.code(204).send();
    const no = (status: 401 | 403) => reply.code(status).send();

    const me = await principal(request);
    if (me) {
      if (path?.startsWith('/uploads/')) return yes();
      if (!inLibrary) return no(403);
      if (me.library) return yes();
      return guestMayFetch(uri, playingUrls(live, await store.memberVideos(me.id)), deps.siteHost) ? yes() : no(403);
    }
    const guest = await guestOf(request);
    if (!guest) return no(401);
    if (!path?.startsWith('/uploads/') && !inLibrary) return no(403);
    return guestMayFetch(uri, await guestUrls(guest), deps.siteHost) ? yes() : no(403);
  });

  async function guestUrls(guest: GuestPrincipal) {
    const room = await store.roomBasics(guest.roomId);
    return playingUrls(live, room ? [{ id: room.id, videoUrl: room.videoUrl }] : []);
  }

  app.get('/api/library', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    if (!me.library || !deps.libraryRoot) return refuse(reply, 404, 'not-found');
    reply.header('cache-control', 'no-store');
    return readLibrary(deps.libraryRoot);
  });

  // Raw file body, not multipart: streamed to disk with the cap counted as it arrives, never held in memory.
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_request, _payload, done) => done(null, undefined));
    scope.post('/api/upload', async (request, reply) => {
      const me = await signedIn(request, reply);
      if (!me) return reply;
      let name = '';
      try {
        name = decodeURIComponent(str(request.headers['x-file-name'], 512));
      } catch {
        /* unreadable name — refused by the extension check */
      }
      const ext = /\.[^.]+$/.exec(name)?.[0]?.toLowerCase() ?? '';
      if (!UPLOAD_EXT.test(ext)) return refuse(reply, 400, 'upload-type');
      const declared = Number(request.headers['content-length']);
      if (!Number.isFinite(declared) || declared <= 0) return refuse(reply, 411, 'upload-size');
      if (declared > MAX_UPLOAD) return refuse(reply, 413, 'upload-too-large');

      await mkdir(deps.uploadRoot, { recursive: true });
      const disk = await statfs(deps.uploadRoot);
      if (declared > disk.bavail * disk.bsize - deps.diskMinFreeBytes) return refuse(reply, 507, 'disk-full');

      const slot = await quota.reserve(me.id, declared);
      if (!('release' in slot)) return refuse(reply, 413, 'upload-quota', slot);

      const filename = `${randomUUID()}${ext}`;
      const part = join(deps.uploadRoot, `.${filename}.part`);
      let seen = 0;
      let over = false;
      const cap = new Transform({
        transform(chunk: Buffer, _enc, done) {
          seen += chunk.length;
          over = seen > declared;
          done(over ? new Error('over') : null, chunk);
        },
      });
      try {
        await pipeline(request.raw, cap, createWriteStream(part));
        await rename(part, join(deps.uploadRoot, filename));
        await store.recordUpload(filename, me.id, seen);
      } catch (error) {
        await rm(part, { force: true });
        if (over) return refuse(reply, 413, 'upload-too-large');
        deps.reportError(error, { event: 'upload' });
        return refuse(reply, 400, 'upload-interrupted');
      } finally {
        slot.release();
      }
      return { url: `/uploads/${filename}` };
    });
  });

  // ── admin: rooms only; who may enter at all is the sign-in's ──
  app.get('/api/admin', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    if (!me.admin) return refuse(reply, 404, 'not-found');
    const [rooms, counts] = await Promise.all([store.adminRooms(), store.adminCounts()]);
    return { rooms, counts, live: live.liveRooms() };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/rooms/:id', async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    if (!me.admin) return refuse(reply, 404, 'not-found');
    return { ok: await store.deleteRoom(request.params.id) };
  });
}

function guestCookie(deps: Pick<RouteDeps, 'guestCookie' | 'secureCookie'>, value: string, expires: Date): string {
  return [
    `${deps.guestCookie}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${expires.toUTCString()}`,
    ...(deps.secureCookie ? ['Secure'] : []),
  ].join('; ');
}

