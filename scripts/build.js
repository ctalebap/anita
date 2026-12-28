// Builds dist/chrome and dist/firefox from src/, and zips both into dist/.
// Firefox differs only in the manifest: an event-page background (scripts) instead of
// a service worker, and a gecko id.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const dist = join(root, 'dist');
export const GECKO_ID = 'anita@nit-diary';

export function firefoxManifest(m) {
  const out = structuredClone(m);
  out.background = { scripts: [m.background.service_worker], type: 'module' };
  out.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      // Not in the Mozilla catalogue, so Firefox looks for new versions on our site
      // (updates.json is written by build-site.js). It still accepts Mozilla-signed files only.
      update_url: new URL('updates.json', m.homepage_url).href,
      strict_min_version: '142.0',
      data_collection_permissions: { required: ['authenticationInfo', 'personallyIdentifyingInfo'] },
    },
  };
  return out;
}

function build(target) {
  const dir = join(dist, target);
  rmSync(dir, { recursive: true, force: true });
  cpSync(src, dir, { recursive: true });
  const manFile = join(dir, 'manifest.json');
  const m = JSON.parse(readFileSync(manFile, 'utf8'));
  writeFileSync(manFile, JSON.stringify(target === 'firefox' ? firefoxManifest(m) : m, null, 2) + '\n');
  const zip = join(dist, `anita-${target}-${m.version}.zip`);
  rmSync(zip, { force: true });
  const webExt = join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js');
  execFileSync(process.execPath, [webExt, 'build', '-s', dir, '-a', dist, '--filename', `anita-${target}-${m.version}.zip`, '--overwrite-dest'], { stdio: 'ignore' });
  console.log(`${target}: ${dir}\n  zip: ${zip}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(dist, { recursive: true });
  const targets = process.argv.slice(2);
  for (const t of targets.length ? targets : ['chrome', 'firefox']) build(t);
}
