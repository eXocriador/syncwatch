// @vitest-environment node
import { describe, expect, it } from 'vitest';
// Through Vite, as the app reads it: typed by vite/client, no node types in a browser package.
import css from './styles.css?raw';

// AC4: every pair of the contrast decision meets its floor in both themes, read from styles.css itself. syncwatch's
// sheet has no light-dark(): light is `:root`, dark is `:root[data-theme="dark"], .scheme-dark`, and the
// prefers-color-scheme block repeats the dark one (checked equal below).

type Theme = 'light' | 'dark';
type Rgba = { r: number; g: number; b: number; a: number };

/** Splits at `sep` outside parentheses. */
function splitTop(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === sep && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Custom properties of the innermost block whose selector list is exactly `selectors`. */
function block(selectors: string[]): Map<string, string> {
  const want = [...selectors].sort().join('|');
  for (const match of clean.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const selector = splitTop(match[1] ?? '', ',')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .sort()
      .join('|');
    if (selector !== want) continue;
    const decls = new Map<string, string>();
    for (const decl of splitTop(match[2] ?? '', ';')) {
      const colon = decl.indexOf(':');
      if (colon < 0) continue;
      const name = decl.slice(0, colon).trim();
      if (name.startsWith('--')) decls.set(name, decl.slice(colon + 1).replace(/\s+/g, ' ').trim());
    }
    return decls;
  }
  throw new Error(`styles.css: no \`${selectors.join(', ')} { … }\` block`);
}

const light = block([':root']);
const dark = block([':root[data-theme="dark"]', '.scheme-dark']);
const systemDark = block([':root:not([data-theme="light"])']);
// A dark token not set in the dark block falls back to the light one, as in the cascade.
const themes: Record<Theme, Map<string, string>> = { light, dark: new Map([...light, ...dark]) };

/** The token's value in a theme, `var()` followed. */
function resolve(token: string, theme: Theme, seen: string[] = []): string {
  if (seen.includes(token)) throw new Error(`styles.css: var() cycle ${[...seen, token].join(' → ')}`);
  const raw = themes[theme].get(token);
  if (raw === undefined) throw new Error(`styles.css: ${token} is not declared for ${theme}`);
  const ref = /^var\(\s*(--[\w-]+)\s*(?:,([\s\S]*))?\)$/.exec(raw);
  return ref ? resolve(ref[1] ?? '', theme, [...seen, token]) : raw;
}

function parseColor(value: string): Rgba {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    let h = hex[1] ?? '';
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) throw new Error(`not a colour: ${value}`);
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(v);
  if (rgb) {
    const [channels = '', alpha] = (rgb[1] ?? '').split('/');
    const parts = channels.split(/[\s,]+/).filter(Boolean);
    const extra = alpha ?? (parts.length === 4 ? parts[3] : undefined);
    const num = (s: string, max: number) => (s.endsWith('%') ? (parseFloat(s) / 100) * max : parseFloat(s));
    const [r = '', g = '', b = ''] = parts;
    return { r: num(r, 255), g: num(g, 255), b: num(b, 255), a: extra === undefined ? 1 : num(extra.trim(), 1) };
  }
  throw new Error(`not a colour this test reads: ${value}`);
}

const color = (token: string, theme: Theme) => parseColor(resolve(token, theme));

function over(top: Rgba, under: Rgba): Rgba {
  const mix = (t: number, u: number) => t * top.a + u * (1 - top.a);
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a: 1 };
}

function luminance({ r, g, b }: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg: Rgba, bg: Rgba): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ['--surface-page', '--surface-sunken', '--surface-raised', '--surface-lift'];
const TONES = ['--ok', '--caution', '--critical'];
const TINT = 0.15;

type Pair = { text: string; on: string; floor: number; tint?: { of: string; alpha: number } };

// The template's pairs, fitted to syncwatch's roles: `--accent` is a fill only (white words on it: buttons, the brand
// mark), never words; its words are `--accent-bright` (text-accent-soft), also on the accent's 10 % tint (Voice.tsx).
// There is no solid critical fill (the danger button is a tint), so no `--on-critical` pair.
const pairs: Pair[] = [
  ...[...SURFACES, '--surface-chip'].map((on) => ({ text: '--text-primary', on, floor: 7 })),
  ...['--text-secondary', '--text-tertiary', '--accent-bright', ...TONES].flatMap((text) => SURFACES.map((on) => ({ text, on, floor: 4.5 }))),
  ...['--text-secondary', '--accent-bright', ...TONES].map((text) => ({ text, on: '--surface-chip', floor: 4.5 })),
  { text: '--on-accent', on: '--accent', floor: 4.5 },
  ...TONES.flatMap((text) => SURFACES.map((on) => ({ text, on, floor: 4.5, tint: { of: text, alpha: TINT } }))),
  ...SURFACES.map((on) => ({ text: '--accent-bright', on, floor: 4.5, tint: { of: '--accent', alpha: 0.1 } })),
];

describe('AC4 styles.css contrast', () => {
  it('AC4 the system dark block and the chosen dark block are the same', () => {
    expect(Object.fromEntries(systemDark)).toEqual(Object.fromEntries(dark));
  });

  for (const theme of ['light', 'dark'] as const) {
    it(`AC4 ${theme}: the theme block parses and every token in it resolves`, () => {
      expect(themes[theme].size).toBeGreaterThan(0);
      for (const token of [...SURFACES, '--surface-chip', '--text-primary', '--text-secondary', '--text-tertiary', '--accent', '--accent-bright', '--on-accent', ...TONES]) {
        const c = color(token, theme);
        expect(c.a, `${theme} ${token} must be opaque`).toBe(1);
      }
    });

    for (const { text, on, floor, tint } of pairs) {
      const label = tint ? `${text} on the ${tint.alpha * 100} % tint of ${tint.of} over ${on}` : `${text} on ${on}`;
      it(`AC4 ${theme}: ${label} ≥ ${floor}:1`, () => {
        const fg = color(text, theme);
        const surface = color(on, theme);
        const bg = tint ? over({ ...color(tint.of, theme), a: tint.alpha }, surface) : surface;
        const ratio = contrast(fg, bg);
        expect(ratio, `${theme}: ${label} is ${ratio.toFixed(2)}:1, floor ${floor}:1`).toBeGreaterThanOrEqual(floor);
      });
    }

    it(`${theme}: a field's edge ≥ 3:1 on the page and on a panel`, () => {
      for (const on of ['--surface-page', '--surface-raised']) {
        expect(contrast(color('--line-control', theme), color(on, theme))).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
