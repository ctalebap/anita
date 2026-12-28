// Builds the Firefox add-on and signs it through addons.mozilla.org as "unlisted":
// Mozilla signs it, it is not shown in the AMO catalogue. Result: dist/anita-firefox-<version>.xpi,
// installable permanently in regular Firefox.
//
// Needs AMO API credentials (addons.mozilla.org → Developer Hub → Manage API Keys):
//   AMO_JWT_ISSUER, AMO_JWT_SECRET
// Every upload needs a new version in src/manifest.json: AMO refuses a version twice.
import { execFileSync } from 'node:child_process';
import { readdirSync, renameSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const key = (process.env.AMO_JWT_ISSUER || '').trim();
const secret = (process.env.AMO_JWT_SECRET || '').trim();
if (!key || !secret) {
  console.error('Set AMO_JWT_ISSUER and AMO_JWT_SECRET (addons.mozilla.org → Manage API Keys).');
  process.exit(1);
}
// Catch the usual paste mistakes without printing the values.
if (!/^user:\d+:\d+$/.test(key)) {
  console.error('AMO_JWT_ISSUER does not look like "user:<digits>:<digits>": the issuer and secret may be swapped, or extra text was pasted.');
  process.exit(1);
}
if (!/^[0-9a-f]{64}$/i.test(secret)) {
  console.error('AMO_JWT_SECRET does not look like a 64-character hex string: it may be the issuer, or extra text was pasted.');
  process.exit(1);
}
const version = JSON.parse(readFileSync(join(root, 'src', 'manifest.json'), 'utf8')).version;

execFileSync(process.execPath, [join(root, 'scripts', 'build.js'), 'firefox'], { stdio: 'inherit' });

const outDir = join(root, 'dist', 'signed');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
execFileSync(process.execPath, [
  join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js'), 'sign',
  '--source-dir', join(root, 'dist', 'firefox'),
  '--artifacts-dir', outDir,
  '--channel', 'unlisted',
  '--approval-timeout', String(20 * 60_000),
], { stdio: 'inherit', env: { ...process.env, WEB_EXT_API_KEY: key, WEB_EXT_API_SECRET: secret } });

const xpi = readdirSync(outDir).find((f) => f.endsWith('.xpi'));
if (!xpi) throw new Error('web-ext sign produced no .xpi');
const target = join(root, 'dist', `anita-firefox-${version}.xpi`);
renameSync(join(outDir, xpi), target);
rmSync(outDir, { recursive: true, force: true });
console.log(`signed: ${target}`);
