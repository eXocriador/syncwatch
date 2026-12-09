import { createElement, use, useEffect, type ComponentType } from 'react';

// The product's own name, from index.html's <title> as the page loaded.
const PRODUCT = typeof document === 'undefined' ? '' : document.title;

// The first screen after a load is not a switch: focus stays where the browser put it until the person acts.
let acted = false;
if (typeof window !== 'undefined') {
  const mark = () => {
    acted = true;
  };
  window.addEventListener('pointerdown', mark, { capture: true, once: true });
  window.addEventListener('keydown', mark, { capture: true, once: true });
}

/**
 * One call at the top of every screen: names the tab `<title> · <product>` (empty → the product alone) and, once the
 * person has acted, moves focus to the screen's `h1`, so a keyboard and a screen reader land on the new page instead
 * of the old link. The `h1` gets `tabindex="-1"` if it has none. A screen that stays mounted across routes passes
 * the route as `key`.
 */
export function useScreen(title: string, key: unknown = title) {
  useEffect(() => {
    document.title = title ? `${title} · ${PRODUCT}` : PRODUCT;
    if (!acted) return;
    const frame = requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>('main h1') ?? document.querySelector<HTMLElement>('h1');
      if (!heading) return;
      if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [title, key]);
}

export type LazyScreen<P> = ComponentType<P> & { preload(): Promise<unknown> };

/**
 * A screen in its own chunk. `preload()` starts the fetch: call it with the first screen's data before the first
 * render, and for neighbours once the first screen is drawn. A loaded screen renders at once; an unloaded one
 * suspends, so switch screens inside `startTransition` and the old one stays up until the new one is ready.
 * Not `React.lazy`: that suspends once even when its chunk is already in, which shows a blank frame.
 */
export function lazyScreen<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): LazyScreen<P> {
  let loaded: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  let failed = false;
  // Only an explicit preload() fetches again after a failure. A render keeps the rejected promise, so `use()` throws
  // to the error boundary instead of suspending on a new fetch each retry (an endless loop on a blank page).
  const preload = () => {
    if (!pending || failed) {
      failed = false;
      pending = load().then((module) => (loaded = module.default));
      pending.catch(() => {
        failed = true;
      });
    }
    return pending;
  };
  function Screen(props: P) {
    return createElement(loaded ?? use(pending ?? preload()), props);
  }
  return Object.assign(Screen, { preload });
}
