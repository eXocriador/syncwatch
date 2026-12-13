import { errorCode, RequestError } from '../ui/util';
import { Lock } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { account, api } from '../api';
import { boot } from '../boot';
import { Link, useNav, type Screen } from '../router';
import { RoomView } from '../screens';
import { GuestShell } from '../shells';
import { useI18n } from '../strings';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Tooltip } from '../ui/tooltip';

function tooMany(err: unknown): number | null {
  return err instanceof RequestError && err.status === 429 ? 60 : null;
}

export function RoomPage({ screen }: { screen: Extract<Screen, { name: 'room' }> }) {
  const me = boot.me!;
  if ('gate' in screen.data) return <Unlock id={screen.id} name={screen.data.name} invite={screen.invite} />;
  return <RoomView key={screen.data.room.id} room={screen.data.room} currentUser={{ id: me.id, name: me.name, library: me.library }} />;
}

function Unlock({ id, name, invite }: { id: string; name: string; invite: string | undefined }) {
  const { t } = useI18n();
  const { refresh } = useNav();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.unlock(id, String(new FormData(e.currentTarget).get('password') ?? ''), invite);
      await refresh();
    } catch (err) {
      const code = errorCode(err);
      setError(code === 'wrong-password' ? t.unlock.wrong : tooMany(err) ? t.errors.tooMany(60) : code === 'network' ? t.errors.network : t.errors.generic);
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-6 py-16 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-full border border-border-strong">
        <Lock className="h-5 w-5 text-subtle" />
      </span>
      <div className="space-y-1.5">
        <h1 className="text-xl font-semibold break-words">{name}</h1>
        <p className="text-sm text-muted">{t.unlock.lead}</p>
      </div>
      <form onSubmit={submit} className="w-full space-y-3">
        {/* The password gate is the whole screen and this its only field. */}
        {/* oxlint-disable-next-line jsx-a11y/no-autofocus */}
        <Input name="password" type="password" required autoFocus placeholder={t.unlock.placeholder} aria-label={t.unlock.placeholder} autoComplete="off" />
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={busy} className="w-full">
          {busy ? t.unlock.checking : t.unlock.submit}
        </Button>
      </form>
    </div>
  );
}

const NAME_KEY = 'syncwatch:guest-name';

export function JoinPage({ screen }: { screen: Extract<Screen, { name: 'join' }> }) {
  const { t } = useI18n();
  const { navigate } = useNav();
  const { room } = screen.data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      if (nameRef.current && !nameRef.current.value) nameRef.current.value = localStorage.getItem(NAME_KEY) ?? '';
    } catch {
      /* private window */
    }
  }, []);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get('name') ?? '').trim();
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      /* private window */
    }
    setBusy(true);
    setError(null);
    try {
      const { roomId } = await api.joinAsGuest(screen.token, name, String(form.get('password') ?? ''));
      // A full load: the guest seat is a new cookie, and the page's boot must know it.
      location.assign(`/watch/${encodeURIComponent(roomId)}`);
    } catch (err) {
      const code = errorCode(err);
      setError(t.join.errors[code] ?? (tooMany(err) ? t.errors.tooMany(60) : code === 'network' ? t.errors.network : t.errors.generic));
      setBusy(false);
      if (code === 'gone') void navigate(screen.url, { replace: true });
    }
  };

  return (
    <GuestShell signInNext={`/join/${screen.token}`}>
      <main className="mx-auto w-full max-w-md flex-1 py-10 sm:py-16">
        <div className="welcome-scene relative aspect-[16/7] overflow-hidden rounded-xl border border-border">
          {room.watchingCount > 0 && (
            <div className="absolute bottom-3 left-3 flex items-center">
              {room.watching.map((u, i) => (
                <Tooltip key={u.id} text={u.name}>
                  <span
                    role="img"
                    aria-label={u.name}
                    style={{ marginLeft: i ? -8 : 0 }}
                    className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-black bg-white/15 text-xs font-medium text-white backdrop-blur"
                  >
                    {u.name.trim()[0]?.toUpperCase() ?? '·'}
                  </span>
                </Tooltip>
              ))}
              <span className="ml-2 text-xs tabular-nums text-white/80">{t.join.watching(room.watchingCount)}</span>
            </div>
          )}
        </div>
        <h1 className="mt-6 text-2xl font-semibold tracking-tight text-balance break-words">{room.name}</h1>
        {room.owner && <p className="mt-1 text-sm text-muted">{t.join.invitedBy(room.owner)}</p>}
        <form onSubmit={submit} className="mt-6 space-y-3">
          <label className="block space-y-1.5">
            <span className="text-sm text-muted">{t.join.name}</span>
            {/* An invite opens on its one question: the name to join under. */}
            {/* oxlint-disable-next-line jsx-a11y/no-autofocus */}
            <Input ref={nameRef} name="name" required maxLength={32} autoComplete="nickname" autoFocus />
          </label>
          {room.needsPassword && (
            <label className="block space-y-1.5">
              <span className="text-sm text-muted">{t.join.password}</span>
              <Input name="password" type="password" required autoComplete="off" />
            </label>
          )}
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <Button type="submit" size="lg" disabled={busy} className="w-full">
            {busy ? t.join.joining : t.join.submit}
          </Button>
        </form>
      </main>
    </GuestShell>
  );
}

export function WatchPage({ screen }: { screen: Extract<Screen, { name: 'watch' }> }) {
  const guest = boot.guest!;
  return (
    <GuestShell guestName={guest.name}>
      <div className="py-6 sm:py-8">
        <RoomView room={screen.data.room} currentUser={{ id: guest.id, name: guest.name, guest: true }} />
      </div>
    </GuestShell>
  );
}

export function Gone() {
  const { t } = useI18n();
  return (
    <GuestShell>
      <main className="mx-auto flex max-w-md flex-1 flex-col justify-center py-16 text-center">
        <h1 className="text-xl font-semibold">{t.join.goneTitle}</h1>
        <p className="mt-2 text-sm text-muted text-pretty">{t.join.goneLead}</p>
        {boot.me && (
          <Link href="/" className="mt-6 text-sm text-accent-soft hover:underline">
            {t.errors.home}
          </Link>
        )}
      </main>
    </GuestShell>
  );
}

export function NotFound() {
  const { t } = useI18n();
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-4 py-24 text-center">
      <h1 className="text-lg font-medium text-pretty">{t.errors.notFound}</h1>
      {boot.me ? (
        <Link href="/" className="text-sm text-accent-soft hover:underline">
          {t.errors.home}
        </Link>
      ) : (
        <a href="/" className="text-sm text-accent-soft hover:underline">
          {t.brand}
        </a>
      )}
    </div>
  );
}

export function ErrorScreen({ code }: { code: string }) {
  const { t } = useI18n();
  const { refresh } = useNav();
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-4 py-24 text-center">
      <h1 role="alert" className="text-lg font-medium text-pretty">
        {code === 'network' ? t.errors.network : t.errors.generic}
      </h1>
      <Button variant="secondary" onClick={() => void refresh()}>
        {t.errors.retry}
      </Button>
    </div>
  );
}

// Token mode: one admin types ADMIN_TOKEN. OIDC mode: straight to the provider; a refusal (`?reason=`), a failed start
// or a session the provider has not confirmed for 12 h waits for a click instead of looping.
export function Login({ screen }: { screen: Extract<Screen, { name: 'login' }> }) {
  return (
    <GuestShell>
      <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-5 py-16">
        {boot.auth.mode === 'oidc' ? <ProviderSignIn screen={screen} label={boot.auth.label} startPath={boot.auth.start} /> : <TokenSignIn next={screen.next} />}
      </main>
    </GuestShell>
  );
}

function ProviderSignIn({ screen, label, startPath }: { screen: Extract<Screen, { name: 'login' }>; label: string; startPath: string }) {
  const { t } = useI18n();
  const unavailable = boot.signIn === 'unavailable' || screen.reason === 'unavailable';
  const auto = !screen.reason && !unavailable;
  const target = `${startPath}?${new URLSearchParams({ rd: screen.next, error_rd: `/login?next=${encodeURIComponent(screen.next)}` })}`;
  const [busy, setBusy] = useState(auto);

  useEffect(() => {
    if (auto) location.assign(target);
    // Once per visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (auto) return <p className="text-center text-sm text-muted">{t.login.loading}</p>;
  const said = unavailable
    ? t.login.unavailable
    : screen.reason === 'no_access' || screen.reason === 'access_denied'
      ? t.login.noAccess
      : t.login.failed;
  return (
    <>
      <h1 className="text-xl font-semibold">{t.login.title}</h1>
      <p role="alert" className="text-sm text-danger">
        {said}
      </p>
      <Button
        variant="primary"
        size="lg"
        disabled={busy}
        className="h-auto min-h-11 w-full py-2.5 text-pretty break-words whitespace-normal"
        onClick={() => {
          setBusy(true);
          location.assign(target);
        }}
      >
        {t.login.continueWith(label)}
      </Button>
    </>
  );
}

function TokenSignIn({ next }: { next: string }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const token = String(new FormData(event.currentTarget).get('token') ?? '').trim();
    if (!token) return field.current?.focus();
    setBusy(true);
    setError(null);
    try {
      await account.signIn(token);
      // A full load: the session is a new cookie, and the page's boot must know it.
      location.assign(next);
    } catch (err) {
      const code = errorCode(err);
      setError(tooMany(err) ? t.login.tooMany : code === 'WRONG_TOKEN' ? t.login.wrongToken : code === 'network' ? t.errors.network : t.errors.generic);
      setBusy(false);
      field.current?.select();
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <div className="grid gap-1.5">
        <h1 className="text-xl font-semibold">{t.login.title}</h1>
        <p className="text-sm text-muted">{t.login.tokenLead}</p>
      </div>
      <label className="grid gap-1.5">
        <span className="pl-0.5 text-xs font-medium text-muted">{t.login.tokenLabel}</span>
        <Input
          ref={field}
          name="token"
          type="password"
          autoComplete="current-password"
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'login-error' : undefined}
        />
      </label>
      {error && (
        <p id="login-error" role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" size="lg" disabled={busy} className="w-full">
        {busy ? t.login.signingIn : t.login.title}
      </Button>
    </form>
  );
}
