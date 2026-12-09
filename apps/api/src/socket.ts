import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { AppAuth } from './auth.js';
import { guestPresenceId, guestSecretFrom, mayJoin, resolveGuest } from './guest.js';
import { mayPlaceInRoom } from './library.js';
import { createLive } from './live.js';
import { createAttemptLimiter } from './ratelimit.js';
import type { Store } from './store.js';
import { parseTurnUrls } from './turn.js';

// Authoritative, anchor-based playback: the server holds {playing, anchorPosition, anchorAt, rate} and every
// client computes the live position from it. Every event is untrusted input: shapes are checked here.

interface SubtitleTrack {
  src: string;
  label: string;
  language?: string;
  default?: boolean;
  type?: 'vtt' | 'srt';
}

interface RoomState {
  videoUrl: string | null;
  subtitles: SubtitleTrack[];
  playing: boolean;
  anchorPosition: number;
  anchorAt: number;
  rate: number;
  waitForAll: boolean;
  pausedForBuffer: boolean;
}

interface RoomUser {
  id: string;
  name: string;
  guest?: boolean;
}

interface Identity extends RoomUser {
  guestId?: string;
  guestRoomId?: string;
  inviteId?: string;
  expiresAt?: number;
  library?: boolean;
}

declare module 'socket.io' {
  interface SocketData {
    user: Identity;
  }
}

export interface LiveRoom {
  roomId: string;
  videoUrl: string | null;
  playing: boolean;
  position: number;
  subtitles: string[];
  users: RoomUser[];
}

const ACTIONS = new Set(['play', 'pause', 'seek', 'rate']);
const URL_MAX = 2048;
const POSITION_MAX = 7 * 24 * 3600;
// Per person (all their sockets): chat is written to the database and every event is sent to the whole room, so an
// invite link must not buy an unbounded stream of either.
const CHAT_LIMIT = { count: 10, windowMs: 10_000 };
const EVENT_LIMIT = { count: 60, windowMs: 10_000 };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;

function cleanTracks(raw: unknown): SubtitleTrack[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is SubtitleTrack => isObject(t) && typeof t.src === 'string' && t.src.length <= URL_MAX && typeof t.label === 'string')
    .slice(0, 12)
    .map((t) => ({
      src: t.src,
      label: t.label.slice(0, 64),
      ...(typeof t.language === 'string' ? { language: t.language.slice(0, 16) } : {}),
      ...(t.default === true ? { default: true } : {}),
      ...(t.type === 'srt' ? { type: 'srt' as const } : {}),
    }));
}

function livePosition(s: RoomState): number {
  if (!s.playing) return s.anchorPosition;
  return s.anchorPosition + ((Date.now() - s.anchorAt) / 1000) * s.rate;
}

function syncPayload(s: RoomState, extra?: { by?: string; action?: string }) {
  return {
    videoUrl: s.videoUrl,
    subtitles: s.subtitles,
    playing: s.playing,
    position: livePosition(s),
    rate: s.rate,
    waitForAll: s.waitForAll,
    serverTime: Date.now(),
    ...extra,
  };
}

export interface SocketDeps {
  auth: AppAuth;
  store: Store;
  siteHost: string;
  /** The app's own origin: a browser handshake from any other page is refused (the cookie alone would let it in). */
  siteOrigin: string;
  guestCookie: string;
  turn: { secret: string; urls: string } | null;
  reportError: (error: unknown, context: Record<string, unknown>) => void;
}

export function setupSocket(http: HttpServer, deps: SocketDeps) {
  const { auth, store, siteHost, guestCookie } = deps;
  const io = new Server(http, {
    path: '/socket.io',
    cors: { origin: false },
    maxHttpBufferSize: 64 * 1024,
    // Browsers always send Origin on a WebSocket and on a cross-origin request; a same-origin polling GET may omit it.
    allowRequest: (request, done) => {
      const origin = request.headers.origin;
      done(null, origin === undefined || origin === deps.siteOrigin);
    },
  });
  const chatLimit = createAttemptLimiter(CHAT_LIMIT.count, CHAT_LIMIT.windowMs);
  const eventLimit = createAttemptLimiter(EVENT_LIMIT.count, EVENT_LIMIT.windowMs);
  /** Counts one event of `userId`; false once over the limit (the event is dropped). */
  const allow = (limiter: typeof eventLimit, userId: string) => {
    if (limiter.state(userId).blocked) return false;
    limiter.note(userId);
    return true;
  };
  const rooms = new Map<string, RoomState>();
  const roomUsers = new Map<string, Map<string, RoomUser>>();
  const roomReady = new Map<string, Map<string, boolean>>();
  const guestOf = (cookie: string | undefined) => resolveGuest(store.guests, guestSecretFrom(cookie, guestCookie));

  io.use(async (socket, next) => {
    try {
      const cookie = socket.request.headers.cookie;
      // An account wins over a guest cookie left in the same browser.
      const principal = await auth.getPrincipal(socket.request.headers);
      if (principal) {
        socket.data.user = { id: principal.id, name: principal.name, library: principal.library };
        return next();
      }
      const guest = await guestOf(cookie);
      if (!guest) return next(new Error('unauthorized'));
      socket.data.user = {
        id: guestPresenceId(guest.id),
        name: guest.name,
        guest: true,
        guestId: guest.id,
        guestRoomId: guest.roomId,
        inviteId: guest.inviteId,
        expiresAt: guest.expiresAt.getTime(),
      };
      next();
    } catch (error) {
      deps.reportError(error, { event: 'socket.auth' });
      next(new Error('auth error'));
    }
  });

  const turnUrls = parseTurnUrls(deps.turn?.urls);
  const live = createLive(io, deps.turn && turnUrls.length ? { turn: { secret: deps.turn.secret, urls: turnUrls } } : {});

  const persist = (roomId: string, state: RoomState) => {
    if (state.videoUrl) store.savePosition(roomId, livePosition(state)).catch(() => {});
  };

  io.on('connection', (socket: Socket) => {
    const identity = socket.data.user;
    const { id: userId, name: userName } = identity;
    const isGuest = !!identity.guestId;
    const joinedRooms = new Set<string>();
    const roomLive = live.attach(socket, { userId, name: userName, guest: isGuest, joinedRooms });
    const inRoom = (roomId: unknown): roomId is string => typeof roomId === 'string' && joinedRooms.has(roomId);

    socket.on('join-room', async (roomId: unknown) => {
      try {
        if (!isId(roomId) || !allow(eventLimit, userId)) return;
        // Checked here, not just by the page: a socket can be opened against any room id. One message for every
        // refusal, so it does not tell which rooms exist.
        const room = isGuest
          ? mayJoin(identity, roomId, false)
            ? await store.roomBasics(roomId)
            : null
          : await store.memberRoom(roomId, userId);
        if (!room) return socket.emit('room-error', 'Room not found');
        // The invite may have been revoked, or the session signed out or ended by the identity provider, since the handshake.
        const stillThere = isGuest
          ? !!(await guestOf(socket.request.headers.cookie))
          : (await auth.getPrincipal(socket.request.headers))?.id === userId;
        if (!stillThere) {
          socket.emit('room-error', 'Room not found');
          return socket.disconnect(true);
        }

        socket.join(roomId);
        joinedRooms.add(roomId);
        if (!rooms.has(roomId)) {
          rooms.set(roomId, {
            videoUrl: room.videoUrl,
            subtitles: [],
            playing: false,
            anchorPosition: room.position ?? 0,
            anchorAt: Date.now(),
            rate: 1,
            waitForAll: false,
            pausedForBuffer: false,
          });
        }
        if (!roomUsers.has(roomId)) roomUsers.set(roomId, new Map());
        if (!roomReady.has(roomId)) roomReady.set(roomId, new Map());
        roomReady.get(roomId)!.set(socket.id, true);
        const users = roomUsers.get(roomId)!;
        users.set(userId, isGuest ? { id: userId, name: userName, guest: true } : { id: userId, name: userName });

        socket.emit('sync', syncPayload(rooms.get(roomId)!));
        io.to(roomId).emit('room-users', Array.from(users.values()));
        socket.emit('chat-history', await store.recentChat(roomId));
        roomLive.joinedRoom(roomId);
      } catch (error) {
        deps.reportError(error, { event: 'socket.join' });
      }
    });

    const maybeResumeAfterBuffer = (roomId: string) => {
      const state = rooms.get(roomId);
      const ready = roomReady.get(roomId);
      if (!state || !ready || !state.waitForAll || !state.pausedForBuffer) return;
      if (Array.from(ready.values()).every(Boolean)) {
        state.pausedForBuffer = false;
        state.playing = true;
        state.anchorAt = Date.now();
        io.to(roomId).emit('sync', syncPayload(state, { action: 'resume-all' }));
      }
    };

    const leaveRoom = (roomId: unknown) => {
      if (!inRoom(roomId)) return;
      socket.leave(roomId);
      joinedRooms.delete(roomId);
      roomLive.leftRoom(roomId);
      roomReady.get(roomId)?.delete(socket.id);
      const users = roomUsers.get(roomId);
      if (!users) return;
      // Another tab of the same person keeps them present.
      const stillHere = [...io.sockets.adapter.rooms.get(roomId) ?? []].some((sid) => io.sockets.sockets.get(sid)?.data.user?.id === userId);
      if (!stillHere) users.delete(userId);
      if (users.size === 0) {
        const state = rooms.get(roomId);
        if (state) persist(roomId, state);
        roomUsers.delete(roomId);
        rooms.delete(roomId);
        roomReady.delete(roomId);
      } else {
        io.to(roomId).emit('room-users', Array.from(users.values()));
        maybeResumeAfterBuffer(roomId);
      }
    };
    socket.on('leave-room', leaveRoom);

    // Broadcast to everyone, the sender too: applying your own state is a no-op and removes any echo loop.
    socket.on('control', (p: unknown) => {
      if (!isObject(p) || !inRoom(p.roomId) || typeof p.action !== 'string' || !ACTIONS.has(p.action) || !allow(eventLimit, userId)) return;
      const state = rooms.get(p.roomId);
      if (!state) return;
      const position = typeof p.position === 'number' && Number.isFinite(p.position) ? Math.min(Math.max(0, p.position), POSITION_MAX) : livePosition(state);
      state.anchorPosition = position;
      state.anchorAt = Date.now();
      if (p.action === 'play') state.playing = true;
      else if (p.action === 'pause') state.playing = false;
      else if (p.action === 'rate' && typeof p.rate === 'number' && Number.isFinite(p.rate)) state.rate = Math.min(Math.max(p.rate, 0.25), 4);
      io.to(p.roomId).emit('sync', syncPayload(state, { by: userName, action: p.action }));
    });

    socket.on('set-video', async (p: unknown) => {
      // A guest choosing the video would also choose which /media file guests may fetch.
      if (isGuest || !isObject(p) || !inRoom(p.roomId) || !allow(eventLimit, userId)) return;
      const roomId = p.roomId;
      const url = p.url;
      if (url !== null && (typeof url !== 'string' || url.length === 0 || url.length > URL_MAX)) return;
      const tracks = cleanTracks(p.subtitles);
      // The room's video is what its members and guests may then fetch: a library file only from a library member.
      if (!mayPlaceInRoom([url, ...tracks.map((t) => t.src)], !!identity.library, siteHost)) {
        socket.emit('video-refused', 'That video is not available to you.');
        return;
      }
      const state = rooms.get(roomId);
      if (!state) return;
      Object.assign(state, { videoUrl: url, subtitles: tracks, playing: false, pausedForBuffer: false, anchorPosition: 0, anchorAt: Date.now(), rate: 1 });
      store.saveVideo(roomId, url).catch((error) => deps.reportError(error, { event: 'socket.set-video' }));
      io.to(roomId).emit('sync', syncPayload(state, { by: userName, action: 'video' }));
    });

    socket.on('typing', (p: unknown) => {
      if (isObject(p) && inRoom(p.roomId) && allow(eventLimit, userId)) socket.to(p.roomId).emit('typing', { name: userName });
    });

    socket.on('ready', (p: unknown) => {
      if (!isObject(p) || !inRoom(p.roomId) || typeof p.ready !== 'boolean' || !allow(eventLimit, userId)) return;
      const state = rooms.get(p.roomId);
      const map = roomReady.get(p.roomId);
      if (!state || !map) return;
      map.set(socket.id, p.ready);
      if (!state.waitForAll) return;
      if (!p.ready && state.playing) {
        state.anchorPosition = livePosition(state);
        state.anchorAt = Date.now();
        state.playing = false;
        state.pausedForBuffer = true;
        io.to(p.roomId).emit('sync', syncPayload(state, { by: userName, action: 'wait' }));
      } else if (p.ready) {
        maybeResumeAfterBuffer(p.roomId);
      }
    });

    socket.on('set-wait-for-all', (p: unknown) => {
      if (!isObject(p) || !inRoom(p.roomId) || !allow(eventLimit, userId)) return;
      const state = rooms.get(p.roomId);
      if (!state) return;
      state.waitForAll = p.enabled === true;
      if (!state.waitForAll) state.pausedForBuffer = false;
      io.to(p.roomId).emit('sync', syncPayload(state, { by: userName, action: 'wait-toggle' }));
    });

    socket.on('time-ping', (p: unknown) => {
      if (isObject(p) && typeof p.t0 === 'number' && Number.isFinite(p.t0)) socket.emit('time-pong', { t0: p.t0, serverTime: Date.now() });
    });

    socket.on('chat', async (p: unknown) => {
      if (!isObject(p) || !inRoom(p.roomId) || typeof p.content !== 'string') return;
      const content = p.content.trim().slice(0, 500);
      if (!content || !allow(chatLimit, userId)) return;
      try {
        const message = await store.addChat(p.roomId, isGuest ? { guestId: identity.guestId! } : { userId }, content);
        io.to(p.roomId).emit('chat-message', message);
      } catch (error) {
        deps.reportError(error, { event: 'socket.chat' });
      }
    });

    socket.on('disconnect', () => {
      for (const roomId of [...joinedRooms]) leaveRoom(roomId);
    });
  });

  // Heartbeat: every room gets the authoritative state so drifted or reconnected clients snap back; the position
  // is persisted so a room resumes where it left off. Guests whose 12 h ran out are dropped.
  const timer = setInterval(() => {
    const now = Date.now();
    for (const socket of io.sockets.sockets.values()) {
      const expiresAt = socket.data.user?.expiresAt;
      if (expiresAt && expiresAt <= now) socket.disconnect(true);
    }
    for (const [roomId, state] of rooms) {
      io.to(roomId).emit('sync', syncPayload(state));
      persist(roomId, state);
    }
  }, 4000);

  return {
    io,
    liveRooms(): LiveRoom[] {
      return Array.from(rooms.entries()).map(([roomId, s]) => ({
        roomId,
        videoUrl: s.videoUrl,
        playing: s.playing,
        position: livePosition(s),
        subtitles: s.subtitles.map((t) => t.src),
        users: Array.from(roomUsers.get(roomId)?.values() ?? []),
      }));
    },
    /** Disconnects guests admitted by these invites (revoked by the owner). */
    endGuests(inviteIds: string[]) {
      const ended = new Set(inviteIds);
      for (const socket of io.sockets.sockets.values()) {
        const inviteId = socket.data.user?.inviteId;
        if (inviteId && ended.has(inviteId)) socket.disconnect(true);
      }
    },
    close() {
      clearInterval(timer);
      return new Promise<void>((resolve) => io.close(() => resolve()));
    },
  };
}

export type Live = ReturnType<typeof setupSocket>;

/** URLs a room plays right now: the DB row and the live state (subtitles live only there). */
export function playingUrls(live: Pick<Live, 'liveRooms'>, rows: { id: string; videoUrl: string | null }[]): string[] {
  const ids = new Set(rows.map((r) => r.id));
  const now = live.liveRooms().filter((r) => ids.has(r.roomId));
  return [...rows.map((r) => r.videoUrl), ...now.flatMap((r) => [r.videoUrl, ...r.subtitles])].filter((u): u is string => !!u);
}

