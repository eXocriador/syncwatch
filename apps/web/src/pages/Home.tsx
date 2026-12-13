import { cn, errorCode } from '../ui/util';
import { Film, Globe, Lock, MessageSquare, Play, Plus, Users } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api, type RoomSummary, type Visibility } from '../api';
import { boot } from '../boot';
import { invalidate, Link, useNav, type Screen } from '../router';
import { useI18n } from '../strings';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/Input';
import { Tooltip } from '../ui/tooltip';
import { formatDate } from '../ui/format';

export function Dashboard({ screen }: { screen: Extract<Screen, { name: 'dashboard' }> }) {
  const { t } = useI18n();
  const joined = new Set(screen.data.joined);
  const mine = screen.data.mine;
  const own = new Set(mine.map((room) => room.id));
  const rooms = screen.data.open.filter((room) => !own.has(room.id));
  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">{t.home.title}</h1>
        <p className="text-muted">{t.home.lead}</p>
        {mine.length === 0 && <p className="text-sm text-subtle">{t.home.steps}</p>}
      </header>
      <CreateRoomForm />
      {mine.length > 0 && <RoomList title={t.home.mine} rooms={mine} />}
      {rooms.length > 0 ? (
        <RoomList title={t.home.open} rooms={rooms} joined={joined} />
      ) : (
        <p className="text-sm text-muted text-pretty">{t.home.empty}</p>
      )}
    </div>
  );
}

function RoomList({ title, rooms, joined }: { title: string; rooms: RoomSummary[]; joined?: Set<string> }) {
  return (
    <section className="space-y-4">
      <h2 className="label">{title}</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {rooms.map((room) => (
          <RoomCard key={room.id} room={room} joined={joined?.has(room.id) ?? false} />
        ))}
      </div>
    </section>
  );
}

function CreateRoomForm() {
  const { t } = useI18n();
  const { navigate } = useNav();
  const [visibility, setVisibility] = useState<Visibility>('PRIVATE');
  const [withPassword, setWithPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.createRoom(String(form.get('name') ?? ''), visibility, withPassword ? String(form.get('password') ?? '') : '');
      invalidate();
      await navigate(`/rooms/${id}`);
    } catch (err) {
      setError(errorCode(err) === 'network' ? t.errors.network : t.errors.generic);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <div className="space-y-4 rounded-xl border border-border bg-panel p-4">
        <Input name="name" placeholder={t.create.name} aria-label={t.create.name} maxLength={60} className="sm:max-w-sm" />
        <div className="grid gap-3 sm:grid-cols-2" role="group" aria-label={t.access.who}>
          <Choice active={visibility === 'PRIVATE'} onClick={() => setVisibility('PRIVATE')} icon={<Users className="h-4 w-4" />} label={t.create.byLink} note={t.create.linkNote} />
          <Choice active={visibility === 'PUBLIC'} onClick={() => setVisibility('PUBLIC')} icon={<Globe className="h-4 w-4" />} label={t.create.open} note={t.create.openNote} />
        </div>
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <Checkbox checked={withPassword} onChange={(e) => setWithPassword(e.target.checked)} className="gap-2 text-muted">
            {t.create.withPassword}
          </Checkbox>
          {withPassword && (
            <Input name="password" type="password" minLength={4} placeholder={t.create.passwordHint} aria-label={t.create.passwordHint} autoComplete="off" className="sm:max-w-xs" />
          )}
          <Button type="submit" className="shrink-0 sm:ml-auto" disabled={busy}>
            <Plus className="h-4 w-4" /> {busy ? t.create.creating : t.create.submit}
          </Button>
        </div>
        {withPassword && <p className="text-xs text-subtle">{t.create.passwordNote}</p>}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </form>
  );
}

function Choice({ active, onClick, icon, label, note }: { active: boolean; onClick: () => void; icon: ReactNode; label: string; note: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'grid content-start gap-1 rounded-lg border p-3 text-left transition-[color,background-color,border-color,transform] active:scale-[0.99] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        active ? 'border-accent bg-elevated' : 'border-border-strong hover:bg-elevated',
      )}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        {icon}
        {label}
      </span>
      <span className="text-xs text-pretty text-subtle">{note}</span>
    </button>
  );
}

export function Tab({ active, onClick, icon, label, className }: { active: boolean; onClick: () => void; icon: ReactNode; label: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'flex min-h-9 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors',
        active ? 'bg-elevated text-fg' : 'text-muted hover:text-fg',
        className,
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function RoomCard({ room, joined }: { room: RoomSummary; joined?: boolean }) {
  const { t } = useI18n();
  const isPublic = room.visibility === 'PUBLIC';
  return (
    <Link
      href={`/rooms/${room.id}`}
      className="group block rounded-xl border border-border bg-panel p-5 transition-colors hover:border-border-strong hover:bg-elevated"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Tooltip text={room.name}>
            <h3 className="truncate text-lg font-medium">
              {room.name}
            </h3>
          </Tooltip>
          <p className="mt-1 truncate text-sm text-subtle">
            {room.owner ? `${room.owner} · ` : ''}
            {formatDate(room.updatedAt)}
          </p>
        </div>
        <span
          className={cn(
            'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg',
            room.playing ? 'bg-accent text-white' : 'bg-elevated text-subtle group-hover:bg-panel',
          )}
        >
          {room.playing ? <Play className="h-4 w-4 fill-current" /> : <Film className="h-4 w-4" />}
        </span>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        <span className="flex items-center gap-1.5">
          <span className={cn('h-2 w-2 rounded-full', room.playing ? 'bg-live' : 'bg-subtle')} />
          <span className="text-muted">{room.playing ? t.card.playing : t.card.idle}</span>
        </span>
        <span className="flex items-center gap-1 text-subtle">
          {isPublic ? <Globe className="h-3.5 w-3.5" /> : <Users className="h-3.5 w-3.5" />}
          {isPublic ? t.card.open : t.card.byLink}
        </span>
        {room.hasPassword && (
          <span className="flex items-center gap-1 text-subtle">
            <Lock className="h-3.5 w-3.5" />
            {t.card.password}
          </span>
        )}
        <span className="text-subtle tabular-nums">{t.card.members(room.members)}</span>
        {joined && <span className="text-subtle">{t.card.youreIn}</span>}
      </div>
    </Link>
  );
}

function Stat({ icon, value, label }: { icon: ReactNode; value: number; label: string }) {
  return (
    <div className="rounded-xl border border-border bg-panel p-4">
      <div className="flex items-center gap-2 text-subtle">{icon}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums">{value}</div>
      <div className="text-sm text-muted">{label}</div>
    </div>
  );
}

export function Profile({ screen }: { screen: Extract<Screen, { name: 'profile' }> }) {
  const { t } = useI18n();
  const me = boot.me!;
  const { rooms, stats } = screen.data;
  const initial = me.name.trim()[0]?.toUpperCase() ?? '·';
  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-center gap-4">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-elevated text-xl font-medium">{initial}</span>
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{me.name}</h1>
          <p className="truncate text-sm text-muted">{me.email}</p>
          {stats.since && <p className="mt-0.5 text-sm text-subtle">{t.profile.since(formatDate(stats.since))}</p>}
        </div>
      </header>
      <section className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat icon={<Users className="h-4 w-4" />} value={rooms.length} label={t.profile.inRooms} />
        <Stat icon={<Users className="h-4 w-4" />} value={stats.owned} label={t.profile.created} />
        <Stat icon={<Globe className="h-4 w-4" />} value={rooms.filter((r) => r.visibility === 'PUBLIC').length} label={t.profile.openCount} />
        <Stat icon={<MessageSquare className="h-4 w-4" />} value={stats.messages} label={t.profile.messages} />
      </section>
      <section className="space-y-4">
        <h2 className="label">{t.profile.rooms}</h2>
        {rooms.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-strong p-12 text-center text-muted">{t.profile.empty}</div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {rooms.map((room) => (
              <RoomCard key={room.id} room={room} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
