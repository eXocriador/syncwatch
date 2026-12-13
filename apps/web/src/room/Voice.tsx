import { useEffect, useRef } from 'react';
import { Headphones, Mic, MicOff, PhoneOff, Volume2, VolumeX, WifiOff } from 'lucide-react';
import { Button } from '../ui/Button';
import { cn } from '../ui/util';
import { VOICE_CAP } from '@syncwatch/shared';
import { useI18n } from '../strings';
import type { useVoice } from './useVoice';
import { Tooltip } from '../ui/tooltip';

type Voice = ReturnType<typeof useVoice>;

interface Person {
  id: string;
  name: string;
  guest?: boolean;
}


/** One hidden <audio> per remote peer; muting someone for me is muting their element. */
export function VoiceAudio({ voice }: { voice: Voice }) {
  return (
    <>
      {[...voice.streams].map(([sid, stream]) => {
        const userId = voice.peers.find((p) => p.sid === sid)?.userId;
        return <RemoteAudio key={sid} stream={stream} muted={!!userId && voice.mutedForMe.has(userId)} />;
      })}
    </>
  );
}

function RemoteAudio({ stream, muted }: { stream: MediaStream; muted: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  // A live voice stream between people in the room (WebRTC): there is no caption track to give it.
  // oxlint-disable-next-line jsx-a11y/media-has-caption
  return <audio ref={ref} autoPlay muted={muted} data-voice-audio />;
}

export function PresencePill({ person, me, voice }: { person: Person; me: boolean; voice: Voice }) {
  const { t } = useI18n();
  const sids = voice.peers.filter((p) => p.userId === person.id);
  const inVoice = sids.length > 0;
  const speaking = sids.some((p) => voice.speaking.has(p.sid) && !p.muted);
  const muted = inVoice && sids.every((p) => p.muted);
  const unreachable = !me && voice.joined && sids.length > 0 && sids.every((p) => voice.unreachable.has(p.sid));
  const silencedForMe = voice.mutedForMe.has(person.id);
  const canSilence = !me && voice.joined && inVoice;

  return (
    <span
      data-person={person.name}
      data-speaking={speaking || undefined}
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-full border pl-2.5 text-sm transition-[box-shadow,border-color] duration-150',
        canSilence ? 'pr-1' : 'pr-2.5',
        me ? 'border-accent/40 bg-accent/10 text-accent-soft' : 'border-border bg-elevated text-muted',
        speaking && 'border-live/70 shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-live)_28%,transparent)]',
      )}
    >
      {inVoice &&
        (unreachable ? (
          <WifiOff className="h-3.5 w-3.5 text-danger" aria-label={t.voice.noAudio} />
        ) : muted ? (
          <MicOff className="h-3.5 w-3.5 text-subtle" aria-label={t.voice.muted} />
        ) : (
          <Mic className={cn('h-3.5 w-3.5', speaking ? 'text-live' : 'text-subtle')} aria-label={t.voice.inVoice} />
        ))}
      <Tooltip text={unreachable ? t.voice.noAudioTitle : person.name}>
        <span className="max-w-[9rem] truncate">
          {person.name}
        </span>
      </Tooltip>
      {person.guest && (
        <Tooltip text={t.room.guestTitle}>
          <span className="text-subtle">
            {t.room.guest}
          </span>
        </Tooltip>
      )}
      {canSilence && (
        <Tooltip text={silencedForMe ? t.voice.unmuteFor(person.name) : t.voice.muteFor(person.name)}>
          <button
            type="button"
            onClick={() => voice.toggleMuteFor(person.id)}
            aria-pressed={silencedForMe}
            aria-label={silencedForMe ? t.voice.unmuteFor(person.name) : t.voice.muteFor(person.name)}
            className={cn(
              'relative flex h-6 w-6 items-center justify-center rounded-full transition-colors after:absolute after:-inset-2 hover:bg-border-strong hover:text-fg',
              silencedForMe ? 'text-danger' : 'text-subtle',
            )}
          >
            {silencedForMe ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
        </Tooltip>
      )}
    </span>
  );
}

export function VoiceBar({ voice }: { voice: Voice }) {
  const { t } = useI18n();
  const full = !voice.joined && voice.peers.length >= VOICE_CAP;

  if (voice.joined) {
    return (
      <div className="mt-3 flex gap-2">
        {voice.listenOnly ? (
          <span className="flex h-10 flex-1 items-center gap-2 rounded-lg border border-border bg-elevated px-3 text-sm text-muted">
            <Headphones className="h-4 w-4" /> {t.voice.listening}
          </span>
        ) : (
          <Button
            onClick={voice.toggleMute}
            variant={voice.muted ? 'danger' : 'outline'}
            aria-pressed={voice.muted}
            className="flex-1 justify-center"
          >
            {voice.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            {voice.muted ? t.voice.unmute : t.voice.mute}
          </Button>
        )}
        <Tooltip text={t.voice.leave}>
          <Button onClick={voice.leave} variant="outline" className="shrink-0" aria-label={t.voice.leave}>
            <PhoneOff className="h-4 w-4" />
          </Button>
        </Tooltip>
      </div>
    );
  }

  const micMissing = voice.problem === 'denied' || voice.problem === 'absent';
  return (
    <div className="mt-3 space-y-2">
      <Button
        onClick={() => voice.join()}
        variant="outline"
        disabled={voice.joining || full}
        className="w-full justify-center"
      >
        <Headphones className="h-4 w-4" />
        {voice.joining ? t.voice.joining : full ? t.voice.isFull : t.voice.join}
      </Button>
      {voice.problem && (
        <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-danger">
          {voice.problem === 'full' ? t.voice.full(VOICE_CAP) : t.voice[voice.problem]}
          {micMissing && (
            <button type="button" onClick={() => voice.join({ listenOnly: true })} className="text-accent-soft hover:underline">
              {t.voice.listenOnly}
            </button>
          )}
        </p>
      )}
    </div>
  );
}
