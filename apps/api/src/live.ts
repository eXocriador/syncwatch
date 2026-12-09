import type { Server, Socket } from 'socket.io';
import { createAttemptLimiter } from './ratelimit.js';
import { REACTION_EMOJIS, REACTION_LIMIT, VOICE_CAP, type TurnReply, type VoicePeer, type VoiceSignal } from '@syncwatch/shared';
import { turnCredentials, type TurnConfig } from './turn.js';

// Reactions and voice signalling. Only SDP and ICE candidates pass through here; media goes peer to peer.

const SDP_MAX = 16_000;
const CANDIDATE_MAX = 1_000;
// ICE trickles a few dozen candidates per peer; this only stops a flood.
const SIGNAL_LIMIT = { count: 300, windowMs: 10_000 };
// A client asks once per voice join and again before its credentials run out.
const TURN_LIMIT = { count: 6, windowMs: 60_000 };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function parseSignal(raw: unknown): VoiceSignal | null {
  if (!isObject(raw)) return null;
  if (raw.type === 'offer' || raw.type === 'answer') {
    if (typeof raw.sdp !== 'string' || raw.sdp.length === 0 || raw.sdp.length > SDP_MAX) return null;
    return { type: raw.type, sdp: raw.sdp };
  }
  if (raw.type === 'candidate' && isObject(raw.candidate)) {
    const { candidate, sdpMid, sdpMLineIndex } = raw.candidate;
    if (typeof candidate !== 'string' || candidate.length > CANDIDATE_MAX) return null;
    if (sdpMid !== null && (typeof sdpMid !== 'string' || sdpMid.length > 64)) return null;
    if (sdpMLineIndex !== null && (!Number.isInteger(sdpMLineIndex) || (sdpMLineIndex as number) < 0 || (sdpMLineIndex as number) > 16)) return null;
    return { type: 'candidate', candidate: { candidate, sdpMid: sdpMid as string | null, sdpMLineIndex: sdpMLineIndex as number | null } };
  }
  return null;
}

export function isReactionEmoji(v: unknown): v is string {
  return typeof v === 'string' && (REACTION_EMOJIS as readonly string[]).includes(v);
}

export interface LiveContext {
  userId: string;
  name: string;
  guest: boolean;
  /** The set `join-room` fills after its membership or invite check; read live, never copied. */
  joinedRooms: ReadonlySet<string>;
}

export function createLive(io: Server, opts: { turn?: TurnConfig; now?: () => number } = {}) {
  const voice = new Map<string, Map<string, VoicePeer>>(); // roomId → socket id → peer
  const voiceRoom = new Map<string, string>(); // socket id → roomId
  const reactionLimit = createAttemptLimiter(REACTION_LIMIT.count, REACTION_LIMIT.windowMs);
  const signalLimit = createAttemptLimiter(SIGNAL_LIMIT.count, SIGNAL_LIMIT.windowMs);
  const turnLimit = createAttemptLimiter(TURN_LIMIT.count, TURN_LIMIT.windowMs);
  let reactionSeq = 0;

  const peersOf = (roomId: string) => Array.from(voice.get(roomId)?.values() ?? []);
  const broadcastPeers = (roomId: string) => io.to(roomId).emit('voice-peers', { roomId, peers: peersOf(roomId) });

  function leaveVoice(sid: string) {
    const roomId = voiceRoom.get(sid);
    if (!roomId) return;
    voiceRoom.delete(sid);
    const peers = voice.get(roomId);
    peers?.delete(sid);
    if (peers?.size === 0) voice.delete(roomId);
    broadcastPeers(roomId);
  }

  function attach(socket: Socket, ctx: LiveContext) {
    const sid = socket.id;
    const inRoom = (roomId: unknown): roomId is string => typeof roomId === 'string' && ctx.joinedRooms.has(roomId);

    socket.on('reaction', (p: unknown) => {
      if (!isObject(p) || !inRoom(p.roomId) || !isReactionEmoji(p.emoji)) return;
      if (reactionLimit.state(ctx.userId).blocked) return;
      reactionLimit.note(ctx.userId);
      io.to(p.roomId).emit('reaction', { id: `${sid}-${++reactionSeq}`, emoji: p.emoji, by: ctx.name });
    });

    socket.on('voice-join', (p: unknown) => {
      if (!isObject(p) || !inRoom(p.roomId)) return socket.emit('voice-error', 'not-in-room');
      const roomId = p.roomId;
      if (voiceRoom.get(sid) !== roomId) {
        leaveVoice(sid);
        const peers = voice.get(roomId) ?? new Map<string, VoicePeer>();
        if (peers.size >= VOICE_CAP) return socket.emit('voice-error', 'full');
        peers.set(sid, { sid, userId: ctx.userId, name: ctx.name, ...(ctx.guest ? { guest: true } : {}), muted: p.muted === true });
        voice.set(roomId, peers);
        voiceRoom.set(sid, roomId);
      }
      broadcastPeers(roomId);
    });

    socket.on('voice-leave', () => leaveVoice(sid));

    socket.on('voice-mute', (p: unknown) => {
      const roomId = voiceRoom.get(sid);
      const peer = roomId ? voice.get(roomId)?.get(sid) : undefined;
      if (!roomId || !peer || !isObject(p) || typeof p.muted !== 'boolean') return;
      peer.muted = p.muted;
      broadcastPeers(roomId);
    });

    // Both ends must be in voice in the same room the sender names: a socket id from elsewhere is dropped.
    socket.on('voice-signal', (p: unknown) => {
      if (!isObject(p) || !inRoom(p.roomId) || typeof p.to !== 'string' || p.to === sid) return;
      if (voiceRoom.get(sid) !== p.roomId || !voice.get(p.roomId)?.has(p.to)) return;
      if (signalLimit.state(sid).blocked) return;
      signalLimit.note(sid);
      const signal = parseSignal(p.signal);
      if (!signal) return;
      io.to(p.to).emit('voice-signal', { from: sid, signal });
    });

    // TURN credentials only for a socket in voice in the room it names: join-room checked membership or invite.
    socket.on('voice-turn', (p: unknown, ack: unknown) => {
      if (typeof ack !== 'function') return;
      const reply = ack as (r: TurnReply) => void;
      if (!isObject(p) || !inRoom(p.roomId) || voiceRoom.get(sid) !== p.roomId) return reply({ error: 'not-in-voice' });
      if (!opts.turn) return reply({ error: 'off' });
      if (turnLimit.state(sid).blocked) return reply({ error: 'busy' });
      turnLimit.note(sid);
      const c = turnCredentials(opts.turn, ctx.userId, opts.now?.());
      reply({ iceServers: [{ urls: c.urls, username: c.username, credential: c.credential }], expiresAt: c.expiresAt });
    });

    socket.on('disconnect', () => {
      leaveVoice(sid);
      signalLimit.clear(sid);
      turnLimit.clear(sid);
    });

    return {
      joinedRoom(roomId: string) {
        socket.emit('voice-peers', { roomId, peers: peersOf(roomId) });
      },
      leftRoom(roomId: string) {
        if (voiceRoom.get(sid) === roomId) leaveVoice(sid);
      },
    };
  }

  return { attach, voicePeers: peersOf };
}
