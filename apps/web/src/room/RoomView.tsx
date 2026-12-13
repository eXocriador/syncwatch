import { lazy, Suspense, useEffect, useRef, useState, useCallback, type FormEvent } from 'react';
import { Send, Upload, Users, Film, FolderOpen, Play, Clapperboard } from 'lucide-react';
import { cn, errorCode } from '../ui/util';
import { api, type LibraryEntry, type RoomInfo, type SubtitleTrack } from '../api';
import { getSocket } from '../socket';
import { useI18n } from '../strings';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import { RoomAccess } from './RoomAccess';
import { ReactionBar, ReactionLane, ReactionLayer } from './Reactions';
import { isEmbedSource } from './embed';
import { PresencePill, VoiceAudio, VoiceBar } from './Voice';
import { useVoice } from './useVoice';
import { Tooltip } from '../ui/tooltip';
import { formatDate } from '../ui/format';

interface RoomProps {
  room: RoomInfo;
  /** `guest`: in by link, without an account — watches and chats, picks no video. `library`: admin or owner level, on an instance with a library. */
  currentUser: { id: string; name: string; guest?: boolean; library?: boolean };
}

interface RoomUser {
  id: string;
  name: string;
  guest?: boolean;
}

interface ChatMessage {
  id: string;
  content: string;
  createdAt: string | Date;
  user: RoomUser;
}

interface Toast {
  id: number;
  text: string;
  leaving?: boolean;
}

function sameTracks(a: SubtitleTrack[], b: SubtitleTrack[]) {
  return a.length === b.length && a.every((t, i) => t.src === b[i]?.src);
}

// Vidstack and hls.js are the heaviest part of the app and only a room draws them: their own chunk, started by the router.
const Player = lazy(() => import('./Player').then((m) => ({ default: m.Player })));
/** A short test pattern shipped with the app (public/sample/), so a new instance has something to play. */
const SAMPLE_CLIP = '/sample/sample.webm';

export function RoomView({ room, currentUser }: RoomProps) {
  const { t } = useI18n();
  const chatRef = useRef<HTMLDivElement>(null);

  const [videoUrl, setVideoUrl] = useState<string | null>(room.videoUrl);
  // YouTube and Vimeo players may carry nothing on top: reactions and notes go under the frame instead.
  const embed = !!videoUrl && isEmbedSource(videoUrl);
  const [subtitles, setSubtitles] = useState<SubtitleTrack[]>([]);
  const [waitForAll, setWaitForAll] = useState(true);
  const [typingName, setTypingName] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [users, setUsers] = useState<RoomUser[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [uploading, setUploading] = useState(false);
  // null until the first connection: nothing has been lost yet, so nothing is "reconnecting".
  const [connected, setConnected] = useState<boolean | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const closeLibrary = useCallback(() => setLibraryOpen(false), []);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const voice = useVoice(room.id);

  const pushToast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x))), 2440);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2600);
  }, []);

  const onControl = useCallback(
    ({ by, action }: { by: string; action: string }) => {
      if (by === currentUser.name) return; // don't toast my own actions
      const verb = t.room.did[action];
      if (verb) pushToast(`${by} ${verb}`);
    },
    [currentUser.name, pushToast, t],
  );

  useEffect(() => {
    const socket = getSocket();

    // Phones drop and re-establish the socket constantly (network switches,
    // tab backgrounding). Re-send join-room on every connect so messages keep
    // flowing for that client.
    const onConnect = () => {
      setConnected(true);
      socket.emit('join-room', room.id);
    };
    // A guest whose link was revoked or ran out: the page then says so.
    const onDisconnect = (reason: string) => {
      setConnected(false);
      if (currentUser.guest && reason === 'io server disconnect') window.location.reload();
    };
    const onConnectError = (err: Error) => {
      if (currentUser.guest && err.message === 'unauthorized') window.location.reload();
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    if (socket.connected) onConnect();

    socket.on('sync', (s: { videoUrl: string | null; subtitles?: SubtitleTrack[]; waitForAll?: boolean; by?: string; action?: string }) => {
      setVideoUrl((prev) => (prev === s.videoUrl ? prev : s.videoUrl));
      if (s.subtitles) setSubtitles((prev) => (sameTracks(prev, s.subtitles!) ? prev : s.subtitles!));
      if (typeof s.waitForAll === 'boolean') setWaitForAll(s.waitForAll);
      if (s.action === 'wait' && s.by && s.by !== currentUser.name) pushToast(t.room.waitingFor(s.by));
    });
    socket.on('room-users', setUsers);
    socket.on('video-refused', pushToast);
    socket.on('chat-history', setMessages);
    socket.on('chat-message', (msg: ChatMessage) => setMessages((m) => [...m, msg]));

    let typingTimer: ReturnType<typeof setTimeout>;
    socket.on('typing', ({ name }: { name: string }) => {
      setTypingName(name);
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => setTypingName(null), 2200);
    });

    return () => {
      socket.emit('leave-room', room.id);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('sync');
      socket.off('room-users');
      socket.off('video-refused');
      socket.off('chat-history');
      socket.off('chat-message');
      socket.off('typing');
      clearTimeout(typingTimer);
    };
  }, [room.id, currentUser.name, currentUser.guest, pushToast, t]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const setVideo = (url: string, subs: SubtitleTrack[] = []) =>
    getSocket().emit('set-video', { roomId: room.id, url, subtitles: subs });

  const lastTypingRef = useRef(0);
  const emitTyping = () => {
    const now = Date.now();
    if (now - lastTypingRef.current < 1200) return;
    lastTypingRef.current = now;
    getSocket().emit('typing', { roomId: room.id });
  };

  const toggleWaitForAll = () =>
    getSocket().emit('set-wait-for-all', { roomId: room.id, enabled: !waitForAll });

  const handleSetUrl = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setVideo(trimmed);
    setUrlInput('');
  };

  const handlePickLibrary = (entry: LibraryEntry) => {
    setVideo(entry.video, entry.subtitles);
    setLibraryOpen(false);
  };

  const handleUpload = async (file: File) => {
    setUploading(true);
    try {
      setVideo((await api.upload(file)).url);
    } catch (err) {
      pushToast(t.upload[errorCode(err)] ?? t.room.uploadFailed);
    } finally {
      setUploading(false);
    }
  };

  const handleSendChat = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    getSocket().emit('chat', { roomId: room.id, content: trimmed });
    setChatInput('');
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_360px]">
      {/* ─── Stage ─── */}
      <section className="animate-rise space-y-4">
        <header className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{room.name}</h1>
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
              <span className={cn('h-1.5 w-1.5 rounded-full', connected ? 'bg-live' : 'bg-subtle')} />
              {connected === null ? t.room.connecting : connected ? t.room.connected : t.room.reconnecting}
            </p>
          </div>
          {!currentUser.guest && (
            <RoomAccess
              roomId={room.id}
              invite={room.invite}
              visibility={room.visibility}
              hasPassword={room.hasPassword}
              isOwner={room.isOwner}
            />
          )}
        </header>

        {/* Player frame */}
        {/* The frame is always a dark screen: its contents take the dark values of every role, in both themes. */}
        <div className="relative overflow-hidden rounded-xl border border-border bg-black scheme-dark">
          {videoUrl ? (
            <Suspense fallback={<div className="aspect-video w-full" />}>
              <Player roomId={room.id} src={videoUrl} title={room.name} subtitles={subtitles} onControl={onControl} />
            </Suspense>
          ) : currentUser.guest ? (
            <GuestWaiting />
          ) : (
            <EmptyStage
              urlInput={urlInput}
              setUrlInput={setUrlInput}
              onSubmitUrl={handleSetUrl}
              uploading={uploading}
              onUpload={handleUpload}
              onOpenLibrary={currentUser.library ? () => setLibraryOpen(true) : undefined}
              onSample={() => setVideo(SAMPLE_CLIP)}
            />
          )}

          {!embed && (
            <>
              {/* who-controlled toasts */}
              <div className="pointer-events-none absolute left-1/2 top-4 z-10 flex -translate-x-1/2 flex-col items-center gap-2">
                {toasts.map((t) => (
                  <span
                    key={t.id}
                    className="animate-fade rounded-full border border-border-strong bg-bg/90 px-3.5 py-1.5 text-sm text-fg backdrop-blur"
                  >
                    {t.text}
                  </span>
                ))}
              </div>
              <ReactionLayer />
            </>
          )}
        </div>

        {videoUrl &&
          (embed ? (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:gap-3">
              <ReactionLane notes={toasts} />
              <ReactionBar roomId={room.id} />
            </div>
          ) : (
            <ReactionBar roomId={room.id} />
          ))}

        {/* Source bar (when a video is loaded) */}
        {videoUrl && !currentUser.guest && (
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <form onSubmit={handleSetUrl} className="flex flex-1 gap-2">
              <Input
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={t.room.pasteChange}
                aria-label={t.room.pasteChange}
              />
              <Button type="submit" variant="secondary" className="shrink-0">
                {t.room.set}
              </Button>
            </form>
            <div className="flex gap-2">
              <UploadControl uploading={uploading} onSelect={handleUpload} />
              {currentUser.library && (
                <Button onClick={() => setLibraryOpen(true)} variant="outline" className="shrink-0">
                  <FolderOpen className="h-4 w-4" /> {t.room.library}
                </Button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ─── Sidebar ─── */}
      <aside className="flex h-[28rem] flex-col gap-4 animate-rise lg:h-[calc(100dvh-8rem)]">
        <div className="rounded-xl border border-border bg-panel p-4">
          <div className="mb-3 flex items-center gap-2 label">
            <Users className="h-3.5 w-3.5" /> {users.length ? t.room.watching(users.length) : t.room.watchingUnknown}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {users.map((u) => (
              <PresencePill key={u.id} person={u} me={u.id === currentUser.id} voice={voice} />
            ))}
          </div>
          <VoiceBar voice={voice} />
          <VoiceAudio voice={voice} />
          <button
            type="button"
            role="switch"
            aria-checked={waitForAll}
            onClick={toggleWaitForAll}
            className="mt-3 flex min-h-10 w-full items-center justify-between rounded-lg border border-border bg-elevated px-3 py-2 text-sm transition-colors hover:border-border-strong"
          >
            <span className="text-muted">{t.room.waitForAll}</span>
            <span
              className={cn(
                'relative h-5 w-9 shrink-0 rounded-full transition-colors',
                waitForAll ? 'bg-accent' : 'bg-border-strong',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 h-4 w-4 rounded-full bg-white transition-[left]',
                  waitForAll ? 'left-[1.125rem]' : 'left-0.5',
                )}
              />
            </span>
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-panel">
          <div ref={chatRef} className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.length === 0 && (
              <p className="pt-10 text-center text-sm text-subtle">{t.room.noMessages}</p>
            )}
            {messages.map((m) => {
              const mine = m.user.id === currentUser.id;
              return (
                <div key={m.id} className={cn('flex flex-col gap-1', mine ? 'items-end' : 'items-start')}>
                  {!mine && (
                    <span className="px-1 text-xs font-medium text-subtle">
                      {m.user.name}
                      {m.user.guest && <GuestMark title={t.room.guestTitle} label={t.room.guest} />}
                    </span>
                  )}
                  <div
                    className={cn(
                      'max-w-[82%] break-words rounded-2xl px-3.5 py-2 text-sm leading-snug',
                      mine
                        ? 'rounded-br-md bg-accent text-white'
                        : 'rounded-bl-md border border-border bg-elevated text-fg',
                    )}
                  >
                    {m.content}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="h-5 px-4 text-xs text-subtle">
            {typingName && <span className="animate-fade">{t.room.typing(typingName)}</span>}
          </div>
          <form onSubmit={handleSendChat} className="flex gap-2 border-t border-border p-3">
            <Input
              value={chatInput}
              onChange={(e) => {
                setChatInput(e.target.value);
                emitTyping();
              }}
              placeholder={t.room.message}
              aria-label={t.room.message}
              maxLength={500}
            />
            <Tooltip text={t.room.send}>
              <Button type="submit" size="icon" className="shrink-0" disabled={!chatInput.trim()} aria-label={t.room.send}>
                <Send className="h-4 w-4" />
              </Button>
            </Tooltip>
          </form>
        </div>
      </aside>

      {currentUser.library && <LibraryModal open={libraryOpen} onPick={handlePickLibrary} onClose={closeLibrary} />}
    </div>
  );
}

/** Next to a name: no account behind it, so the name proves nothing. */
function GuestMark({ title, label }: { title: string; label: string }) {
  return (
    <Tooltip text={title}>
      <span className="ml-1 text-subtle">
        {label}
      </span>
    </Tooltip>
  );
}

function GuestWaiting() {
  const { t } = useI18n();
  return (
    <div className="flex aspect-video flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full border border-border-strong">
        <Film className="h-5 w-5 text-subtle" />
      </div>
      <p className="text-sm text-muted">{t.room.guestWaiting}</p>
    </div>
  );
}

function EmptyStage({
  urlInput,
  setUrlInput,
  onSubmitUrl,
  uploading,
  onUpload,
  onOpenLibrary,
  onSample,
}: {
  urlInput: string;
  setUrlInput: (v: string) => void;
  onSubmitUrl: (e: FormEvent) => void;
  uploading: boolean;
  onUpload: (f: File) => void;
  onOpenLibrary?: (() => void) | undefined;
  onSample: () => void;
}) {
  const { t } = useI18n();
  // Disabled once picked: the stage goes away when the room's new video arrives.
  const [sampling, setSampling] = useState(false);
  return (
    <div className="flex aspect-video flex-col items-center justify-center gap-5 px-6">
      <div className="flex h-12 w-12 items-center justify-center rounded-full border border-border-strong">
        <Film className="h-5 w-5 text-subtle" />
      </div>
      <p className="text-sm text-muted">{t.room.pick}</p>
      <div className="w-full max-w-md space-y-2.5">
        <form onSubmit={onSubmitUrl} className="flex gap-2">
          <Input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={t.room.pasteLoad}
            aria-label={t.room.pasteLoad}
          />
          <Button type="submit" className="shrink-0">
            {t.room.load}
          </Button>
        </form>
        <div className="flex gap-2">
          <UploadControl uploading={uploading} onSelect={onUpload} className="flex-1" />
          {onOpenLibrary && (
            <Button onClick={onOpenLibrary} variant="outline" className="flex-1 justify-center">
              <FolderOpen className="h-4 w-4" /> {t.room.library}
            </Button>
          )}
        </div>
        <Button
          variant="ghost"
          className="w-full justify-center"
          disabled={sampling}
          onClick={() => {
            setSampling(true);
            onSample();
          }}
        >
          <Clapperboard className="h-4 w-4" /> {sampling ? t.room.sampleSetting : t.room.sample}
        </Button>
      </div>
    </div>
  );
}

// ─── Library: the instance's folder of films (LIBRARY_ROOT), for the admin and owner level only ───

function formatDuration(sec: number | null, t: ReturnType<typeof useI18n>['t']): string | null {
  if (!sec) return null;
  const m = Math.round(sec / 60);
  return m >= 60 ? t.libraryModal.hours(Math.floor(m / 60), m % 60) : t.libraryModal.minutes(m);
}

function formatDelivered(iso: string | null): string | null {
  if (!iso) return null;
  return formatDate(iso);
}

function LibraryModal({ open, onPick, onClose }: { open: boolean; onPick: (entry: LibraryEntry) => void; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent closeLabel={t.libraryModal.close} aria-describedby={undefined} className="max-h-[85vh] sm:max-w-lg">
        <DialogTitle className="flex items-center gap-2 text-base">
          <FolderOpen className="h-4 w-4 text-muted" /> {t.libraryModal.title}
        </DialogTitle>
        <LibraryList onPick={onPick} />
      </DialogContent>
    </Dialog>
  );
}

// Mounted with the dialog, so the list is fetched on open.
function LibraryList({ onPick }: { onPick: (entry: LibraryEntry) => void }) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .library()
      .then((list) => !cancelled && setEntries(list))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return (
    <div className="min-h-0">
      {failed ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <p className="text-sm text-danger">{t.libraryModal.failed}</p>
          <Button
            variant="secondary"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            {t.errors.retry}
          </Button>
        </div>
      ) : entries === null ? (
        <ul className="space-y-1.5" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex items-center gap-3 rounded-lg border border-border bg-elevated p-2">
              <div className="h-[4.5rem] w-12 shrink-0 rounded-md bg-bg" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-2/3 rounded bg-bg" />
                <div className="h-3 w-1/3 rounded bg-bg" />
              </div>
            </li>
          ))}
        </ul>
      ) : entries.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">{t.libraryModal.empty}</p>
      ) : (
        <ul className="space-y-1.5">
          {entries.map((e) => {
            const meta = [formatDuration(e.durationSec, t), formatDelivered(e.deliveredAt)].filter(Boolean);
            return (
              <li key={e.slug} className="flex items-center gap-3 rounded-lg border border-border bg-elevated p-2">
                <div className="relative h-[4.5rem] w-12 shrink-0 overflow-hidden rounded-md bg-bg">
                  {e.poster ? (
                    <img src={e.poster} alt="" loading="lazy" className="relative h-full w-full object-cover" onError={(ev) => (ev.currentTarget.style.visibility = 'hidden')} />
                  ) : (
                    <Film className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 text-subtle" />
                  )}
                  <span className="pointer-events-none absolute inset-0 rounded-md ring-1 ring-inset ring-white/10" />
                </div>
                <div className="min-w-0 flex-1">
                  <Tooltip text={e.title}>
                    <p className="truncate text-sm font-medium">
                      {e.title}
                    </p>
                  </Tooltip>
                  {meta.length > 0 && <p className="text-xs tabular-nums text-subtle">{meta.join(', ')}</p>}
                </div>
                <Button onClick={() => onPick(e)} variant="secondary" className="shrink-0">
                  <Play className="h-4 w-4" /> {t.libraryModal.play}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function UploadControl({
  uploading,
  onSelect,
  className,
}: {
  uploading: boolean;
  onSelect: (file: File) => void;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <label className={cn('flex cursor-pointer rounded-lg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/60', className)}>
      <input
        type="file"
        accept="video/mp4,video/webm"
        className="sr-only"
        disabled={uploading}
        onChange={(e) => e.target.files?.[0] && onSelect(e.target.files[0])}
      />
      <span
        className={cn(
          'inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-border-strong px-4 text-sm text-fg transition-colors hover:bg-elevated',
          uploading && 'cursor-not-allowed opacity-50',
        )}
      >
        <Upload className="h-4 w-4" /> {uploading ? t.room.uploading : t.room.upload}
      </span>
    </label>
  );
}
