import { useEffect, useRef } from 'react';
import HLS from 'hls.js';
import {
  MediaPlayer,
  MediaProvider,
  Track,
  isHLSProvider,
  isYouTubeProvider,
  type MediaProviderAdapter,
  type MediaPlayerInstance,
} from '@vidstack/react';
import { DefaultVideoLayout, defaultLayoutIcons } from '@vidstack/react/player/layouts/default';
import '@vidstack/react/player/styles/default/theme.css';
import '@vidstack/react/player/styles/default/layouts/video.css';
import { isEmbedSource } from './embed';
import { useWatchSync } from './useWatchSync';

import type { SubtitleTrack } from '../api';

const YT_ORIGIN = /^https:\/\/www\.youtube(-nocookie)?\.com$/;
const YT_PLAYING = 1;
const YT_BUFFERING = 3;

export function Player({
  roomId,
  src,
  title,
  subtitles,
  onControl,
}: {
  roomId: string;
  src: string;
  title?: string;
  subtitles?: SubtitleTrack[];
  onControl?: (info: { by: string; action: string }) => void;
}) {
  const player = useRef<MediaPlayerInstance>(null);
  const embed = isEmbedSource(src);
  // An embed keeps its own controls (no Vidstack blocker or crop over the iframe), so its clicks arrive untrusted.
  const sync = useWatchSync(player, roomId, onControl, embed);

  // Vidstack takes a YouTube play it did not ask for as invalid: it mutes and pauses it, which would make YouTube's own
  // play button dead. Seen first (capture phase), such a play is turned into one Vidstack asked for; a paused player's
  // buffering report is held back, since Vidstack would read it as that same unasked play.
  useEffect(() => {
    if (!embed) return;
    const ours = new WeakSet<Event>();
    const onMessage = (e: MessageEvent) => {
      const media = player.current;
      const provider = media?.provider;
      if (ours.has(e) || !media?.paused || !isYouTubeProvider(provider) || !YT_ORIGIN.test(e.origin) || typeof e.data !== 'string') return;
      let message: { info?: { playerState?: number } };
      try {
        message = JSON.parse(e.data);
      } catch {
        return;
      }
      const state = message?.info?.playerState;
      if (state === YT_PLAYING) void provider.play().catch(() => {});
      else if (state === YT_BUFFERING && message.info) {
        e.stopImmediatePropagation();
        delete message.info.playerState;
        const copy = new MessageEvent('message', { data: JSON.stringify(message), origin: e.origin, source: e.source });
        ours.add(copy);
        window.dispatchEvent(copy);
      }
    };
    window.addEventListener('message', onMessage, true);
    return () => window.removeEventListener('message', onMessage, true);
  }, [embed]);

  // Use the bundled hls.js instead of Vidstack's default CDN fetch.
  const onProviderChange = (provider: MediaProviderAdapter | null) => {
    if (isHLSProvider(provider)) provider.library = HLS;
  };

  return (
    <MediaPlayer
      ref={player}
      src={src}
      title={title}
      playsInline
      controls={embed}
      streamType="on-demand"
      className="aspect-video w-full overflow-hidden rounded-xl bg-black"
      onProviderChange={onProviderChange}
      onPlay={sync.onPlay}
      onPause={sync.onPause}
      onSeeked={sync.onSeeked}
      onRateChange={sync.onRateChange}
      onWaiting={sync.onWaiting}
      onCanPlay={sync.onCanPlay}
      onPlaying={sync.onPlaying}
      onTimeUpdate={sync.onTimeUpdate}
    >
      <MediaProvider>
        {subtitles?.map((s) => (
          <Track
            key={s.src}
            src={s.src}
            kind="subtitles"
            label={s.label}
            type={s.type ?? 'vtt'}
            {...(s.language ? { language: s.language } : {})}
            {...(s.default ? { default: true } : {})}
          />
        ))}
      </MediaProvider>
      {!embed && <DefaultVideoLayout icons={defaultLayoutIcons} />}
    </MediaPlayer>
  );
}
