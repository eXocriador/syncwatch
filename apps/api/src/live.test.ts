import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { createLive, parseSignal } from './live.js';
import { REACTION_LIMIT, VOICE_CAP, type TurnReply } from '@syncwatch/shared';
import { TURN_TTL_SEC, turnCredentialValid } from './turn.js';

// A real Socket.IO server with server/live.ts attached. `test-join` stands in for join-room's
// membership check: it is the only thing that fills joinedRooms.
let http: HttpServer;
let url: string;
const clients: ClientSocket[] = [];
const TURN = { secret: 'test-secret', urls: ['turn:turn.test:3478?transport=udp'] };
let clock = Date.UTC(2026, 10, 16, 12);

beforeAll(async () => {
  http = createServer();
  const io = new Server(http);
  const live = createLive(io, { turn: TURN, now: () => clock });
  io.use((socket, next) => {
    const { userId, name, guest } = socket.handshake.auth as { userId: string; name: string; guest?: boolean };
    socket.data.user = { id: userId, name, guest };
    next();
  });
  io.on('connection', (socket) => {
    const joinedRooms = new Set<string>();
    const user = socket.data.user;
    const roomLive = live.attach(socket, { userId: user.id, name: user.name, guest: !!user.guest, joinedRooms });
    socket.on('test-join', (roomId: string, ack: () => void) => {
      socket.join(roomId);
      joinedRooms.add(roomId);
      roomLive.joinedRoom(roomId);
      ack();
    });
    socket.on('test-leave', (roomId: string, ack: () => void) => {
      socket.leave(roomId);
      joinedRooms.delete(roomId);
      roomLive.leftRoom(roomId);
      ack();
    });
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterEach(() => {
  while (clients.length) clients.pop()!.disconnect();
});

afterAll(() => new Promise<void>((r) => http.close(() => r())));

let seq = 0;
async function person(room: string | null, userId = `u${++seq}`, guest = false) {
  const socket = connect(url, { auth: { userId, name: userId, guest }, transports: ['websocket'], forceNew: true });
  clients.push(socket);
  await new Promise<void>((r) => socket.once('connect', () => r()));
  if (room) await socket.emitWithAck('test-join', room);
  return socket;
}

/** Collects events of one name; `until` resolves at the first event matching. */
function inbox<T>(socket: ClientSocket, event: string) {
  const got: T[] = [];
  const waiters: Array<{ match: (v: T) => boolean; resolve: (v: T) => void }> = [];
  socket.on(event, (v: T) => {
    got.push(v);
    for (const w of [...waiters]) if (w.match(v)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(v);
    }
  });
  return {
    got,
    until(match: (v: T) => boolean) {
      const hit = got.find(match);
      if (hit) return Promise.resolve(hit);
      return new Promise<T>((resolve, reject) => {
        waiters.push({ match, resolve });
        setTimeout(() => reject(new Error(`no ${event}`)), 2000);
      });
    },
  };
}

type Peers = { roomId: string; peers: Array<{ sid: string; userId: string; muted: boolean }> };

async function inVoice(socket: ClientSocket, room: string, count: number) {
  const peers = inbox<Peers>(socket, 'voice-peers');
  socket.emit('voice-join', { roomId: room });
  await peers.until((p) => p.roomId === room && p.peers.some((x) => x.sid === socket.id) && p.peers.length === count);
}

// Socket.IO keeps order per connection, so once the marker that was sent last arrives,
// anything sent earlier and relayed would already be in the inbox.
const offer = (sdp: string) => ({ type: 'offer', sdp });

describe('reactions', () => {
  it('reach only the sender’s room, and only emojis from the set', async () => {
    const a1 = await person('A', 'ann');
    const a2 = await person('A');
    const b1 = await person('B');
    const inA = inbox<{ emoji: string; by: string }>(a2, 'reaction');
    const inB = inbox<{ emoji: string }>(b1, 'reaction');

    a1.emit('reaction', { roomId: 'B', emoji: '🔥' }); // not joined to B
    a1.emit('reaction', { roomId: 'A', emoji: '<img src=x>' });
    a1.emit('reaction', { roomId: 'A', emoji: '🔥' });
    const hit = await inA.until((r) => r.emoji === '🔥');

    expect(hit.by).toBe('ann');
    expect(inA.got).toHaveLength(1);
    b1.emit('reaction', { roomId: 'B', emoji: '❤️' });
    await inB.until((r) => r.emoji === '❤️');
    expect(inB.got.map((r) => r.emoji)).toEqual(['❤️']);
  });

  it('are rate-limited per person, across their tabs', async () => {
    const tab1 = await person('R', 'ola');
    const tab2 = await person('R', 'ola');
    const watcher = await person('R');
    const seen = inbox<{ emoji: string; by: string }>(watcher, 'reaction');

    for (let i = 0; i < REACTION_LIMIT.count + 4; i++) (i % 2 ? tab2 : tab1).emit('reaction', { roomId: 'R', emoji: '👏' });
    await seen.until(() => seen.got.length === REACTION_LIMIT.count);
    await new Promise((r) => setTimeout(r, 100));

    const other = await person('R', 'max');
    other.emit('reaction', { roomId: 'R', emoji: '🍿' });
    await seen.until((r) => r.by === 'max');
    expect(seen.got.filter((r) => r.by === 'ola')).toHaveLength(REACTION_LIMIT.count);
    expect(seen.got).toHaveLength(REACTION_LIMIT.count + 1);
  });
});

describe('voice signalling', () => {
  it('refuses to join voice in a room the socket has not joined', async () => {
    const outsider = await person(null);
    const errors = inbox<string>(outsider, 'voice-error');
    outsider.emit('voice-join', { roomId: 'V0' });
    expect(await errors.until(() => true)).toBe('not-in-room');
  });

  it(`stops at ${VOICE_CAP} speakers`, async () => {
    const room = 'CAP';
    for (let i = 1; i <= VOICE_CAP; i++) await inVoice(await person(room), room, i);
    const late = await person(room);
    const errors = inbox<string>(late, 'voice-error');
    late.emit('voice-join', { roomId: room });
    expect(await errors.until(() => true)).toBe('full');
  });

  it('relays only between voice peers of one room, with the sender set by the server', async () => {
    const a1 = await person('S1');
    const a2 = await person('S1');
    const listener = await person('S1'); // in the room, not in voice
    const b1 = await person('S2');
    await inVoice(a1, 'S1', 1);
    await inVoice(a2, 'S1', 2);
    await inVoice(b1, 'S2', 1);
    await a1.emitWithAck('test-join', 'S2'); // a member of both rooms, in voice in S1 only

    const toA2 = inbox<{ from: string; signal: { sdp: string } }>(a2, 'voice-signal');
    const toB1 = inbox<{ from: string; signal: { sdp: string } }>(b1, 'voice-signal');
    const toA1 = inbox<{ from: string; signal: { sdp: string } }>(a1, 'voice-signal');

    a1.emit('voice-signal', { roomId: 'S1', to: b1.id, signal: offer('cross-room') });
    a1.emit('voice-signal', { roomId: 'S2', to: b1.id, signal: offer('not in voice there') });
    b1.emit('voice-signal', { roomId: 'S1', to: a2.id, signal: offer('room not joined') });
    listener.emit('voice-signal', { roomId: 'S1', to: a1.id, signal: offer('listener') });
    a1.emit('voice-signal', { roomId: 'S1', to: a2.id, from: b1.id, signal: offer('spoofed from') });
    a1.emit('voice-signal', { roomId: 'S1', to: a2.id, signal: { type: 'offer', sdp: 'x'.repeat(20_000) } });
    a1.emit('voice-signal', { roomId: 'S1', to: a2.id, signal: { type: 'media', data: 'x' } });
    a1.emit('voice-signal', { roomId: 'S1', to: a2.id, signal: offer('marker') });
    a2.emit('voice-signal', { roomId: 'S1', to: a1.id, signal: offer('marker') });
    b1.emit('voice-signal', { roomId: 'S2', to: b1.id, signal: offer('self') });

    await toA2.until((m) => m.signal.sdp === 'marker');
    await toA1.until((m) => m.signal.sdp === 'marker');
    await new Promise((r) => setTimeout(r, 100));

    expect(toA2.got.map((m) => [m.from, m.signal.sdp])).toEqual([
      [a1.id, 'spoofed from'],
      [a1.id, 'marker'],
    ]);
    expect(toA1.got.map((m) => m.signal.sdp)).toEqual(['marker']);
    expect(toB1.got).toHaveLength(0);
  });

  it('drops a peer that leaves the room or disconnects', async () => {
    const a1 = await person('L');
    const a2 = await person('L');
    const a3 = await person('L');
    await inVoice(a1, 'L', 1);
    await inVoice(a2, 'L', 2);
    await inVoice(a3, 'L', 3);
    const seen = inbox<Peers>(a1, 'voice-peers');

    await a2.emitWithAck('test-leave', 'L');
    await seen.until((p) => p.peers.length === 2 && !p.peers.some((x) => x.sid === a2.id));
    a3.disconnect();
    await seen.until((p) => p.peers.length === 1);

    const toA2 = inbox<unknown>(a2, 'voice-signal');
    a1.emit('voice-signal', { roomId: 'L', to: a2.id, signal: offer('gone') });
    await new Promise((r) => setTimeout(r, 100));
    expect(toA2.got).toHaveLength(0);
  });

  it('carries mute state to the room', async () => {
    const a1 = await person('M');
    const a2 = await person('M');
    await inVoice(a1, 'M', 1);
    const seen = inbox<Peers>(a2, 'voice-peers');
    a1.emit('voice-mute', { muted: true });
    const p = await seen.until((x) => x.peers.some((y) => y.sid === a1.id && y.muted));
    expect(p.peers).toHaveLength(1);
  });
});

describe('TURN credentials', () => {
  const ask = (socket: ClientSocket, roomId: string) => socket.emitWithAck('voice-turn', { roomId }) as Promise<TurnReply>;

  it('are refused without a joined room, or in the room only, or for another room', async () => {
    const outsider = await person(null);
    const listener = await person('T1');
    const speaker = await person('T1');
    await inVoice(speaker, 'T1', 1);
    await speaker.emitWithAck('test-join', 'T2'); // a member of T2 too, but in voice in T1

    expect(await ask(outsider, 'T1')).toEqual({ error: 'not-in-voice' });
    expect(await ask(listener, 'T1')).toEqual({ error: 'not-in-voice' });
    expect(await ask(speaker, 'T2')).toEqual({ error: 'not-in-voice' });
    expect(await ask(speaker, 'T9')).toEqual({ error: 'not-in-voice' });
  });

  it('go to a member or guest in voice, signed for coturn, and expire', async () => {
    const guest = await person('T3', 'guest:g1', true);
    await inVoice(guest, 'T3', 1);
    const reply = await ask(guest, 'T3');
    if ('error' in reply) throw new Error(reply.error);
    const server = reply.iceServers[0]!;

    expect(server.urls).toEqual(TURN.urls);
    expect(server.username).toBe(`${clock / 1000 + TURN_TTL_SEC}:guest_g1`);
    expect(reply.expiresAt).toBe(clock / 1000 + TURN_TTL_SEC);
    expect(turnCredentialValid(TURN.secret, server.username, server.credential, clock)).toBe(true);
    expect(turnCredentialValid(TURN.secret, server.username, server.credential, clock + TURN_TTL_SEC * 1000 - 1)).toBe(true);
    expect(turnCredentialValid(TURN.secret, server.username, server.credential, clock + TURN_TTL_SEC * 1000)).toBe(false);
    expect(turnCredentialValid('other-secret', server.username, server.credential, clock)).toBe(false);
    expect(turnCredentialValid(TURN.secret, server.username.replace('guest_g1', 'someone'), server.credential, clock)).toBe(false);

    clock += 3_600_000;
    const later = await ask(guest, 'T3');
    if ('error' in later) throw new Error(later.error);
    expect(later.expiresAt).toBe(reply.expiresAt + 3600);
  });

  it('stop after leaving voice, and are rate-limited', async () => {
    const s = await person('T4');
    await inVoice(s, 'T4', 1);
    for (let i = 0; i < 6; i++) expect(await ask(s, 'T4')).toHaveProperty('iceServers');
    expect(await ask(s, 'T4')).toEqual({ error: 'busy' });
    s.emit('voice-leave');
    expect(await ask(s, 'T4')).toEqual({ error: 'not-in-voice' });
  });
});

describe('parseSignal', () => {
  it('keeps the fields WebRTC needs and nothing else', () => {
    expect(parseSignal({ type: 'answer', sdp: 'v=0', extra: 1 })).toEqual({ type: 'answer', sdp: 'v=0' });
    expect(
      parseSignal({ type: 'candidate', candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'u' } }),
    ).toEqual({ type: 'candidate', candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } });
    expect(parseSignal({ type: 'candidate', candidate: { candidate: 'c', sdpMid: 1, sdpMLineIndex: 0 } })).toBeNull();
    expect(parseSignal({ type: 'offer', sdp: '' })).toBeNull();
    expect(parseSignal(null)).toBeNull();
  });
});
