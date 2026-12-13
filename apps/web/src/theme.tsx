import { Button } from './ui/Button';
import { useState } from 'react';
import { Tooltip } from './ui/tooltip';

type Theme = 'system' | 'light' | 'dark';
const KEY = 'syncwatch-theme';
const NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const LABEL: Record<Theme, string> = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };

function read(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

// data-theme, not style.colorScheme: the palette in styles.css keys on it (see the note there).
export function applyTheme(theme: Theme = read()): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(read);
  const next = () => {
    const t = NEXT[theme];
    setTheme(t);
    applyTheme(t);
    try {
      if (t === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, t);
    } catch {
      /* private window: the choice lasts this tab */
    }
  };
  return (
    <Tooltip text={LABEL[theme]}>
      <Button variant="ghost" size="icon" aria-label={LABEL[theme]} onClick={next}>
        <svg viewBox="0 0 20 20" className="size-5" aria-hidden>
          <circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {theme !== 'light' && <path d="M10 3.5a6.5 6.5 0 0 1 0 13Z" fill="currentColor" />}
          {theme === 'system' && <path d="M10 3.5a6.5 6.5 0 0 0 0 13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="1.5 2" />}
        </svg>
      </Button>
    </Tooltip>
  );
}
