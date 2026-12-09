import type { Screen } from './router';

// An optional help widget, added by a deployment through EXTENSIONS_DIR (README "Extensions"): its head.html puts
// <meta name="syncwatch-help"> and a script that defines window.SyncwatchHelp. Without them there is no Help icon.
interface HelpApi {
  toggle?: () => void;
  setContext?: (c: { section?: string; path?: string; title?: string }) => void;
}
const api = () => (window as unknown as { SyncwatchHelp?: HelpApi }).SyncwatchHelp;

export const hasHelp = (): boolean => typeof document !== 'undefined' && !!document.querySelector('meta[name="syncwatch-help"]');

// Fixed values per screen: a path would carry a join token, an invite or a room id.
const WHERE: Record<Screen['name'], { section: string; path: string; title: string }> = {
  dashboard: { section: 'home', path: '/', title: 'Home' },
  profile: { section: 'account', path: '/profile', title: 'Account' },
  room: { section: 'room', path: '/rooms', title: 'Room' },
  watch: { section: 'room', path: '/watch', title: 'Room (guest)' },
  join: { section: 'join', path: '/join', title: 'Invite' },
  admin: { section: 'admin', path: '/admin', title: 'Admin' },
  login: { section: 'login', path: '/login', title: 'Sign in' },
  gone: { section: 'other', path: '/', title: 'Unavailable' },
  notfound: { section: 'other', path: '/', title: 'Not found' },
  error: { section: 'other', path: '/', title: 'Error' },
};

let context = WHERE.dashboard;

const push = () => {
  try {
    api()?.setContext?.(context);
  } catch {
    /* the widget is optional */
  }
};
// The script is async: the screen set before it ran is pushed once it is there.
addEventListener('load', push);

export function supportContext(screen: Screen) {
  context = WHERE[screen.name];
  push();
}

export const toggleSupport = () => {
  try {
    api()?.toggle?.();
  } catch {
    /* blocked or still loading: nothing to open */
  }
};
