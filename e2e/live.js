// Live check against the real NIT: opens a visible Chromium with the extension,
// waits until you sign in through its popup page, lets it sync, then reports only
// counts (no diary text) and saves a screenshot to e2e/out/live.png.
// The profile in .profile/ keeps the session between runs (gitignored).
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ext = join(root, 'src');
mkdirSync(join(root, 'e2e', 'out'), { recursive: true });

const ctx = await chromium.launchPersistentContext(join(root, '.profile'), {
  channel: 'chromium',
  headless: false,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: { width: 440, height: 640 },
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
const page = ctx.pages()[0] || await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(`chrome-extension://${extId}/popup/popup.html`);
console.log('Popup open. Waiting for sign-in (up to 10 min)…');

const deadline = Date.now() + 10 * 60_000;
let st;
for (;;) {
  st = await sw.evaluate(() => chrome.storage.local.get(['auth', 'lastSync', 'items', 'children', 'snapshots']));
  if (st.lastSync && st.auth) break;
  if (Date.now() > deadline) { console.log('Timed out waiting for sign-in'); break; }
  await page.waitForTimeout(2000);
}

if (st.lastSync) {
  const byKind = {};
  for (const it of st.items || []) byKind[it.kind] = (byKind[it.kind] || 0) + 1;
  const snaps = Object.values(st.snapshots || {});
  console.log(JSON.stringify({
    lastSync: { ok: st.lastSync.ok, error: st.lastSync.error || null },
    children: (st.children || []).length,
    snapshot: snaps.map((s) => ({ from: s.from, to: s.to, homeworks: Object.keys(s.homeworks).length, marks: Object.keys(s.marks).length })),
    items: byKind,
    unread: (st.items || []).filter((i) => !i.read).length,
    badge: await sw.evaluate(() => chrome.action.getBadgeText({})),
    tokenExpiresInMin: st.auth ? Math.round((st.auth.expiresAt - Date.now()) / 60000) : null,
    passwordFieldEmpty: (await page.locator('#password').inputValue()) === '',
    popupErrors: errors,
  }, null, 2));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(root, 'e2e', 'out', 'live.png') });
}
console.log('Leaving the window open for you; close it when done.');
await new Promise((r) => ctx.on('close', r));
