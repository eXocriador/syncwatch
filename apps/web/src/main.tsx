import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { resolve } from './router';
import { Shell } from './screens';
// By file, not through an index: an index would pull every part into the entry chunk.
import { ErrorBoundary, reloadOnStaleChunks } from './ui/error-boundary';
import { applyTheme } from './theme';
import './styles.css';
import './welcome.css';

// Nothing is drawn before it is real: the session is in the page already, then the first screen's data with its
// chunks (router.tsx `resolve`), the shell's chunk beside them, and the font. Until then only the page background.
reloadOnStaleChunks();
applyTheme();
const settled = (preload: () => Promise<unknown>) => preload().catch(() => preload().catch(() => undefined));
const [first] = await Promise.all([resolve(location.pathname + location.search), settled(Shell.preload)]);
if (first.url !== location.pathname + location.search) history.replaceState(null, '', first.url);
await document.fonts.ready.catch(() => {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {/* Drawn only when a chunk failed before the first render and its retry is on the way. */}
      <Suspense>
        <Shell initial={first} />
      </Suspense>
    </ErrorBoundary>
  </StrictMode>,
);
