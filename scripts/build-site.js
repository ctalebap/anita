// Builds the public website into dist/site from site/, with the latest released
// extension files next to the pages (the site does not link to GitHub Releases, so it
// also works while this repository is private). Needs the GitHub CLI, signed in.
// Also writes updates.json, where installed Firefox copies look for a new version.
//   node scripts/build-site.js [base URL]
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { GECKO_ID } from './build.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'site');
const { homepage_url: home } = JSON.parse(readFileSync(join(root, 'src', 'manifest.json'), 'utf8'));
const base = (process.argv[2] || home).replace(/\/+$/, '');
const gh = (...args) => execFileSync('gh', args, { cwd: root, encoding: 'utf8' }).trim();

const tag = gh('release', 'view', '--json', 'tagName', '--jq', '.tagName');
const version = tag.replace(/^v/, '');

rmSync(out, { recursive: true, force: true });
cpSync(join(root, 'site'), out, { recursive: true });
for (const s of [32, 128]) cpSync(join(root, 'src', 'icons', `${s}.png`), join(out, 'img', `icon-${s}.png`));
mkdirSync(join(out, 'download'));
for (const f of [`anita-firefox-${version}.xpi`, `anita-chrome-${version}.zip`]) {
  gh('release', 'download', tag, '--pattern', f, '--dir', join(out, 'download'));
}
for (const page of ['index.html', 'en/index.html']) {
  const file = join(out, page);
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll('{{version}}', version).replaceAll('{{base}}', base));
}
const xpi = `anita-firefox-${version}.xpi`;
const update_hash = `sha256:${createHash('sha256').update(readFileSync(join(out, 'download', xpi))).digest('hex')}`;
writeFileSync(join(out, 'updates.json'), JSON.stringify({
  addons: { [GECKO_ID]: { updates: [{ version, update_link: `${base}/download/${xpi}`, update_hash }] } },
}, null, 2));
writeFileSync(join(out, '.nojekyll'), '');
console.log(`site for Anita ${version}: ${out}\n  address: ${base}/`);
