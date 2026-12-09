import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// EXTENSIONS_DIR: what one deployment adds without a fork. `head.html` goes before `</head>` of the app page (a
// widget's <script>, a meta tag); `public/` files are served at the site root. An extension fills paths the app does
// not have and may replace only robots.txt and sitemap.xml; the app's own pages, API, assets and files stay its own.

export interface Extensions {
  head: string;
  /** URL path → the file under `root`. */
  files: Map<string, { root: string; name: string }>;
}

const REPLACEABLE = new Set(['/robots.txt', '/sitemap.xml']);
const RESERVED = /^\/(api|health|assets|uploads|media|sample)(\/|$)|^\/(welcome|favicon\.ico|index\.html|welcome\.html)?$/;

function walk(root: string, dir = root, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    // Hidden files stay hidden; `.well-known/` is the one dot folder a site publishes.
    if (name.startsWith('.') && !(name === '.well-known' && dir === root)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(root, full, out);
    else out.push(relative(root, full));
  }
  return out;
}

export function readExtensions(dir: string | null, webDist = ''): Extensions {
  const none: Extensions = { head: '', files: new Map() };
  if (!dir) return none;
  const headFile = join(dir, 'head.html');
  const head = existsSync(headFile) ? readFileSync(headFile, 'utf8').trim() : '';
  const root = join(dir, 'public');
  const files = new Map<string, { root: string; name: string }>();
  if (existsSync(root)) {
    for (const name of walk(root)) {
      const path = `/${name.split(sep).join('/')}`;
      if (!/^[\w./-]+$/.test(path) || RESERVED.test(path)) continue;
      if (!REPLACEABLE.has(path) && webDist && existsSync(join(webDist, name))) continue;
      files.set(path, { root, name });
    }
  }
  return { head: head ? `${head}\n` : '', files };
}
