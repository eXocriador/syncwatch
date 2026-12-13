import { ArrowLeft, LifeBuoy, LogOut, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { account, api } from './api';
import { boot } from './boot';
import { Link } from './router';
import { disconnectSocket } from './socket';
import { useI18n } from './strings';
import { hasHelp, toggleSupport } from './support';
import { ThemeToggle } from './theme';
import { Button } from './ui/Button';
import { SkipLink } from './ui/skip-link';
import { Tooltip } from './ui/tooltip';

function Brand({ href }: { href?: string }) {
  const { t } = useI18n();
  const inner = (
    <>
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-sm font-bold text-white">s</span>
      <span className="whitespace-nowrap text-lg font-semibold tracking-tight">{t.brand}</span>
    </>
  );
  return href ? (
    <Link href={href} className="flex items-center gap-2.5">
      {inner}
    </Link>
  ) : (
    <span className="flex items-center gap-2.5">{inner}</span>
  );
}

function HelpButton() {
  const { t } = useI18n();
  if (!hasHelp()) return null;
  return (
    <Tooltip text={t.nav.help}>
      <Button variant="ghost" size="icon" aria-label={t.nav.help} onClick={toggleSupport}>
        <LifeBuoy className="h-4.5 w-4.5" />
      </Button>
    </Tooltip>
  );
}

function Bar({ children, brand }: { children: ReactNode; brand: ReactNode }) {
  return (
    <header className="sticky top-0 z-20 border-b border-border bg-bg/85 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-8">
        {brand}
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-2">{children}</div>
      </div>
    </header>
  );
}

// Sign-out ends the session row, then a full load: the landing is the server's, not the app's.
export async function signOut() {
  await account.signOut().catch(() => {});
  disconnectSocket();
  location.assign('/');
}

export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const me = boot.me!;
  const initial = me.name.trim()[0]?.toUpperCase() ?? '·';
  return (
    <div className="min-h-screen">
      <SkipLink />
      <Bar brand={<Brand href="/" />}>
        <Tooltip text={t.nav.profile}>
          <Link href="/profile" className="flex items-center gap-2.5 rounded-full pl-2 transition-colors hover:bg-elevated">
            <span className="hidden max-w-[180px] truncate text-sm text-muted sm:block">{me.name}</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-elevated text-sm font-medium text-fg">{initial}</span>
          </Link>
        </Tooltip>
        {me.admin && (
          <Tooltip text={t.nav.admin}>
            <Link href="/admin" aria-label={t.nav.admin} className="flex h-10 w-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-fg">
              <ShieldCheck className="h-4.5 w-4.5" />
            </Link>
          </Tooltip>
        )}
        <HelpButton />
        <ThemeToggle />
        <Tooltip text={t.nav.signOut}>
          <Button variant="ghost" size="icon" aria-label={t.nav.signOut} onClick={() => void signOut()}>
            <LogOut className="h-4.5 w-4.5" />
          </Button>
        </Tooltip>
      </Bar>
      <main id="main" className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
        {children}
      </main>
    </div>
  );
}

/** For people without an account: no dashboard, profile or admin to reach. */
export function GuestShell({ children, guestName, signInNext }: { children: ReactNode; guestName?: string; signInNext?: string }) {
  const { t } = useI18n();
  const leave = async () => {
    await api.leaveAsGuest().catch(() => {});
    location.assign('/');
  };
  return (
    <div className="flex min-h-screen flex-col">
      <Bar brand={<Brand />}>
        {guestName ? (
          <>
            <Tooltip text={t.room.guestTitle}>
              <span className="truncate text-sm text-muted">
                {guestName} {t.room.guest}
              </span>
            </Tooltip>
            <HelpButton />
        <ThemeToggle />
            <Tooltip text={t.join.leave}>
              <Button variant="ghost" size="icon" aria-label={t.join.leave} onClick={() => void leave()}>
                <LogOut className="h-4.5 w-4.5" />
              </Button>
            </Tooltip>
          </>
        ) : (
          <>
            <HelpButton />
        <ThemeToggle />
            <a
              href={signInNext ? `/login?next=${encodeURIComponent(signInNext)}` : '/login'}
              className="inline-flex h-9 items-center rounded-lg border border-border-strong px-3.5 text-[0.82rem] font-medium transition-colors hover:bg-elevated"
            >
              {t.nav.signIn}
            </a>
          </>
        )}
      </Bar>
      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col px-4 sm:px-8">{children}</div>
    </div>
  );
}

export function AdminShell({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="min-h-screen">
      <SkipLink />
      <Bar
        brand={
          <div className="flex items-center gap-3">
            <Link href="/" className="flex items-center gap-2 text-sm text-muted transition-colors hover:text-fg">
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">{t.nav.back}</span>
            </Link>
            <span className="h-4 w-px bg-border" />
            <span className="text-lg font-semibold tracking-tight">{t.admin.title}</span>
          </div>
        }
      >
        <span className="max-w-[180px] truncate text-sm text-muted">{boot.me?.name}</span>
        <HelpButton />
        <ThemeToggle />
      </Bar>
      <main id="main" className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
        {children}
      </main>
    </div>
  );
}
