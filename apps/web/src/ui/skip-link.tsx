import type { MouseEvent, ReactNode } from 'react';
import { cn } from './util';

// Focus the screen's h1 (useScreen makes it focusable), not `main`: a click inside a focused container would
// restart Tab from its top. `href` stays for a link opened without the handler.
function skip(event: MouseEvent<HTMLAnchorElement>) {
  const main = document.getElementById('main');
  const target = main?.querySelector<HTMLElement>('h1') ?? main;
  if (!target) return;
  event.preventDefault();
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
  target.focus();
}

/** The shell's first tabbable element, hidden until focused; the shell's `<main id="main">` is its target. */
export function SkipLink({ children = 'Skip to content', className }: { children?: ReactNode; className?: string | undefined }) {
  return (
    <a
      href="#main"
      onClick={skip}
      className={cn(
        'sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:z-50',
        'focus-visible:animate-fade rounded-lg bg-panel focus-visible:px-3 focus-visible:py-2 text-sm font-medium text-fg shadow-float',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        className,
      )}
    >
      {children}
    </a>
  );
}
