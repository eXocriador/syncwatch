import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from './Button';
import { cn } from './util';

// What browsers say when a lazy chunk is gone: a tab opened before a deploy asks for a hash the server no longer has.
const STALE = /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError/i;
const RELOADED = 'syncwatch:stale-reload';

export function isStaleChunk(error: unknown): boolean {
  return error instanceof Error && (error.name === 'ChunkLoadError' || STALE.test(error.message));
}

/** Reloads to the fresh build, at most once a minute, so a chunk that is really missing shows the error instead of looping. */
function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) < 60_000) return false;
    sessionStorage.setItem(RELOADED, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/** Called once in `main.tsx`, before the first render: Vite's failed preload of a stale chunk reloads to the new version. */
export function reloadOnStaleChunks() {
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadOnce()) event.preventDefault();
  });
}

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Your own face for the failure; `reload` reloads the page. Default: a heading and a Reload button. */
  fallback?: ((error: unknown, reload: () => void) => ReactNode) | undefined;
  /** Clears the failure when it changes: pass the route, so leaving a broken screen draws the next one. */
  resetKey?: unknown;
  onError?: ((error: unknown, info: ErrorInfo) => void) | undefined;
  texts?: { stale?: string; failed?: string; reload?: string } | undefined;
  className?: string | undefined;
}

interface State {
  error: unknown;
  /** A stale chunk whose reload is on its way: nothing is drawn meanwhile. */
  reloading: boolean;
}

/** Around the root (and around a screen inside a shell, so the header stays): a render throw or a stale lazy chunk
 *  shows a way back instead of a blank page. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  override state: State = { error: null, reloading: false };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error, reloading: isStaleChunk(error) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    this.props.onError?.(error, info);
    if (this.state.reloading && !reloadOnce()) this.setState({ reloading: false });
  }

  override componentDidUpdate(previous: ErrorBoundaryProps) {
    if (this.state.error !== null && previous.resetKey !== this.props.resetKey) this.setState({ error: null, reloading: false });
  }

  override render() {
    const { error, reloading } = this.state;
    if (error === null) return this.props.children;
    if (reloading) return null;
    const reload = () => window.location.reload();
    if (this.props.fallback) return this.props.fallback(error, reload);
    const { texts = {}, className } = this.props;
    return (
      <div role="alert" className={cn('mx-auto grid w-full max-w-md animate-rise justify-items-start gap-4 px-4 py-12', className)}>
        <h1 className="text-lg font-semibold text-balance">
          {isStaleChunk(error) ? (texts.stale ?? 'This page was updated while it was open.') : (texts.failed ?? 'This screen failed to draw.')}
        </h1>
        <Button variant="primary" onClick={reload}>
          {texts.reload ?? 'Reload'}
        </Button>
      </div>
    );
  }
}
