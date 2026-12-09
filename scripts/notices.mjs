// Third-party notices for what the browser downloads: every production dependency of the web app with its licence
// text, plus extra files (the font licence). Usage:
//   pnpm --filter @syncwatch/web licenses list --prod --json > licenses.json
//   node scripts/notices.mjs licenses.json out.txt [extra files...]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [input, output, ...extra] = process.argv.slice(2);
if (!input || !output) {
  process.stderr.write('usage: notices.mjs <licenses.json> <out.txt> [extra files...]\n');
  process.exit(2);
}

const byLicense = JSON.parse(readFileSync(input, 'utf8'));
const entries = Object.values(byLicense)
  .flat()
  .sort((a, b) => a.name.localeCompare(b.name));

const licenceText = (dir) => {
  const file = existsSync(dir) ? readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f)) : undefined;
  return file ? readFileSync(join(dir, file), 'utf8').trim() : null;
};

const parts = ['syncwatch: third-party software notices', ''];
for (const e of entries) {
  const text = e.paths.map(licenceText).find(Boolean);
  parts.push('-'.repeat(78), `${e.name} ${e.versions.join(', ')} — ${e.license}`, e.homepage ?? '', '', text ?? `(${e.license}; no licence file in the package)`, '');
}
for (const file of extra) parts.push('-'.repeat(78), readFileSync(file, 'utf8').trim(), '');
writeFileSync(output, `${parts.join('\n')}\n`);
process.stdout.write(`notices: ${entries.length} packages -> ${output}\n`);
