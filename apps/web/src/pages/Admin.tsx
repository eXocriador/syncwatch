import { Globe, Lock, Radio, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import { invalidate, useNav, type Screen } from '../router';
import { useI18n } from '../strings';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { confirm } from '../ui/dialog';
import { Tooltip } from '../ui/tooltip';

const when = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const mm = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <Card className="p-5">
      <div className="text-2xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-sm text-muted">{label}</div>
    </Card>
  );
}

// Who may come in at all is the sign-in's; here only what is about rooms.
export function Admin({ screen }: { screen: Extract<Screen, { name: 'admin' }> }) {
  const { t } = useI18n();
  const { refresh } = useNav();
  const { rooms, counts, live } = screen.data;
  const names = new Map(rooms.map((r) => [r.id, r.name]));
  const [busy, setBusy] = useState<string | null>(null);

  const remove = async (id: string, name: string) => {
    if (!(await confirm({ title: t.admin.confirmDelete(name), confirmLabel: t.admin.delete, danger: true }))) return;
    setBusy(id);
    try {
      await api.deleteRoom(id);
      invalidate();
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-10">
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat value={counts.accounts} label={t.admin.accounts} />
        <Stat value={rooms.length} label={t.admin.rooms} />
        <Stat value={counts.messages} label={t.admin.messages} />
        <Stat value={live.length} label={t.admin.activeNow} />
      </section>

      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Radio className="h-4.5 w-4.5 text-live" />
          {t.admin.now}
        </h2>
        {live.length === 0 ? (
          <Card className="p-5 text-sm text-muted">{t.admin.nobody}</Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {live.map((r) => (
              <Card key={r.roomId} className="space-y-2 p-5">
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate font-medium">{names.get(r.roomId) ?? r.roomId}</span>
                  <span className="shrink-0 text-xs text-muted tabular-nums">
                    {r.playing ? t.admin.playing : t.admin.paused} · {clock(r.position)}
                  </span>
                </div>
                <Tooltip text={r.videoUrl ?? undefined}>
                  <div className="truncate text-sm text-muted">
                    {r.videoUrl ?? t.admin.noVideo}
                  </div>
                </Tooltip>
                <div className="text-sm text-subtle">{r.users.map((u) => u.name).join(', ') || t.admin.nobodyConnected}</div>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">{t.admin.rooms}</h2>
        {rooms.length === 0 ? (
          <Card className="p-5 text-sm text-muted">{t.admin.noRooms}</Card>
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted">
                  <th className="px-5 py-3 font-medium">{t.admin.room}</th>
                  <th className="px-5 py-3 font-medium">{t.admin.owner}</th>
                  <th className="px-5 py-3 font-medium">{t.admin.members}</th>
                  <th className="px-5 py-3 font-medium">{t.admin.messages}</th>
                  <th className="px-5 py-3 font-medium">{t.admin.created}</th>
                  <th className="px-5 py-3 font-medium">
                    <span className="sr-only">{t.admin.delete}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rooms.map((r) => (
                  <tr key={r.id} className="border-b border-border/60 last:border-0">
                    <td className="max-w-[260px] px-5 py-3">
                      <div className="flex items-center gap-1.5 truncate font-medium">
                        <Tooltip text={r.name}>
                          <span className="truncate">
                            {r.name}
                          </span>
                        </Tooltip>
                        {r.visibility === 'PUBLIC' ? (
                          <Globe className="h-3.5 w-3.5 shrink-0 text-subtle" aria-label={t.admin.openRoom} />
                        ) : (
                          <Users className="h-3.5 w-3.5 shrink-0 text-subtle" aria-label={t.admin.inviteOnly} />
                        )}
                        {r.hasPassword && <Lock className="h-3.5 w-3.5 shrink-0 text-subtle" aria-label={t.admin.passwordSet} />}
                      </div>
                      <div className="truncate text-xs text-muted">{r.videoUrl ?? t.admin.noVideoShort}</div>
                    </td>
                    <td className="px-5 py-3 text-muted">{r.owner}</td>
                    <td className="px-5 py-3 tabular-nums text-muted">{r.members}</td>
                    <td className="px-5 py-3 tabular-nums text-muted">{r.messages}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-muted">{when.format(new Date(r.createdAt))}</td>
                    <td className="px-5 py-3">
                      <Tooltip text={t.admin.delete}>
                        <Button size="icon" variant="ghost" aria-label={t.admin.delete} disabled={busy === r.id} onClick={() => void remove(r.id, r.name)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </Tooltip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </section>
    </div>
  );
}
