import { useCallback, useEffect, useRef, useState } from 'react';
import { getSocket } from '../socket';
import type { TurnReply, VoiceError, VoicePeer, VoiceSignal } from '@syncwatch/shared';

// TURN (syncwatch-turn) carries the pairs STUN cannot: symmetric NAT, blocked UDP. Its credentials come from
// `voice-turn` after joining voice; without them a pair that cannot connect directly still shows "no audio".
const STUN: RTCIceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
// A new connection asks again when the credentials have less than this left.
const TURN_RENEW_SEC = 15 * 60;
const SPEAKING_RMS = 0.015;
const SPEAKING_HOLD_MS = 350;
const LOCAL = 'local';

export type VoiceProblem = 'denied' | 'absent' | 'full' | 'failed';

export interface VoiceState {
  joined: boolean;
  joining: boolean;
  muted: boolean;
  /** Joined without a microphone: hears the others, sends nothing. */
  listenOnly: boolean;
  problem: VoiceProblem | null;
  /** Everyone in voice in this room, me included. */
  peers: VoicePeer[];
  speaking: ReadonlySet<string>; // socket ids
  unreachable: ReadonlySet<string>; // socket ids whose connection failed
  streams: ReadonlyMap<string, MediaStream>;
  mutedForMe: ReadonlySet<string>; // user ids
  mySid: string | undefined;
}

interface Meter {
  analyser: AnalyserNode;
  buf: Float32Array<ArrayBuffer>;
  lastLoud: number;
}

function micProblem(err: unknown): VoiceProblem {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'absent';
  return 'failed';
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));

export function useVoice(roomId: string) {
  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  const [muted, setMuted] = useState(false);
  const [listenOnly, setListenOnly] = useState(false);
  const [problem, setProblem] = useState<VoiceProblem | null>(null);
  const [peers, setPeers] = useState<VoicePeer[]>([]);
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(new Set());
  const [unreachable, setUnreachable] = useState<ReadonlySet<string>>(new Set());
  const [streams, setStreams] = useState<ReadonlyMap<string, MediaStream>>(new Map());
  const [mutedForMe, setMutedForMe] = useState<ReadonlySet<string>>(new Set());
  const [mySid, setMySid] = useState<string | undefined>();

  const joinedRef = useRef(false);
  const mutedRef = useRef(false);
  const localRef = useRef<MediaStream | null>(null);
  const pcs = useRef(new Map<string, RTCPeerConnection>());
  const pendingIce = useRef(new Map<string, RTCIceCandidateInit[]>());
  const audioCtx = useRef<AudioContext | null>(null);
  const meters = useRef(new Map<string, Meter>());
  const turn = useRef<{ servers: RTCIceServer[]; expiresAt: number } | null>(null);
  const turnAsk = useRef<Promise<void> | null>(null);

  const send = useCallback(
    (to: string, signal: VoiceSignal) => getSocket().emit('voice-signal', { roomId, to, signal }),
    [roomId],
  );

  // Never rejects: no credentials means STUN only.
  const ensureTurn = useCallback(() => {
    const t = turn.current;
    if (t && t.expiresAt - Date.now() / 1000 > TURN_RENEW_SEC) return Promise.resolve();
    turnAsk.current ??= getSocket()
      .timeout(5_000)
      .emitWithAck('voice-turn', { roomId })
      .then((r: TurnReply) => {
        if ('iceServers' in r) turn.current = { servers: r.iceServers, expiresAt: r.expiresAt };
      })
      .catch(() => {})
      .finally(() => {
        turnAsk.current = null;
      });
    return turnAsk.current;
  }, [roomId]);

  const meter = useCallback((sid: string, stream: MediaStream) => {
    const ctx = audioCtx.current;
    if (!ctx || meters.current.has(sid) || stream.getAudioTracks().length === 0) return;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    meters.current.set(sid, { analyser, buf: new Float32Array(analyser.fftSize), lastLoud: 0 });
  }, []);

  const dropPeer = useCallback((sid: string) => {
    pcs.current.get(sid)?.close();
    pcs.current.delete(sid);
    pendingIce.current.delete(sid);
    meters.current.delete(sid);
    setStreams((m) => {
      if (!m.has(sid)) return m;
      const next = new Map(m);
      next.delete(sid);
      return next;
    });
    setUnreachable((s) => (s.has(sid) ? new Set([...s].filter((x) => x !== sid)) : s));
  }, []);

  const peerConnection = useCallback(
    (sid: string) => {
      const existing = pcs.current.get(sid);
      if (existing) return existing;
      const pc = new RTCPeerConnection({ iceServers: [...STUN, ...(turn.current?.servers ?? [])] });
      pcs.current.set(sid, pc);
      pc.onicecandidate = (e) => {
        if (!e.candidate) return;
        const { candidate, sdpMid, sdpMLineIndex } = e.candidate.toJSON();
        send(sid, { type: 'candidate', candidate: { candidate: candidate ?? '', sdpMid: sdpMid ?? null, sdpMLineIndex: sdpMLineIndex ?? null } });
      };
      pc.ontrack = (e) => {
        const stream = e.streams[0] ?? new MediaStream([e.track]);
        setStreams((m) => new Map(m).set(sid, stream));
        meter(sid, stream);
      };
      pc.onconnectionstatechange = () => {
        const failed = pc.connectionState === 'failed';
        setUnreachable((s) => {
          if (failed === s.has(sid)) return s;
          return failed ? new Set(s).add(sid) : new Set([...s].filter((x) => x !== sid));
        });
      };
      return pc;
    },
    [meter, send],
  );

  const flushIce = async (sid: string, pc: RTCPeerConnection) => {
    const queued = pendingIce.current.get(sid) ?? [];
    pendingIce.current.delete(sid);
    for (const c of queued) await pc.addIceCandidate(c).catch(() => {});
  };

  // The lower socket id offers, so two peers never offer to each other at once.
  const call = useCallback(
    async (sid: string) => {
      await ensureTurn();
      if (!joinedRef.current || pcs.current.has(sid)) return;
      const pc = peerConnection(sid);
      const track = localRef.current?.getAudioTracks()[0];
      if (track) pc.addTrack(track, localRef.current!);
      else pc.addTransceiver('audio', { direction: 'recvonly' });
      await pc.setLocalDescription(await pc.createOffer());
      send(sid, { type: 'offer', sdp: pc.localDescription!.sdp });
    },
    [peerConnection, send, ensureTurn],
  );

  const onSignal = useCallback(
    async ({ from, signal }: { from: string; signal: VoiceSignal }) => {
      if (!joinedRef.current) return;
      try {
        if (signal.type === 'offer') {
          // Candidates that arrive meanwhile wait in pendingIce: the connection does not exist yet.
          if (!pcs.current.has(from)) await ensureTurn();
          if (!joinedRef.current) return;
          const pc = peerConnection(from);
          await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
          const track = localRef.current?.getAudioTracks()[0];
          const tr = pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio');
          if (track && tr) {
            await tr.sender.replaceTrack(track);
            tr.direction = 'sendrecv';
          }
          await pc.setLocalDescription(await pc.createAnswer());
          send(from, { type: 'answer', sdp: pc.localDescription!.sdp });
          await flushIce(from, pc);
        } else if (signal.type === 'answer') {
          const pc = pcs.current.get(from);
          if (!pc || pc.signalingState !== 'have-local-offer') return;
          await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
          await flushIce(from, pc);
        } else if (signal.type === 'candidate') {
          const pc = pcs.current.get(from);
          if (pc?.remoteDescription) await pc.addIceCandidate(signal.candidate).catch(() => {});
          else pendingIce.current.set(from, [...(pendingIce.current.get(from) ?? []), signal.candidate]);
        }
      } catch {
        setUnreachable((s) => new Set(s).add(from));
      }
    },
    [peerConnection, send, ensureTurn],
  );

  const teardown = useCallback(() => {
    for (const sid of [...pcs.current.keys()]) dropPeer(sid);
    localRef.current?.getTracks().forEach((t) => t.stop());
    localRef.current = null;
    turn.current = null;
    meters.current.clear();
    audioCtx.current?.close().catch(() => {});
    audioCtx.current = null;
    joinedRef.current = false;
    setJoined(false);
    setListenOnly(false);
    setSpeaking(new Set());
    setStreams(new Map());
    setUnreachable(new Set());
  }, [dropPeer]);

  useEffect(() => {
    const socket = getSocket();

    const onPeers = ({ roomId: r, peers: list }: { roomId: string; peers: VoicePeer[] }) => {
      if (r !== roomId) return;
      setPeers(list);
      setMySid(socket.id);
      if (!joinedRef.current || !socket.id) return;
      // A reconnect gives a new socket id that is not in voice yet: join again.
      if (!list.some((p) => p.sid === socket.id)) {
        for (const sid of [...pcs.current.keys()]) dropPeer(sid);
        socket.emit('voice-join', { roomId, muted: mutedRef.current });
        return;
      }
      const present = new Set(list.map((p) => p.sid));
      for (const sid of [...pcs.current.keys()]) if (!present.has(sid)) dropPeer(sid);
      for (const p of list) {
        if (p.sid !== socket.id && p.sid > socket.id && !pcs.current.has(p.sid)) {
          call(p.sid).catch(() => setUnreachable((s) => new Set(s).add(p.sid)));
        }
      }
    };
    const onError = (err: VoiceError) => {
      setJoining(false);
      setProblem(err === 'full' ? 'full' : 'failed');
      teardown();
    };

    socket.on('voice-peers', onPeers);
    socket.on('voice-signal', onSignal);
    socket.on('voice-error', onError);

    const tick = setInterval(() => {
      if (!joinedRef.current) return;
      const now = Date.now();
      const next = new Set<string>();
      for (const [sid, m] of meters.current) {
        if (sid === LOCAL && mutedRef.current) continue;
        m.analyser.getFloatTimeDomainData(m.buf);
        let sum = 0;
        for (const v of m.buf) sum += v * v;
        if (Math.sqrt(sum / m.buf.length) > SPEAKING_RMS) m.lastLoud = now;
        if (now - m.lastLoud < SPEAKING_HOLD_MS && socket.id) next.add(sid === LOCAL ? socket.id : sid);
      }
      setSpeaking((prev) => (sameSet(prev, next) ? prev : next));
    }, 120);

    return () => {
      clearInterval(tick);
      socket.off('voice-peers', onPeers);
      socket.off('voice-signal', onSignal);
      socket.off('voice-error', onError);
      if (joinedRef.current) socket.emit('voice-leave');
      teardown();
    };
  }, [roomId, call, onSignal, dropPeer, teardown]);

  const join = useCallback(
    async (opts?: { listenOnly?: boolean }) => {
      if (joinedRef.current) return;
      setProblem(null);
      setJoining(true);
      let stream: MediaStream | null = null;
      if (!opts?.listenOnly) {
        try {
          if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotFoundError');
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          });
        } catch (err) {
          setJoining(false);
          setProblem(micProblem(err));
          return;
        }
      }
      const socket = getSocket();
      localRef.current = stream;
      audioCtx.current = new AudioContext();
      if (stream) meter(LOCAL, stream);
      joinedRef.current = true;
      mutedRef.current = false;
      setMuted(false);
      setListenOnly(!stream);
      setJoined(true);
      setJoining(false);
      socket.emit('voice-join', { roomId, muted: false });
      // Sent after voice-join on the same connection, so the server already has this socket in voice.
      void ensureTurn();
    },
    [roomId, meter, ensureTurn],
  );

  const leave = useCallback(() => {
    if (!joinedRef.current) return;
    getSocket().emit('voice-leave');
    teardown();
  }, [teardown]);

  const toggleMute = useCallback(() => {
    const track = localRef.current?.getAudioTracks()[0];
    if (!track) return;
    const next = !mutedRef.current;
    mutedRef.current = next;
    track.enabled = !next;
    setMuted(next);
    getSocket().emit('voice-mute', { muted: next });
  }, []);

  const toggleMuteFor = useCallback((userId: string) => {
    setMutedForMe((s) => (s.has(userId) ? new Set([...s].filter((x) => x !== userId)) : new Set(s).add(userId)));
  }, []);

  const dismissProblem = useCallback(() => setProblem(null), []);

  const state: VoiceState = { joined, joining, muted, listenOnly, problem, peers, speaking, unreachable, streams, mutedForMe, mySid };
  return { ...state, join, leave, toggleMute, toggleMuteFor, dismissProblem };
}
