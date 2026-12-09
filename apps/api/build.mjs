// Bundle the service into one ESM file: workspace packages are inlined, direct npm dependencies stay external.
// Types are erased, not checked: typecheck is its own gate in the Dockerfile.
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const here = new URL('.', import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('package.json', here), 'utf8'));

await build({
  entryPoints: [new URL('src/index.ts', here).pathname],
  outdir: new URL('dist', here).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // A package name covers its subpaths: `@sentry/node-core` externalises its deep imports too.
  external: Object.entries(pkg.dependencies ?? {})
    .filter(([, range]) => !String(range).startsWith('workspace:'))
    .map(([name]) => name),
  // Stack traces point at `.ts` lines (`node --enable-source-maps` in CMD).
  sourcemap: true,
  // Inlined CommonJS calls `require`, which ESM lacks without this.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'info',
});
