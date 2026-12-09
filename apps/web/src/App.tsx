import type { Screen } from './router';
import { Router } from './router';
import { Admin, Dashboard, ErrorScreen, Gone, JoinPage, Login, NotFound, Profile, RoomPage, WatchPage } from './screens';
import { boot } from './boot';
import { AdminShell, AppShell, GuestShell } from './shells';
import { Confirmer } from './ui/dialog';
import { supportContext } from './support';
import { useEffect } from 'react';
import { ErrorBoundary } from './ui/error-boundary';
import { useScreen } from './ui/screen';
import { useI18n } from './strings';

const rise = (screen: Screen, node: React.ReactNode) => (
  <div key={screen.url} className="animate-rise">
    {node}
  </div>
);

function body(screen: Screen) {
  switch (screen.name) {
    case 'dashboard':
      return <AppShell>{rise(screen, <Dashboard screen={screen} />)}</AppShell>;
    case 'profile':
      return <AppShell>{rise(screen, <Profile screen={screen} />)}</AppShell>;
    case 'room':
      return <AppShell>{rise(screen, <RoomPage screen={screen} />)}</AppShell>;
    case 'admin':
      return <AdminShell>{rise(screen, <Admin screen={screen} />)}</AdminShell>;
    case 'join':
      return <JoinPage screen={screen} />;
    case 'watch':
      return <WatchPage screen={screen} />;
    case 'login':
      return <Login screen={screen} />;
    case 'gone':
      return <Gone />;
    case 'error':
      return boot.me ? <AppShell>{rise(screen, <ErrorScreen code={screen.code} />)}</AppShell> : <GuestShell><ErrorScreen code={screen.code} /></GuestShell>;
    case 'notfound':
      return boot.me ? <AppShell>{rise(screen, <NotFound />)}</AppShell> : <GuestShell><NotFound /></GuestShell>;
  }
}

// The tab names the screen; the h1 takes focus after a switch.
function ScreenTitle({ screen }: { screen: Screen }) {
  const { t } = useI18n();
  const title = (() => {
    switch (screen.name) {
      case 'dashboard':
        return t.home.title;
      case 'profile':
        return boot.me?.name ?? '';
      case 'room':
      case 'join':
      case 'watch':
        // A password gate still names the room.
        return 'room' in screen.data ? screen.data.room.name : screen.data.name;
      case 'admin':
        return t.admin.title;
      case 'login':
        return t.login.title;
      case 'gone':
        return t.join.goneTitle;
      case 'notfound':
        return t.errors.notFoundTitle;
      case 'error':
        return t.errors.generic;
    }
  })();
  useScreen(title, screen.url);
  return null;
}

function SupportSync({ screen }: { screen: Screen }) {
  useEffect(() => supportContext(screen), [screen]);
  return null;
}

// The shell stays put across a switch; only the content under it rises in, keyed by the screen. Its own chunk
// (screens.ts `Shell`), fetched by main.tsx beside the first screen.
export default function App({ initial }: { initial: Screen }) {
  return (
    <>
      <Router initial={initial}>{(screen) => (
          <div className="animate-fade">
            <SupportSync screen={screen} />
            <ScreenTitle screen={screen} />
            <ErrorBoundary resetKey={screen.url}>{body(screen)}</ErrorBoundary>
          </div>
        )}</Router>
      <Confirmer />
    </>
  );
}
