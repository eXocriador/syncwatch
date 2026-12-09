import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import type { AppAuth, Principal } from './auth.js';
import { setupSocket, type Live } from './socket.js';
import type { Store } from './store.js';

// setupSocket on a real HTTP server, with a stand-in sign-in (cookie `sess=<id>` is that person, a member of every
// room) and a store that keeps chat in memory.
const SITE = 'http://app.example';
let http: HttpServer;
let live: Live;
let url: string;
const clients: ClientSocket[] = [];
const chat: string[] = [];

const person = (id: string): Principal =>
  ({ sessionId: id, userId: id, sub: id, id, name: id, email: `${id}@example.com`, level: 'member', admin: false, library: false }) as Principal;

beforeAll(async () => {
  const auth = {
    getPrincipal: async (h: Record<string, string | undefined>) => {
      const id = /sess=(\w+)/.exec(h.cookie ?? '')?.[1];
      return id ? person(id) : null;
    },
  } as unknown as AppAuth;
  const store = {
    guests: { guestByTokenHash: async () => null },
    memberRoom: async (roomId: string) => ({ id: roomId, videoUrl: null, position: 0 }),
    recentChat: async () => [],
    addChat: async (_roomId: string, _author: unknown, content: string) => {
      chat.push(content);
      return { id: String(chat.length), content };
    },
    savePosition: async () => {},
    saveVideo: async () => {},
  } as unknown as Store;
  http = createServer();
  live = setupSocket(http, { auth, store, siteHost: 'app.example', siteOrigin: SITE, guestCookie: 'syncwatch_guest', turn: null, reportError: () => {} });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterEach(() => {
  while (clients.length) clients.pop()!.disconnect();
  chat.length = 0;
});

afterAll(async () => {
  await live.close();
  await new Promise<void>((r) => http.close(() => r()));
});

function open(headers: Record<string, string>) {
  const socket = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: headers });
  clients.push(socket);
  return new Promise<{ socket: ClientSocket; ok: boolean }>((resolve) => {
    socket.once('connect', () => resolve({ socket, ok: true }));
    socket.once('connect_error', () => resolve({ socket, ok: false }));
  });
}

async function inRoom(id: string, room: string) {
  const { socket, ok } = await open({ cookie: `sess=${id}`, origin: SITE });
  expect(ok).toBe(true);
  const synced = new Promise((r) => socket.once('sync', r));
  socket.emit('join-room', room);
  await synced;
  return socket;
}

/** Resolves once the server has answered a ping sent after everything else: one socket's events run in order. */
const handled = (socket: ClientSocket) =>
  new Promise<void>((resolve) => {
    socket.once('time-pong', () => resolve());
    socket.emit('time-ping', { t0: Date.now() });
  });

describe('the socket handshake', () => {
  it('refuses a session cookie sent from another origin (a page on a sibling host)', async () => {
    expect((await open({ cookie: 'sess=alice', origin: 'https://evil.example' })).ok).toBe(false);
    expect((await open({ cookie: 'sess=alice', origin: 'http://app.example.evil.example' })).ok).toBe(false);
  });

  it("accepts the app's own origin, and a client that sends none", async () => {
    expect((await open({ cookie: 'sess=alice', origin: SITE })).ok).toBe(true);
    expect((await open({ cookie: 'sess=alice' })).ok).toBe(true);
  });

  it('still refuses no session from the right origin', async () => {
    expect((await open({ origin: SITE })).ok).toBe(false);
  });
});

describe('event limits', () => {
  it('stores and relays at most 10 chat messages per person in 10 s', async () => {
    const socket = await inRoom('bob', 'room-chat');
    const relayed: unknown[] = [];
    socket.on('chat-message', (m) => relayed.push(m));
    for (let i = 0; i < 25; i++) socket.emit('chat', { roomId: 'room-chat', content: `m${i}` });
    await handled(socket);
    await expect.poll(() => relayed.length).toBe(10);
    expect(chat).toHaveLength(10);
    expect(relayed).toHaveLength(10);
  });

  it('the chat limit is per person, across their sockets', async () => {
    const one = await inRoom('carol', 'room-tabs');
    const two = await inRoom('carol', 'room-tabs');
    for (let i = 0; i < 8; i++) one.emit('chat', { roomId: 'room-tabs', content: `a${i}` });
    for (let i = 0; i < 8; i++) two.emit('chat', { roomId: 'room-tabs', content: `b${i}` });
    await Promise.all([handled(one), handled(two)]);
    await expect.poll(() => chat.length).toBe(10);
    expect(chat).toHaveLength(10);
  });

  it('relays at most 60 playback controls per person in 10 s', async () => {
    const socket = await inRoom('dave', 'room-flood');
    let controls = 0;
    socket.on('sync', (s: { action?: string }) => {
      if (s.action === 'pause') controls += 1;
    });
    for (let i = 0; i < 100; i++) socket.emit('control', { roomId: 'room-flood', action: 'pause', position: i });
    await handled(socket);
    // join-room counted one event against the same limit.
    expect(controls).toBe(59);
  });
});
