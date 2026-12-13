import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react';
import { Globe, Users, Lock, Check, Link as LinkIcon, Settings2 } from 'lucide-react';
import { api, type Invite as InviteInfo, type Visibility } from '../api';
import { Tab } from '../pages/Home';
import { invalidate, useNav } from '../router';
import { useI18n } from '../strings';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Checkbox } from '../ui/checkbox';
import { Select } from '../ui/select';
import { Tooltip } from '../ui/tooltip';

type Invite = InviteInfo | null;

const TTL_OPTIONS = ['1d', '7d', '30d'];

const untilFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function RoomAccess({
  roomId,
  invite: initialInvite,
  visibility: initialVisibility,
  hasPassword,
  isOwner,
}: {
  roomId: string;
  invite: Invite;
  visibility: Visibility;
  hasPassword: boolean;
  isOwner: boolean;
}) {
  const { t } = useI18n();
  const { refresh } = useNav();
  const [open, setOpen] = useState(false);
  const [visibility, setVisibility] = useState<Visibility>(initialVisibility);
  const [clearPassword, setClearPassword] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [invite, setInvite] = useState<Invite>(initialInvite);
  const [ttl, setTtl] = useState('7d');
  const [pending, startTransition] = useTransition();

  const copyInvite = async () => {
    if (!invite) return;
    await navigator.clipboard.writeText(`${window.location.origin}/join/${invite.token}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const issueLink = () =>
    startTransition(async () => {
      setInvite(await api.newInvite(roomId, ttl));
    });

  const turnOffLink = () =>
    startTransition(async () => {
      await api.revokeInvites(roomId);
      setInvite(null);
    });

  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get('password') ?? '');
    startTransition(async () => {
      await api.saveAccess(roomId, { visibility, password, clearPassword });
      invalidate();
      setOpen(false);
      setClearPassword(false);
      await refresh();
    });
  };

  // Escape and a click outside close the panel, like any popover.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: PointerEvent) => panel.current && !panel.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  return (
    <div className="flex items-center gap-2">
      {invite && (
        <Tooltip text={t.access.inviteTitle}>
          <Button
            onClick={copyInvite}
            variant="secondary"
            size="sm"
            className="shrink-0"
          >
            {copied ? <Check className="h-4 w-4" /> : <LinkIcon className="h-4 w-4" />}
            {copied ? t.access.copied : t.access.invite}
          </Button>
        </Tooltip>
      )}

      {isOwner && (
        <div className="relative" ref={panel}>
          <Tooltip text={t.access.settings}>
            <Button
              onClick={() => setOpen((v) => !v)}
              variant="ghost"
              size="icon"
              aria-label={t.access.settings}
              aria-expanded={open}
            >
              <Settings2 className="h-4.5 w-4.5" />
            </Button>
          </Tooltip>

          {open && (
            <form
              onSubmit={save}
              className="animate-rise absolute right-0 top-11 z-30 w-72 max-w-[calc(100vw-2rem)] space-y-3 rounded-xl border border-border bg-panel p-4 shadow-float"
            >
              <p className="label">{t.access.who}</p>
              <div className="flex rounded-lg border border-border-strong p-0.5" role="group">
                <Tab className="flex-1" active={visibility === 'PRIVATE'} onClick={() => setVisibility('PRIVATE')} icon={<Users className="h-4 w-4" />} label={t.create.byLink} />
                <Tab className="flex-1" active={visibility === 'PUBLIC'} onClick={() => setVisibility('PUBLIC')} icon={<Globe className="h-4 w-4" />} label={t.create.open} />
              </div>

              <div className="space-y-2 border-t border-border pt-3">
                <p className="flex items-center gap-1.5 text-sm text-muted">
                  <LinkIcon className="h-3.5 w-3.5" />
                  {invite ? t.access.linkUntil(untilFormat.format(new Date(invite.expiresAt))) : t.access.noLink}
                </p>
                <div className="flex gap-2">
                  <Select
                    size="sm"
                    value={ttl}
                    onChange={(e) => setTtl(e.target.value)}
                    aria-label={t.access.ttlLabel}
                    options={TTL_OPTIONS.map((o) => ({ value: o, label: t.access.ttl[o] ?? o }))}
                    className="flex-1 [&>select]:bg-elevated"
                  />
                  <Tooltip text={t.access.newLinkTitle}>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={issueLink}
                      disabled={pending}
                    >
                      {t.access.newLink}
                    </Button>
                  </Tooltip>
                </div>
                {invite && (
                  <Tooltip text={t.access.turnOffTitle}>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={turnOffLink}
                      disabled={pending}
                      className="w-full text-danger"
                    >
                      {t.access.turnOff}
                    </Button>
                  </Tooltip>
                )}
              </div>

              <div className="space-y-2 border-t border-border pt-3">
                <p className="flex items-center gap-1.5 text-sm text-muted">
                  <Lock className="h-3.5 w-3.5" />
                  {hasPassword ? t.access.passwordSet : t.access.noPassword}
                </p>
                <Input
                  name="password"
                  type="password"
                  minLength={4}
                  placeholder={hasPassword ? t.access.replace : t.access.setPassword}
                  aria-label={hasPassword ? t.access.replace : t.access.setPassword}
                  autoComplete="off"
                  disabled={clearPassword}
                />
                {hasPassword && (
                  <Checkbox checked={clearPassword} onChange={(e) => setClearPassword(e.target.checked)} className="flex gap-2 text-muted">
                    {t.access.remove}
                  </Checkbox>
                )}
              </div>

              <p className="text-xs text-subtle">{t.access.note}</p>

              <Button type="submit" size="sm" className="w-full" disabled={pending}>
                {t.access.save}
              </Button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

