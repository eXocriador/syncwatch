import { useEffect, useState } from 'react';
import { getSocket } from '../socket';
import { REACTION_EMOJIS, type Reaction } from '@syncwatch/shared';
import { useI18n } from '../strings';
import { cn } from '../ui/util';

interface Floating extends Reaction {
  left: number;
  sway: number;
  leaving?: boolean;
}

const LIFETIME_MS = 2600;
const EXIT_MS = 160;
const MAX_ON_SCREEN = 24;

function useReactions() {
  const [items, setItems] = useState<Floating[]>([]);

  useEffect(() => {
    const socket = getSocket();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const onReaction = (r: Reaction) => {
      const item = { ...r, left: 6 + Math.random() * 82, sway: (Math.random() - 0.5) * 48 };
      setItems((xs) => [...xs.slice(-(MAX_ON_SCREEN - 1)), item]);
      const later = (ms: number, run: () => void) => {
        const t = setTimeout(() => {
          timers.delete(t);
          run();
        }, ms);
        timers.add(t);
      };
      later(LIFETIME_MS - EXIT_MS, () => setItems((xs) => xs.map((x) => (x.id === item.id ? { ...x, leaving: true } : x))));
      later(LIFETIME_MS, () => setItems((xs) => xs.filter((x) => x.id !== item.id)));
    };
    socket.on('reaction', onReaction);
    return () => {
      socket.off('reaction', onReaction);
      timers.forEach(clearTimeout);
    };
  }, []);

  return items;
}

/** Over our own video files only: an embedded player (YouTube, Vimeo) may have nothing drawn on top of it. */
export function ReactionLayer() {
  const items = useReactions();
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden" aria-hidden>
      {items.map((r) => (
        <span
          key={r.id}
          data-reaction={r.emoji}
          className="reaction absolute bottom-20 flex flex-col items-center gap-1"
          style={{ left: `${r.left}%`, ['--sway' as string]: `${r.sway}px` }}
        >
          <span className="text-4xl leading-none drop-shadow-[0_2px_6px_rgba(0,0,0,0.5)]">{r.emoji}</span>
          <span className="max-w-[8rem] truncate rounded-full bg-black/55 px-2 py-0.5 text-[0.7rem] font-medium text-white/90 backdrop-blur-sm">
            {r.by}
          </span>
        </span>
      ))}
    </div>
  );
}

const LANE_MAX = 6;

/** Beside an embedded player: reactions and control notes pass through a lane under the frame, never over it. */
export function ReactionLane({ notes }: { notes: { id: number; text: string; leaving?: boolean }[] }) {
  const items = useReactions();
  return (
    <div className="relative flex min-h-10 min-w-0 flex-1 items-center gap-1.5 overflow-hidden" aria-hidden>
      {notes.map((n) => (
        <span
          key={`n${n.id}`}
          className={cn('lane-chip shrink-0 truncate rounded-full border border-border bg-elevated px-3 py-1 text-sm text-muted', n.leaving && 'lane-chip-out')}
        >
          {n.text}
        </span>
      ))}
      {items.slice(-LANE_MAX).map((r) => (
        <span
          key={r.id}
          data-reaction={r.emoji}
          className={cn('lane-chip flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-panel py-1 pl-1.5 pr-3', r.leaving && 'lane-chip-out')}
        >
          <span className="text-xl leading-none">{r.emoji}</span>
          <span className="max-w-[7rem] truncate text-xs font-medium text-muted">{r.by}</span>
        </span>
      ))}
    </div>
  );
}

export function ReactionBar({ roomId }: { roomId: string }) {
  const { t } = useI18n();
  const react = (emoji: string) => getSocket().emit('reaction', { roomId, emoji });
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t.room.react}>
      {REACTION_EMOJIS.map((e) => (
        <button
          key={e}
          type="button"
          onClick={() => react(e)}
          aria-label={t.room.reactWith(e)}
          className="flex h-10 w-10 items-center justify-center rounded-lg text-xl leading-none transition-[background-color,transform] duration-100 hover:bg-elevated active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          {e}
        </button>
      ))}
    </div>
  );
}
