// End-to-end run in real Chromium: loads the extension (pointed at a local mock of NIT),
// signs in, syncs, changes the diary, syncs again and clicks through the popup.
// Screenshots go to e2e/out/.
import { chromium } from 'playwright';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createMock, oidAt, TEST_LOGIN, PARENT } from './mock-nit.js';
import { fakeDiaryHtml } from './fake-diary.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'e2e', 'out');
mkdirSync(out, { recursive: true });

let diaryPage = () => '';
const mock = createMock({ pageHtml: () => diaryPage() });
const port = await mock.listen();
const base = `http://127.0.0.1:${port}`;

// Copy the extension and point it at the mock.
const ext = join(tmpdir(), `anita-e2e-${Date.now()}`);
cpSync(join(root, 'src'), ext, { recursive: true });
// The diary tabs Anita opens also go to the mock (Playwright can't intercept them).
const bgFile = join(ext, 'background.js');
writeFileSync(bgFile, readFileSync(bgFile, 'utf8').replaceAll("'https://app.nit.school'", `'${base}'`));
const apiFile = join(ext, 'lib', 'nit-api.js');
writeFileSync(apiFile, readFileSync(apiFile, 'utf8')
  .replaceAll('https://api.nit.school', base).replaceAll('https://is.nit.school', base));
const manFile = join(ext, 'manifest.json');
const man = JSON.parse(readFileSync(manFile, 'utf8'));
man.host_permissions = [`${base}/*`];
man.content_scripts[0].matches = ['https://app.nit.school/*', `${base}/*`];
writeFileSync(manFile, JSON.stringify(man));

// Diary data relative to today.
const now = new Date();
const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
const day = (offset) => { const d = new Date(monday); d.setDate(d.getDate() + offset); return d; };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hoursAgo = (h) => new Date(Date.now() - h * 3600_000);

const math = { date: iso(day(-7)), number: 1, subject: 'Математика', homework: 'П.21. Виконати № 778; 787.',
  homeworkId: 'hw-math', homeworkUpdatedAt: hoursAgo(30).toISOString(),
  marks: [{ id: oidAt(hoursAgo(26), 1), point: '8', journalDayColumnName: 'Зошит' }] };
const steam = { date: iso(day(4)), number: 1, subject: 'STEAM', homework: 'Принести роботу',
  homeworkId: 'hw-steam', homeworkUpdatedAt: hoursAgo(20).toISOString(), marks: [] };
const german = { date: iso(day(-6)), number: 3, subject: 'Іноземна мова (німецька)', homework: null,
  marks: [{ id: oidAt(hoursAgo(50), 2), point: '11', notes: 'Молодець!' }] };
const old = { date: iso(day(-20)), number: 2, subject: 'Українська мова', homework: 'Стара вправа',
  homeworkId: 'hw-old', homeworkUpdatedAt: hoursAgo(24 * 20).toISOString(), marks: [{ id: oidAt(hoursAgo(24 * 19), 3), point: '9' }] };
mock.lessons.push(math, steam, german, old);

const userDataDir = join(tmpdir(), `anita-profile-${Date.now()}`);
const ctx = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: { width: 420, height: 600 },
});

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✔ ${name}`); } catch (e) { results.push(`✘ ${name}: ${e.message}`); throw e; }
};

try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  const badge = () => sw.evaluate(() => chrome.action.getBadgeText({}));
  // The popup shows a click at once; storage and the badge follow a moment later.
  const badgeIs = async (want) => {
    for (let i = 0; i < 50 && await badge() !== want; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await badge(), want);
  };
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const popup = `chrome-extension://${extId}/popup/popup.html`;
  await page.goto(popup);

  await step('login form shows when signed out', async () => {
    await page.locator('#login').waitFor({ state: 'visible' });
    await page.screenshot({ path: join(out, '1-login.png') });
  });

  // No-password mode: a (fake) app.nit.school tab with a signed-in session.
  const siteExp = Math.floor(Date.now() / 1000) + 900;
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const siteToken = `${b64u({ alg: 'none' })}.${b64u({ sub: PARENT, exp: siteExp })}.x`;
  diaryPage = () => fakeDiaryHtml({ lessons: mock.lessons, siteToken, siteExp });
  await ctx.route('https://app.nit.school/**', (r) => r.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: fakeDiaryHtml({ lessons: mock.lessons, siteToken, siteExp }),
  }));

  await step('no password: an open NIT tab is enough to sync', async () => {
    const site = await ctx.newPage();
    await site.goto('https://app.nit.school/children');
    await page.locator('.item').first().waitFor({ timeout: 15000 });
    assert.ok(await page.locator('#site-mode').isVisible(), 'site-mode note');
    assert.ok(await page.locator('#login').isHidden(), 'no login form');
    const { lastSync, siteAccess, auth } = await sw.evaluate(() => chrome.storage.local.get(['lastSync', 'siteAccess', 'auth']));
    assert.equal(lastSync.mode, 'site');
    assert.equal(auth, undefined);
    assert.ok(!JSON.stringify(siteAccess).includes('site-refresh'), 'site refresh token not taken');
    assert.equal(mock.log.filter((l) => l.includes('/connect/token')).length, 0, 'no token calls');
    await page.screenshot({ path: join(out, '1b-site-mode.png') });
    await site.close();
  });

  await step('no password: expired site token waits quietly', async () => {
    await sw.evaluate(async () => {
      const { siteAccess } = await chrome.storage.local.get('siteAccess');
      await chrome.storage.local.set({ siteAccess: { ...siteAccess, expiresAt: 0 } });
    });
    await page.click('#refresh');
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('чекає на вкладку NIT'));
    assert.ok(!(await badge()).includes('!'), 'no error badge');
    assert.ok(await page.locator('#notice').isHidden(), 'no error notice');
  });

  await step('no password: "sign in" link opens the login form', async () => {
    await page.click('#show-login');
    await page.locator('#login').waitFor({ state: 'visible' });
  });

  await step('wrong password shows an error', async () => {
    await page.fill('#username', TEST_LOGIN.username);
    await page.fill('#password', 'wrong');
    await page.click('#login-btn');
    await page.locator('#login-error').filter({ hasText: 'Невірний' }).waitFor();
  });

  await step('sign in and first sync shows recent changes only', async () => {
    await page.fill('#password', TEST_LOGIN.password);
    await page.click('#login-btn');
    await page.locator('#login').waitFor({ state: 'hidden' });
    await page.locator('.item').first().waitFor();
    const subjects = await page.locator('.item .subj').allTextContents();
    assert.ok(subjects.includes('Математика'), 'math');
    assert.ok(subjects.includes('STEAM'), 'steam homework');
    assert.ok(!subjects.includes('Українська мова'), 'old stuff not shown');
    // Items may already be there from no-password mode: wait for the login round trip to finish.
    await page.waitForFunction(() => document.querySelector('#password').value === '' && !document.querySelector('#refresh').classList.contains('spin'));
    const { auth } = await sw.evaluate(() => chrome.storage.local.get('auth'));
    assert.ok(!JSON.stringify(auth).includes(TEST_LOGIN.password), 'password not stored');
    assert.equal(await badge(), String(await page.locator('.item.unread').count()));
    await page.screenshot({ path: join(out, '2-first-sync.png') });
  });

  await step('mark all read clears the badge', async () => {
    await page.click('#all-read');
    await page.waitForFunction(() => !document.querySelector('.item.unread'));
    assert.equal(await badge(), '');
  });

  // Teacher changes things.
  math.marks[0].point = '10';
  steam.homework = 'Завдання в зошиті';
  steam.homeworkUpdatedAt = new Date().toISOString();
  german.marks[0].notes = 'Чудово!';
  mock.lessons.push({ date: iso(day(-3)), number: 4, subject: 'Інформатика', homework: null,
    marks: [{ id: oidAt(new Date(), 4), point: '12' }] });
  old.marks = []; // inside the 3-week window: shows as removed

  await step('refresh finds changed mark, changed homework, new mark', async () => {
    await page.click('#refresh');
    await page.waitForFunction(() => document.querySelectorAll('.item.unread').length >= 5);
    const unread = page.locator('.item.unread');
    const texts = await unread.allInnerTexts();
    const all = texts.join('\n---\n');
    assert.match(all, /Оцінку змінено/);
    assert.match(all, /Змінено д\.з\./);
    assert.match(all, /Нова оцінка/);
    assert.match(all, /Оцінку видалено/);
    const mathRow = unread.filter({ hasText: 'Математика' });
    assert.equal(await mathRow.locator('del').first().textContent(), '8');
    const steamRow = unread.filter({ hasText: 'STEAM' });
    assert.equal(await steamRow.locator('del').textContent(), 'Принести роботу');
    assert.equal(await badge(), '5');
    await page.screenshot({ path: join(out, '3-changes.png') });
  });

  await step('mark one read, then unread again', async () => {
    const row = page.locator('.item', { hasText: 'Інформатика' });
    await row.locator('.toggle').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.item')].some((e) => e.textContent.includes('Інформатика') && !e.classList.contains('unread')));
    await badgeIs('4');
    await page.locator('.item', { hasText: 'Інформатика' }).locator('.toggle').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.item.unread')].some((e) => e.textContent.includes('Інформатика')));
    await badgeIs('5');
  });

  await step('click on an item marks it read', async () => {
    await page.locator('.item.unread', { hasText: 'Інформатика' }).locator('.body').click();
    await page.waitForFunction(() => ![...document.querySelectorAll('.item.unread')].some((e) => e.textContent.includes('Інформатика')));
  });

  await step('checkbox selection is independent of read and survives reopening', async () => {
    const steamRow = page.locator('.item.unread', { hasText: 'STEAM' });
    await steamRow.locator('input[type=checkbox]').check();
    await page.waitForFunction(() => document.querySelector('[data-count=selected]').textContent.includes('1'));
    assert.ok(await page.locator('.item', { hasText: 'STEAM' }).first().evaluate((e) => e.classList.contains('unread')), 'still unread');
    await page.reload();
    await page.locator('.item').first().waitFor();
    await page.click('button[data-filter=selected]');
    const subs = await page.locator('.item .subj').allTextContents();
    assert.deepEqual(subs, ['STEAM']);
    assert.ok(await page.locator('.item input[type=checkbox]').isChecked());
    await page.screenshot({ path: join(out, '4-selected.png') });
  });

  await step('selection follows the homework when it changes again', async () => {
    await page.click('#all-read');
    steam.homework = 'Завдання в зошиті, с. 12';
    steam.homeworkUpdatedAt = new Date().toISOString();
    await page.click('#refresh');
    await page.click('button[data-filter=all]');
    await page.waitForFunction(() => document.querySelectorAll('.item.unread').length === 1);
    const row = page.locator('.item.unread');
    assert.ok(await row.locator('input[type=checkbox]').isChecked(), 'new item about the same homework is checked');
    await page.click('#clear-selection');
    await page.waitForFunction(() => !document.querySelector('.item input:checked'));
  });

  await step('filters', async () => {
    await page.click('button[data-filter=mark]');
    for (const k of await page.locator('.item').evaluateAll((els) => els.map((e) => e.dataset.kind))) assert.match(k, /^mark-/);
    await page.click('button[data-filter=hw]');
    for (const k of await page.locator('.item').evaluateAll((els) => els.map((e) => e.dataset.kind))) assert.match(k, /^hw-/);
    await page.click('button[data-filter=unread]');
    assert.equal(await page.locator('.item').count(), 1);
    await page.click('button[data-filter=all]');
  });

  await step('settings: more weeks back and ahead, saved and used by sync', async () => {
    await page.click('#settings-btn');
    await page.waitForSelector('#settings:not([hidden])');
    assert.equal(await page.inputValue('#weeks-back'), '3');
    assert.equal(await page.inputValue('#weeks-ahead'), '1');
    const unreadBefore = (await page.$$('.item.unread')).length;
    const diaryCalls = () => mock.log.filter((l) => l.includes('/dashboard/diary')).length;
    const before = diaryCalls();
    await page.fill('#weeks-back', '6');
    await page.fill('#weeks-ahead', '2');
    await page.click('#settings-save');
    await page.waitForFunction(() => !document.querySelector('#refresh.spin') && document.getElementById('settings').hidden);
    await page.waitForFunction(() => /Оновлено/.test(document.getElementById('status').textContent));
    const { settings } = await sw.evaluate(() => chrome.storage.local.get('settings'));
    assert.deepEqual(settings, { weeksBack: 6, weeksAhead: 2 });
    assert.equal(diaryCalls() - before, 9, '6 back + this week + 2 ahead');
    assert.equal((await page.$$('.item.unread')).length, unreadBefore, 'older weeks bring no fake news');
    await page.click('#settings-btn');
    assert.equal(await page.inputValue('#weeks-back'), '6');
    await page.screenshot({ path: join(out, '7-settings.png') });
    await page.click('#settings-cancel');
  });

  await step('expired access token is refreshed (rotating refresh token)', async () => {
    await sw.evaluate(async () => {
      const { auth } = await chrome.storage.local.get('auth');
      await chrome.storage.local.set({ auth: { ...auth, expiresAt: 0 } });
    });
    const before = mock.log.filter((l) => l.includes('/connect/token')).length;
    await page.click('#refresh');
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Оновлено'));
    const after = mock.log.filter((l) => l.includes('/connect/token')).length;
    assert.equal(after, before + 1);
    const { lastSync } = await sw.evaluate(() => chrome.storage.local.get('lastSync'));
    assert.ok(lastSync.ok);
  });

  await step('logout falls back to no-password mode, feed stays', async () => {
    await page.click('#logout');
    // A NIT tab was seen earlier, so Anita keeps working through it rather than demanding a login.
    await page.locator('#site-mode').waitFor({ state: 'visible' });
    assert.ok(await page.locator('#login').isHidden());
    assert.ok(await page.locator('#logout').isHidden());
    assert.ok(await page.locator('.item').count() > 0);
    const { auth } = await sw.evaluate(() => chrome.storage.local.get('auth'));
    assert.equal(auth, undefined, 'own session removed');
    await page.screenshot({ path: join(out, '5-logged-out.png') });
  });

  await step('click on an item opens its day in the diary, highlighted', async () => {
    await page.click('button[data-filter=all]');
    // An earlier step's click already opened a diary tab: start without one.
    for (const p of ctx.pages()) if (p.url().includes('/diary')) await p.close();
    const pagesBefore2 = ctx.pages().length;
    const newTab = ctx.waitForEvent('page');
    await page.locator('.item', { hasText: 'Математика' }).first().locator('.body').click();
    const diary = await newTab;
    assert.equal(ctx.pages().length, pagesBefore2 + 1);
    assert.match(diary.url(), /\/children\/.+\/school\/1\/diary$/);
    const hl = diary.locator('[data-anita-highlight]');
    diary.on('console', (m) => console.log('diary console:', m.text()));
    try {
      await hl.waitFor({ timeout: 15000 });
    } catch (e) {
      console.log('diary url:', diary.url(), '| week:', await diary.locator('nit-week-range .date').innerText().catch(() => '?'));
      console.log('pendingJump:', JSON.stringify(await sw.evaluate(() => chrome.storage.local.get('pendingJump'))));
      throw e;
    }
    assert.match(await hl.innerText(), /1-й урок[\s\S]*Математика/);
    const monday = iso(day(-7)).split('-').reverse().slice(0, 2).join('.');
    assert.ok((await diary.locator('nit-week-range .date').innerText()).startsWith(monday), 'stepped back one week');
    await diary.screenshot({ path: join(out, '6-diary-jump.png') });
  });

  await step('a second click reuses the open diary tab', async () => {
    const pagesBefore = ctx.pages().length;
    const diary = ctx.pages().find((p) => p.url().includes('/diary'));
    await diary.waitForTimeout(4200); // let the first highlight fade
    await page.locator('.item', { hasText: 'STEAM' }).first().locator('.body').click();
    const hl = diary.locator('[data-anita-highlight]');
    await hl.waitFor({ timeout: 15000 });
    assert.match(await hl.innerText(), /STEAM/);
    assert.equal(ctx.pages().length, pagesBefore, 'no new tab');
    const { pendingJump } = await sw.evaluate(() => chrome.storage.local.get('pendingJump'));
    assert.equal(pendingJump, undefined);
  });

  await step('about: version and links to the website', async () => {
    await page.click('#settings-btn');
    await page.click('#about-btn');
    assert.ok(await page.locator('#settings').isHidden(), 'one panel at a time');
    assert.equal(await page.locator('#version').textContent(), man.version);
    const hrefs = await page.locator('#about a').evaluateAll((as) => as.map((a) => a.href));
    assert.deepEqual(hrefs, ['', '#update', '#privacy'].map((h) => man.homepage_url + h));
    await page.screenshot({ path: join(out, '8-about.png') });
    await page.click('#about-close');
    assert.ok(await page.locator('#about').isHidden());
  });

  await step('keyboard: focus survives marking an item', async () => {
    const id = await page.locator('.item').first().getAttribute('data-id');
    await page.locator('.item').first().locator('.toggle').focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.activeElement.closest('.item')?.dataset.id), id);
  });

  await step('messages from the site cannot use popup commands', async () => {
    const diary = ctx.pages().find((p) => p.url().includes('/diary'));
    const cdp = await ctx.newCDPSession(diary);
    const worlds = [];
    cdp.on('Runtime.executionContextCreated', (e) => worlds.push(e.context));
    await cdp.send('Runtime.enable');
    const world = worlds.find((w) => w.origin.includes(extId));
    assert.ok(world, 'content script context');
    const run = async (expression) => (await cdp.send('Runtime.evaluate', { contextId: world.id, awaitPromise: true, returnByValue: true, expression })).result.value;
    await run("chrome.runtime.sendMessage({ type: 'clear-data' }).catch(() => null)");
    assert.ok(await page.locator('.item').count() > 0, 'data still there');
    assert.equal(await run("chrome.storage.local.get(null).then(() => 'open', () => 'closed')"), 'closed');
  });

  await step('delete all data asks once, then leaves nothing', async () => {
    await page.click('#settings-btn');
    await page.click('#clear-data');
    assert.ok(await page.locator('.item').count() > 0, 'first click only asks');
    await page.screenshot({ path: join(out, '9-delete.png') });
    await page.click('#clear-data');
    await page.locator('#login').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.item').count(), 0);
    assert.deepEqual(await sw.evaluate(() => chrome.storage.local.get(null)), {});
    assert.equal(await badge(), '');
  });

  await step('no errors in popup console', async () => {
    assert.deepEqual(errors, []);
  });
} finally {
  console.log(results.join('\n'));
  await ctx.close();
  await mock.close();
  rmSync(ext, { recursive: true, force: true });
  rmSync(userDataDir, { recursive: true, force: true });
}
