// Pictures for site/: the logo crop, popup screenshots (the real popup from src/, with
// made-up data) and the link-preview card. Run after changing the popup or the logo:
//   node scripts/make-site-images.js
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'site', 'img');
const ORIGIN = 'http://anita.test';
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png' };

// Runs in the popup page before its own script: just enough of the extension API.
function stubApi() {
  const now = Date.now();
  const hours = (h) => now - h * 3600_000;
  const date = (offset) => {
    const d = new Date(now + offset * 86400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const item = (n, kind, subject, day, at, before, after, read = false) => ({
    id: `i${n}`, kind, childId: 'c', childName: 'Дитина', targetKey: `t${n}`, subject,
    lessonDate: date(day), lessonNumber: 1, eventAt: at, before, after, read,
  });
  const data = {
    items: [
      item(1, 'mark-added', 'Математика', -1, hours(0), null, { label: '11', journalDayColumnName: 'Зошит', notes: 'Молодець!' }),
      item(2, 'hw-changed', 'Українська мова', 1, hours(0), { text: 'Вправа 214' }, { text: 'Вправа 216, вивчити правило' }),
      item(3, 'mark-changed', 'Інформатика', -2, hours(0), { label: '8' }, { label: '10' }),
      item(4, 'hw-added', 'Географія', 2, hours(24), null, { text: 'Параграф 18, контурна карта' }, true),
      item(5, 'mark-added', 'Англійська мова', -2, hours(24), null, { label: '9' }, true),
    ],
    selected: { 'c|t2': true },
    children: [{ id: 'c', schoolId: 1 }],
    lastSync: { ok: true, at: now - 4 * 60_000 },
    auth: { login: '' },
  };
  globalThis.chrome = {
    runtime: { getManifest: () => ({ version: '', homepage_url: '' }), sendMessage: async () => ({}) },
    permissions: { contains: async () => true, request: async () => true },
    storage: { local: { get: async () => data }, onChanged: { addListener() {} } },
  };
}

// Runs in a blank page: crop the head out of the logo.
async function cropLogo(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = 880; c.height = 880;
  c.getContext('2d').drawImage(img, 260, 75, 880, 880, 0, 0, 880, 880);
  return c.toDataURL('image/webp', 0.86).split(',')[1];
}

const browser = await chromium.launch({ channel: 'chromium' });
try {
  const logo = `data:image/webp;base64,${readFileSync(join(root, 'design', 'logo.webp')).toString('base64')}`;
  const blank = await browser.newPage();
  const anita = await blank.evaluate(cropLogo, logo);
  writeFileSync(join(out, 'anita.webp'), Buffer.from(anita, 'base64'));

  for (const colorScheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 560 }, deviceScaleFactor: 2, colorScheme });
    const page = await ctx.newPage();
    await page.clock.setFixedTime(new Date(2026, 11, 9, 16, 20)); // a Wednesday: no weekend lessons
    await page.addInitScript(stubApi);
    await page.route(`${ORIGIN}/**`, (r) => {
      const file = join(root, 'src', new URL(r.request().url()).pathname);
      return r.fulfill({ contentType: TYPES[extname(file)], body: readFileSync(file) });
    });
    await page.goto(`${ORIGIN}/popup/popup.html`);
    await page.locator('.item').first().waitFor();
    await page.locator('body').screenshot({ path: join(out, `popup-${colorScheme}.png`) });
    await ctx.close();
  }

  const popup = readFileSync(join(out, 'popup-light.png')).toString('base64');
  for (const [lang, title] of [['uk', 'Що нового в щоденнику НІТ'], ['en', 'What’s new in the NIT school diary']]) {
    const card = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await card.setContent(`<style>*{box-sizing:border-box}body{margin:0;height:630px;overflow:hidden;background:#e3b4ea;color:#1c0f63;
      font:800 74px/1.05 "Segoe UI",sans-serif;padding:70px;position:relative}
      .a{width:170px;border-radius:38px;border:7px solid #1c0f63;display:block;margin-bottom:36px}p{margin:0;width:600px}
      .p{position:absolute;right:70px;top:70px;width:440px;border-radius:18px;border:7px solid #1c0f63}</style>
      <img class="a" src="data:image/webp;base64,${anita}"><p>${title}</p><img class="p" src="data:image/png;base64,${popup}">`);
    await card.waitForFunction(() => [...document.images].every((i) => i.complete));
    await card.screenshot({ path: join(out, `card-${lang}.png`) });
  }
} finally {
  await browser.close();
}
console.log('site pictures written to', out);
