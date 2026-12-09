import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { mediaPath } from './guest.js';

// The optional library: a folder of films, one sub-folder per film (`<slug>/video.mp4|webm`, `meta.json`, optional
// `poster.jpg` and `*.vtt|*.srt`), mounted read-only into the app (LIBRARY_ROOT) and into the media sidecar at
// /media/library/. A folder is ready once its meta.json exists: whatever fills the library writes it last.
// The format is in the README.

export const LIBRARY_PREFIX = '/media/library/';

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SUBTITLE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(vtt|srt)$/i;
const VIDEOS = ['video.mp4', 'video.webm'] as const;
const META_MAX_BYTES = 64 * 1024;

export function isSlug(value: string): boolean {
  return SLUG.test(value) && !value.includes('..');
}

/** `/media/library/<slug>/<file>` → its parts; anything else (other trees, dot segments, deeper paths) → null. */
export function libraryFile(raw: string | null | undefined, siteHost?: string): { slug: string; file: string } | null {
  const path = mediaPath(raw, siteHost);
  if (!path || !path.startsWith(LIBRARY_PREFIX)) return null;
  const parts = path.slice(LIBRARY_PREFIX.length).split('/');
  if (parts.length !== 2 || !isSlug(parts[0]!) || !isSlug(parts[1]!)) return null;
  return { slug: parts[0]!, file: parts[1]! };
}

/**
 * What a room may point at. `/uploads/*` and outside links as before; under `/media` only a library file,
 * and only when the person setting it is a library member — the room's video is what its members and
 * guests are then let to fetch.
 */
export function mayPlaceInRoom(urls: (string | null | undefined)[], member: boolean, siteHost?: string): boolean {
  // The same reading `/api/media/auth` grants by: a URL it cannot read as /media grants nothing there.
  return urls.every((url) => !mediaPath(url, siteHost)?.startsWith('/media/') || (member && !!libraryFile(url, siteHost)));
}

export interface LibraryMeta {
  title: string;
  source: string | null;
  deliveredAt: string | null;
  durationSec: number | null;
  codecs: string | null;
}

export interface LibraryEntry extends LibraryMeta {
  slug: string;
  video: string;
  poster: string | null;
  subtitles: { src: string; label: string; type: 'vtt' | 'srt' }[];
}

export function parseMeta(text: string): LibraryMeta | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const title = typeof m.title === 'string' ? m.title.replace(/\p{C}/gu, '').trim().slice(0, 200) : '';
  if (!title) return null;
  const short = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);
  const delivered = typeof m.deliveredAt === 'string' && !Number.isNaN(Date.parse(m.deliveredAt)) ? m.deliveredAt : null;
  const duration = typeof m.durationSec === 'number' && Number.isFinite(m.durationSec) && m.durationSec > 0 ? m.durationSec : null;
  const codecs = Array.isArray(m.codecs) ? short(m.codecs.filter((c) => typeof c === 'string').join(', ')) : short(m.codecs);
  return { title, source: short(m.source), deliveredAt: delivered, durationSec: duration, codecs };
}

function subtitleLabel(file: string): string {
  const stem = file.replace(/\.(vtt|srt)$/i, '');
  const tail = stem.split('.').pop() ?? stem;
  return tail === 'video' ? 'Subtitles' : tail;
}

async function readEntry(root: string, slug: string): Promise<LibraryEntry | null> {
  const dir = join(root, slug);
  let names: string[];
  try {
    if (!(await stat(dir)).isDirectory()) return null;
    names = await readdir(dir);
  } catch {
    return null;
  }
  if (!names.includes('meta.json')) return null;
  const video = VIDEOS.find((v) => names.includes(v));
  if (!video) return null;
  let meta: LibraryMeta | null;
  try {
    const metaPath = join(dir, 'meta.json');
    if ((await stat(metaPath)).size > META_MAX_BYTES) return null;
    meta = parseMeta(await readFile(metaPath, 'utf8'));
  } catch {
    return null;
  }
  if (!meta) return null;
  const url = (file: string) => `${LIBRARY_PREFIX}${encodeURIComponent(slug)}/${encodeURIComponent(file)}`;
  return {
    ...meta,
    slug,
    video: url(video),
    poster: names.includes('poster.jpg') ? url('poster.jpg') : null,
    subtitles: names
      .filter((n) => SUBTITLE.test(n))
      .sort()
      .map((n) => ({ src: url(n), label: subtitleLabel(n), type: n.toLowerCase().endsWith('.srt') ? 'srt' : 'vtt' })),
  };
}

/** Ready folders, newest delivery first. A missing root is an empty library, not an error. */
export async function readLibrary(root: string): Promise<LibraryEntry[]> {
  let slugs: string[];
  try {
    slugs = (await readdir(root)).filter(isSlug);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries = (await Promise.all(slugs.map((s) => readEntry(root, s)))).filter((e): e is LibraryEntry => !!e);
  return entries.sort((a, b) => (b.deliveredAt ?? '').localeCompare(a.deliveredAt ?? '') || a.title.localeCompare(b.title));
}
