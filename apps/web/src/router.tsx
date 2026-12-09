import { RequestError } from './ui/util';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';
import { api } from './api';
import { boot } from './boot';
import * as screens from './screens';
type Chunk = { preload(): Promise<unknown> };

// Every screen states what it reads before it is drawn; a switch keeps the old screen up until the new one has
// all of it, then swaps in one frame. Lists are cached by URL: a return shows the cache at once and refreshes
// quietly. A wait past ~150 ms shows a thin line at the top, never a skeleton.

export type Screen =
  | { name: 'dashboard'; url: string; data: Awaited<ReturnType<typeof api.rooms>> }
  | { name: 'profile'; url: string; data: Awaited<ReturnType<typeof api.profile>> }
  | { name: 'room'; url: string; id: string; invite: string | undefined; data: Awaited<ReturnType<typeof api.room>> }
  | { name: 'join'; url: string; token: string; data: Extract<Awaited<ReturnType<typeof api.join>>, { room: unknown }> }
  | { name: 'watch'; url: string; data: Extract<Awaited<ReturnType<typeof api.watch>>, { room: unknown }> }
  | { name: 'admin'; url: string; data: Awaited<ReturnType<typeof api.admin>> }
  | { name: 'login'; url: string; reason: string | null; next: string }
  | { name: 'gone'; url: string }
  | { name: 'notfound'; url: string }
  | { name: 'error'; url: string; code: string };

type Resolved = Screen | { redirect: string };

// The chunks a screen draws with. `load` starts them beside the screen's data; `resolve` waits for them too.
const CHUNKS: Record<Screen['name'], Chunk[]> = {
  dashboard: [screens.Dashboard],
  profile: [screens.Profile],
  room: [screens.RoomPage, screens.RoomView],
  join: [screens.JoinPage, screens.RoomView],
  watch: [screens.WatchPage, screens.RoomView],
  admin: [screens.Admin],
  login: [screens.Login],
  gone: [screens.Gone],
  notfound: [screens.NotFound],
  error: [screens.ErrorScreen],
};
const start = (name: Screen['name']) => CHUNKS[name].forEach((chunk) => void chunk.preload());
// A chunk that fails twice is drawn anyway: the screen throws to the error boundary (a stale one reloads the page once).
const settled = (chunk: Chunk) =>
  chunk.preload().then(
    () => true,
    () => chunk.preload().then(() => true, () => false),
  );

const CACHED = new Set(['dashboard', 'profile', 'admin']);
const cache = new Map<string, Screen>();
export const invalidate = () => cache.clear();

const NEXT = /^\/(rooms|join|watch)\/[A-Za-z0-9_-]{1,64}$/;
const safeNext = (raw: string | null) => (raw && NEXT.test(raw) ? raw : '/');
const toLogin = (url: string) => ({ redirect: `/login${url === '/' ? '' : `?next=${encodeURIComponent(url.split('?')[0]!)}`}` });

async function load(url: string): Promise<Resolved> {
  const u = new URL(url, location.origin);
  const path = u.pathname.replace(/\/+$/, '') || '/';
  const search = u.searchParams;
  const me = boot.me;
  let m: RegExpExecArray | null;

  if (path === '/login') {
    if (me) return { redirect: safeNext(search.get('next')) };
    start('login');
    return { name: 'login', url, reason: search.get('reason'), next: safeNext(search.get('next')) };
  }
  // The player chunk starts with the screen's data, never awaited.
  if (/^\/(rooms|watch)\//.test(path)) void import('./room/Player');
  if ((m = /^\/join\/([^/]+)$/.exec(path))) {
    start('join');
    const token = decodeURIComponent(m[1]!);
    const state = await api.join(token);
    if ('to' in state) return { redirect: state.to };
    if ('gone' in state) return { name: 'gone', url };
    return { name: 'join', url, token, data: state };
  }
  if ((m = /^\/watch\/([^/]+)$/.exec(path))) {
    start('watch');
    const state = await api.watch(decodeURIComponent(m[1]!));
    if ('to' in state) return { redirect: state.to };
    return { name: 'watch', url, data: state };
  }

  // Everything below is for accounts only.
  if (!me) return toLogin(url);
  if (path === '/') {
    start('dashboard');
    return { name: 'dashboard', url, data: await api.rooms() };
  }
  if (path === '/profile') {
    start('profile');
    return { name: 'profile', url, data: await api.profile() };
  }
  if (path === '/admin') {
    if (!me.admin) return { name: 'notfound', url };
    start('admin');
    return { name: 'admin', url, data: await api.admin() };
  }
  if ((m = /^\/rooms\/([^/]+)(\/unlock)?$/.exec(path))) {
    const id = decodeURIComponent(m[1]!);
    const invite = search.get('invite') ?? undefined;
    if (m[2]) return { redirect: `/rooms/${encodeURIComponent(id)}${invite ? `?invite=${encodeURIComponent(invite)}` : ''}` };
    start('room');
    return { name: 'room', url, id, invite, data: await api.room(id) };
  }
  return { name: 'notfound', url };
}

export async function resolve(url: string, fresh = false): Promise<Screen> {
  for (let hops = 0; hops < 5; hops++) {
    if (!fresh && cache.has(url)) return cache.get(url)!;
    let r: Resolved;
    try {
      r = await load(url);
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 0;
      if (status === 401) r = toLogin(url);
      else if (status === 404) r = { name: 'notfound', url };
      else if (status === 410) r = { name: 'gone', url };
      else r = { name: 'error', url, code: error instanceof RequestError ? error.code : 'network' };
    }
    if ('redirect' in r) {
      url = r.redirect;
      continue;
    }
    // Cached only once its chunks are in: a cache hit is drawn at once, so it must never suspend or stay broken.
    const ready = (await Promise.all(CHUNKS[r.name].map(settled))).every(Boolean);
    if (ready && CACHED.has(r.name)) cache.set(url, r);
    return r;
  }
  return { name: 'notfound', url };
}

interface Nav {
  screen: Screen;
  navigate(to: string, opts?: { replace?: boolean }): Promise<void>;
  refresh(): Promise<void>;
}

const NavContext = createContext<Nav | null>(null);

export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error('useNav outside Router');
  return nav;
}

export function Router({ initial, children }: { initial: Screen; children: (screen: Screen) => React.ReactNode }) {
  const [screen, setScreen] = useState(initial);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const show = useCallback(async (to: string, mode: 'push' | 'replace' | 'none', fresh = false) => {
    const id = ++seq.current;
    const wasCached = !fresh && cache.has(to);
    const timer = setTimeout(() => id === seq.current && setBusy(true), 150);
    const next = await resolve(to, fresh);
    clearTimeout(timer);
    if (id !== seq.current) return;
    setBusy(false);
    if (mode !== 'none') history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', next.url);
    else if (next.url !== location.pathname + location.search) history.replaceState(null, '', next.url);
    setScreen(next);
    if (mode === 'push') window.scrollTo(0, 0);
    // A cached list was shown at once; now bring it up to date without a second wait.
    if (wasCached) {
      void resolve(next.url, true).then((latest) => {
        if (id === seq.current) setScreen(latest);
      });
    }
  }, []);

  useEffect(() => {
    const onPop = () => void show(location.pathname + location.search, 'none');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [show]);

  const nav: Nav = {
    screen,
    navigate: (to, opts) => show(to, opts?.replace ? 'replace' : 'push'),
    refresh: () => show(screen.url, 'none', true),
  };

  return (
    <NavContext.Provider value={nav}>
      {busy && <div className="nav-progress" role="progressbar" aria-label="Loading" />}
      {children(screen)}
    </NavContext.Provider>
  );
}

export function Link({ href, onClick, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const { navigate } = useNav();
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    void navigate(href);
  };
  return (
    <a href={href} onClick={click} {...rest}>
      {children}
    </a>
  );
}
