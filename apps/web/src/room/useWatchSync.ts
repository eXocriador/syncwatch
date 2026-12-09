import { useCallback, useEffect, useRef, type RefObject } from 'react';
import {
  useMediaRemote,
  type MediaPlayerInstance,
  type MediaPlayEvent,
  type MediaPauseEvent,
  type MediaSeekedEvent,
  type MediaRateChangeEvent,
  type MediaTimeUpdateEventDetail,
} from '@vidstack/react';
import { getSocket } from '../socket';

interface SyncMsg {
  videoUrl: string | null;
  playing: boolean;
  position: number;
  rate: number;
  serverTime: number;
  by?: string;
  action?: string;
}

// Explicit user actions snap precisely; passive heartbeats only nudge on a big
// desync, and rarely — every seek on an HLS stream restarts the transcode and
// rebuffers, so we must not chase small drift on the 4s heartbeat.
const SNAP_THRESHOLD = 0.5; // explicit action → snap if off by this much
const HEARTBEAT_DESYNC = 3.0; // passive heartbeat → only fix drift larger than this
const HEARTBEAT_MIN_GAP = 10000; // ms between passive corrections
const SEEK_COOLDOWN = 4000; // ms after any playhead move to leave it alone
const BUFFER_GRACE = 1200; // ms a stall must persist before we make the room wait

const EMBED_ECHO_MS = 1500; // an iframe player reports what we applied this late, untrusted
const EMBED_JUMP_S = 2; // a time jump this large on an embed is a seek
const EXPLICIT = new Set(['seek', 'play', 'pause', 'video', 'resume-all']);

/**
 * Two-way watch-party sync bound to a Vidstack player.
 *
 * Outgoing: we only forward a play/pause/seek/rate change when the originating
 * event was a genuine user gesture (`isOriginTrusted()`). Programmatic changes
 * we make while applying remote state are untrusted, so they never echo back.
 * An embed (YouTube, Vimeo) is driven by its own controls inside the iframe, whose
 * events are never trusted: there a change outside the echo window counts.
 *
 * Incoming: the server is authoritative. We compute where playback *should* be
 * (server position + elapsed since the server's timestamp, adjusted by our
 * measured clock offset) and only seek when local drift exceeds the threshold.
 */
export function useWatchSync(
  playerRef: RefObject<MediaPlayerInstance | null>,
  roomId: string,
  onControl?: (info: { by: string; action: string }) => void,
  embed = false,
) {
  const remote = useMediaRemote(playerRef);
  const offsetRef = useRef(0); // estimated (serverClock - clientClock) in ms
  const applyingRef = useRef(false);
  // Embed only: until when events are echoes of what we applied, and what the room last said.
  const echoUntilRef = useRef(0);
  const roomPlayingRef = useRef(false);
  const tickRef = useRef<{ time: number; at: number } | null>(null);
  const lastSeekRef = useRef(0); // last time the playhead was moved (ms) — cooldown
  const lastCorrectionRef = useRef(0); // last passive heartbeat correction (ms)

  // Estimate clock offset via a ping/pong round-trip.
  useEffect(() => {
    const socket = getSocket();
    const onPong = ({ t0, serverTime }: { t0: number; serverTime: number }) => {
      const rtt = Date.now() - t0;
      offsetRef.current = serverTime + rtt / 2 - Date.now();
    };
    socket.on('time-pong', onPong);
    const ping = () => socket.emit('time-ping', { t0: Date.now() });
    ping();
    const iv = setInterval(ping, 15000);
    return () => {
      socket.off('time-pong', onPong);
      clearInterval(iv);
    };
  }, []);

  // Reconcile to authoritative state on every sync / heartbeat.
  useEffect(() => {
    const socket = getSocket();
    const onSync = (s: SyncMsg) => {
      const player = playerRef.current;
      if (!player) return;

      const now = Date.now();
      const clientNow = now + offsetRef.current;
      const elapsed = s.playing ? (clientNow - s.serverTime) / 1000 : 0;
      const target = Math.max(0, s.position + elapsed * (s.rate || 1));
      const drift = Math.abs(player.currentTime - target);
      const explicit = !!s.action && EXPLICIT.has(s.action);

      applyingRef.current = true;
      roomPlayingRef.current = s.playing;
      const moved = () => {
        echoUntilRef.current = now + EMBED_ECHO_MS;
      };
      try {
        if (Math.abs((player.playbackRate || 1) - (s.rate || 1)) > 0.01) {
          player.playbackRate = s.rate || 1;
          moved();
        }

        // Play/pause are cheap — always honor them.
        if (s.playing && player.paused) {
          remote.play();
          moved();
        } else if (!s.playing && !player.paused) {
          remote.pause();
          moved();
        }

        if (explicit) {
          // A user just acted (seek / new video / resume) — snap precisely.
          if (drift > SNAP_THRESHOLD) {
            remote.seek(target);
            lastSeekRef.current = now;
            moved();
          }
        } else {
          // Passive heartbeat — only rescue a large desync, and rarely, so we
          // never trigger an HLS transcode-restart while playback is fine.
          const cooling = now - lastSeekRef.current < SEEK_COOLDOWN;
          const recentlyCorrected = now - lastCorrectionRef.current < HEARTBEAT_MIN_GAP;
          if (s.playing && drift > HEARTBEAT_DESYNC && !cooling && !recentlyCorrected) {
            remote.seek(target);
            lastSeekRef.current = now;
            lastCorrectionRef.current = now;
            moved();
          }
        }
      } finally {
        window.setTimeout(() => {
          applyingRef.current = false;
        }, 80);
      }

      if (s.by && s.action && s.action !== 'video') onControl?.({ by: s.by, action: s.action });
    };
    socket.on('sync', onSync);
    return () => {
      socket.off('sync', onSync);
    };
  }, [playerRef, remote, onControl]);

  const send = useCallback(
    (action: string, trusted: boolean) => {
      if (applyingRef.current) return;
      const player = playerRef.current;
      if (!player) return;
      if (!trusted) {
        // The provider's own controls: an event outside our echo window that changes the room's state is a person's.
        if (!embed || Date.now() < echoUntilRef.current) return;
        if (action === 'play' && roomPlayingRef.current) return;
        if (action === 'pause' && !roomPlayingRef.current) return;
      }
      if (action === 'play' || action === 'pause') roomPlayingRef.current = action === 'play';
      if (action === 'seek') lastSeekRef.current = Date.now();
      getSocket().emit('control', {
        roomId,
        action,
        position: player.currentTime,
        rate: player.playbackRate,
      });
    },
    [playerRef, roomId, embed],
  );

  // Report buffering readiness, but only after a stall persists — a quick
  // seek-buffer shouldn't pause the whole room (that felt laggy). Readiness
  // returns immediately once playback can continue.
  const bufferTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reportedNotReady = useRef(false);
  const reportNotReadySoon = useCallback(() => {
    if (bufferTimer.current) return;
    bufferTimer.current = setTimeout(() => {
      bufferTimer.current = null;
      reportedNotReady.current = true;
      getSocket().emit('ready', { roomId, ready: false });
    }, BUFFER_GRACE);
  }, [roomId]);
  const reportReadyNow = useCallback(() => {
    if (bufferTimer.current) {
      clearTimeout(bufferTimer.current);
      bufferTimer.current = null;
    }
    if (reportedNotReady.current) {
      reportedNotReady.current = false;
      getSocket().emit('ready', { roomId, ready: true });
    }
  }, [roomId]);

  // Vidstack React event props: events without a detail get `(nativeEvent)`,
  // events with a detail get `(detail, nativeEvent)`. We only care about the
  // event's `isOriginTrusted` flag (true = real user gesture).
  return {
    onPlay: useCallback((e: MediaPlayEvent) => send('play', e.isOriginTrusted), [send]),
    onPause: useCallback((e: MediaPauseEvent) => send('pause', e.isOriginTrusted), [send]),
    onSeeked: useCallback(
      (_detail: number, e: MediaSeekedEvent) => send('seek', e.isOriginTrusted),
      [send],
    ),
    onRateChange: useCallback(
      (_detail: number, e: MediaRateChangeEvent) => send('rate', e.isOriginTrusted),
      [send],
    ),
    onTimeUpdate: useCallback(
      ({ currentTime }: MediaTimeUpdateEventDetail) => {
        // An embed's provider reports a seek made in its own controls only as a jump in time.
        const last = tickRef.current;
        const player = playerRef.current;
        tickRef.current = { time: currentTime, at: Date.now() };
        if (!embed || !last || !player) return;
        const expected = last.time + (player.paused ? 0 : ((Date.now() - last.at) / 1000) * (player.playbackRate || 1));
        if (Math.abs(currentTime - expected) > EMBED_JUMP_S) send('seek', false);
      },
      [embed, playerRef, send],
    ),
    onWaiting: reportNotReadySoon,
    onCanPlay: reportReadyNow,
    onPlaying: reportReadyNow,
  };
}
