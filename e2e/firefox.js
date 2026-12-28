// End-to-end run in the installed Firefox (Selenium + geckodriver).
// Default: installs a test copy of the Firefox build whose background answers NIT
// requests from the in-extension mock (Firefox will not let an extension reach a
// server on this machine), and clicks through the popup. Screenshots: e2e/out/ff-*.png.
// LIVE=1: the unchanged build against the real NIT in a visible window; you sign in,
// the script reports counts only.
import { Builder, By, until } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createMock, oidAt, TEST_LOGIN } from './mock-nit.js';
import { fakeDiaryHtml } from './fake-diary.js';
import { GECKO_ID } from '../scripts/build.js';

const LIVE = process.env.LIVE === '1';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'e2e', 'out');
mkdirSync(out, { recursive: true });
execFileSync(process.execPath, [join(root, 'scripts', 'build.js'), 'firefox'], { stdio: 'ignore' });

const stamp = Date.now();
const ext = join(tmpdir(), `anita-ff-${stamp}`);
cpSync(join(root, 'dist', 'firefox'), ext, { recursive: true });
// The diary page itself is an ordinary tab, so it can come from this machine.
const diaryServer = createMock({ pageHtml: () => fakeDiaryHtml({ lessons, siteToken: 'none', siteExp: 0 }) });
if (!LIVE) {
  const base = `http://127.0.0.1:${await diaryServer.listen()}`;
  const manFile = join(ext, 'manifest.json');
  const man = JSON.parse(readFileSync(manFile, 'utf8'));
  man.host_permissions.push('http://127.0.0.1/*');
  man.content_scripts[0].matches.push('http://127.0.0.1/*');
  writeFileSync(manFile, JSON.stringify(man));
  const bgFile = join(ext, 'background.js');
  // tabs.query patterns cannot hold a port.
  writeFileSync(bgFile, readFileSync(bgFile, 'utf8').replace("'https://app.nit.school'", `'${base}'`)
    .replace('url: `${APP}/*`', "url: 'http://127.0.0.1/*'"));
  cpSync(join(root, 'e2e', 'mock-nit.js'), join(ext, 'lib', 'mock-nit.js'));
  cpSync(join(root, 'e2e', 'fake-fetch.js'), join(ext, 'lib', 'fake-fetch.js'));
  const bg = join(ext, 'background.js');
  writeFileSync(bg, `import './lib/fake-fetch.js';\n${readFileSync(bg, 'utf8')}`);
}
const xpiName = `anita-ff-${stamp}.xpi`;
execFileSync(process.execPath, [join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js'), 'build', '-s', ext,
  '-a', tmpdir(), '--filename', xpiName, '--overwrite-dest'], { stdio: 'ignore' });
const xpi = join(tmpdir(), xpiName);

// Diary data relative to today.
const now = new Date();
const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
const day = (o) => { const d = new Date(monday); d.setDate(d.getDate() + o); return d; };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hoursAgo = (h) => new Date(Date.now() - h * 3600_000);
const math = { date: iso(day(-7)), number: 1, subject: 'Математика', homework: 'П.21', homeworkId: 'hw-math',
  homeworkUpdatedAt: hoursAgo(30).toISOString(), marks: [{ id: oidAt(hoursAgo(26), 1), point: '8', journalDayColumnName: 'Зошит' }] };
const steam = { date: iso(day(4)), number: 1, subject: 'STEAM', homework: 'Принести роботу', homeworkId: 'hw-steam',
  homeworkUpdatedAt: hoursAgo(20).toISOString(), marks: [] };
const lessons = [math, steam];

const options = new firefox.Options()
  .setPreference('extensions.webextensions.uuids', JSON.stringify({ [GECKO_ID]: '6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a00' }));
if (!LIVE) options.addArguments('-headless');
// geckodriver flag: lets the test use the browser's own (chrome) context, see below.
const service = new firefox.ServiceBuilder().addArguments('--allow-system-access');
const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`✔ ${name}`); } catch (e) { results.push(`✘ ${name}: ${e.message}`); throw e; }
};
const $ = (css) => driver.findElement(By.css(css));
const $$ = (css) => driver.findElements(By.css(css));
const waitFor = (fn, ms = 15000, msg) => driver.wait(fn, ms, msg);
const inExt = (body, ...args) => driver.executeAsyncScript(
  `const cb = arguments[arguments.length - 1]; const a = Array.from(arguments).slice(0, -1);
   (async () => { ${body} })().then(cb, (e) => cb('ERR ' + e));`, ...args);
const badge = () => inExt('return browser.action.getBadgeText({});');
// The popup shows a click at once; storage and the badge follow a moment later.
const badgeIs = (want) => waitFor(async () => (await badge()) === want, 5000, `badge ${want}`);
const setLessons = () => inExt('await browser.storage.local.set({ __mockLessons: a[0] }); return true;', lessons);
const tokenCalls = () => inExt("const { __mockLog = [] } = await browser.storage.local.get('__mockLog'); return __mockLog.filter((l) => l.includes('/connect/token')).length;");
const shot = async (name) => writeFileSync(join(out, `ff-${name}.png`), await driver.takeScreenshot(), 'base64');
const unreadCount = () => driver.executeScript("return document.querySelectorAll('.item.unread').length;");
// JS click: the popup may re-render between finding an element and clicking it.
const jsClick = (css) => driver.executeScript("document.querySelector(arguments[0]).click();", css);
const isUnread = (id) => driver.executeScript("return !!document.querySelector(`.item.unread[data-id=\"${arguments[0]}\"]`);", id);
const firstUnreadId = () => driver.executeScript("return document.querySelector('.item.unread')?.dataset.id;");
const reload = async () => {
  await driver.executeScript('window.__old = true; location.reload();');
  await waitFor(async () => (await driver.executeScript('return !window.__old && document.readyState === "complete" && document.querySelectorAll(".item, #login:not([hidden])").length > 0;').catch(() => false)));
};
const chromeCtx = async (body, ...args) => {
  await driver.setContext('chrome');
  try { return await inExt(body, ...args); } finally { await driver.setContext('content'); }
};

try {
  await step('install as a temporary add-on', async () => {
    await driver.installAddon(xpi, true);
  });

  // Marionette refuses driver.get() to moz-extension:// pages; open the tab from the
  // browser's chrome context instead, then drive it like any page.
  const host = await chromeCtx('return WebExtensionPolicy.getByID(a[0])?.mozExtensionHostname || null;', GECKO_ID);
  assert.ok(host && !String(host).startsWith('ERR'), `add-on is running (${host})`);
  await chromeCtx(`const win = Services.wm.getMostRecentWindow('navigator:browser');
    win.gBrowser.selectedTab = win.gBrowser.addTab(a[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    return true;`, `moz-extension://${host}/popup/popup.html`);
  await waitFor(async () => {
    for (const h of await driver.getAllWindowHandles()) {
      await driver.switchTo().window(h);
      if ((await driver.getCurrentUrl()).startsWith('moz-extension://')) return true;
    }
    return false;
  });

  await step('login form shows', async () => {
    await waitFor(until.elementIsVisible($('#login')));
  });

  const access = await inExt('return browser.permissions.contains({ origins: browser.runtime.getManifest().host_permissions });');
  if (!access) {
    await step('without host access the popup asks for it', async () => {
      await waitFor(until.elementIsVisible($('#access')));
      await shot('1-no-access');
      if (LIVE) {
        console.log('Firefox is open: click "Дозволити доступ" and allow it, then sign in.');
        await waitFor(async () => !(await $('#access').isDisplayed()), 10 * 60_000);
      } else {
        // Stand-in for the user accepting Firefox's permission prompt.
        const r = await chromeCtx(`const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
          const p = WebExtensionPolicy.getByID(a[0]);
          await ExtensionPermissions.add(a[0], { permissions: [], origins: p.extension.manifest.host_permissions }, p.extension);
          return true;`, GECKO_ID);
        assert.equal(r, true);
        await reload();
        await waitFor(async () => !(await $('#access').isDisplayed()));
      }
    });
  } else results.push('• host access already granted at install');

  if (LIVE) {
    console.log('Sign in on the Anita page (up to 10 min)…');
    await waitFor(async () => (await $$('.item')).length > 0, 10 * 60_000, 'no sign-in');
    await step('live sync', async () => {
      const st = await inExt(`const s = await browser.storage.local.get(['lastSync','items','snapshots']);
        return { ok: s.lastSync?.ok, error: s.lastSync?.error || null, items: (s.items||[]).length,
          unread: (s.items||[]).filter(i=>!i.read).length,
          snap: Object.values(s.snapshots||{}).map(x=>({from:x.from,to:x.to,hw:Object.keys(x.homeworks).length,marks:Object.keys(x.marks).length})) };`);
      console.log(JSON.stringify({ ...st, badge: await badge() }, null, 2));
      assert.ok(st.ok, st.error);
      await shot('live');
    });
  } else {
    await setLessons();

    await step('wrong password shows an error', async () => {
      await $('#username').sendKeys(TEST_LOGIN.username);
      await $('#password').sendKeys('wrong');
      await $('#login-btn').click();
      await waitFor(async () => (await $('#login-error').getText()).includes('Невірний'));
    });

    await step('sign in and first sync', async () => {
      await $('#password').clear();
      await $('#password').sendKeys(TEST_LOGIN.password);
      await $('#login-btn').click();
      await waitFor(async () => (await $$('.item')).length >= 2);
      assert.equal(await badge(), String(await unreadCount()));
      assert.equal(await $('#password').getAttribute('value'), '');
      const auth = await inExt("return JSON.stringify((await browser.storage.local.get('auth')).auth);");
      assert.ok(!auth.includes(TEST_LOGIN.password), 'password not stored');
      await shot('2-first-sync');
    });

    await step('mark all read clears the badge', async () => {
      await $('#all-read').click();
      await waitFor(async () => (await unreadCount()) === 0);
      assert.equal(await badge(), '');
    });

    math.marks[0].point = '10';
    steam.homework = 'Завдання в зошиті';
    steam.homeworkUpdatedAt = new Date().toISOString();
    await setLessons();

    await step('refresh finds the changed mark and homework', async () => {
      await $('#refresh').click();
      await waitFor(async () => (await unreadCount()) === 2);
      // One script call: the popup re-renders on every storage change.
      const text = await driver.executeScript("return [...document.querySelectorAll('.item.unread')].map((e) => e.innerText).join(' | ');");
      assert.match(text, /Оцінку змінено/);
      assert.match(text, /Змінено д\.з\./);
      assert.equal(await badge(), '2');
      await shot('3-changes');
    });

    await step('read, then unread again', async () => {
      const id = await firstUnreadId();
      await jsClick(`.item[data-id="${id}"] .toggle`);
      await waitFor(async () => !(await isUnread(id)));
      await badgeIs('1');
      await jsClick(`.item[data-id="${id}"] .toggle`);
      await waitFor(async () => (await isUnread(id)));
      await badgeIs('2');
    });

    await step('checkbox survives reopening', async () => {
      const id = await firstUnreadId();
      await jsClick(`.item[data-id="${id}"] input[type=checkbox]`);
      await waitFor(async () => (await $('[data-count=selected]').getText()).includes('1'));
      await reload();
      await waitFor(async () => (await $$('.item')).length > 0);
      assert.ok(await driver.executeScript("return document.querySelector(`.item[data-id=\"${arguments[0]}\"] input`).checked;", id));
      await $('button[data-filter=selected]').click();
      assert.equal((await $$('.item')).length, 1);
      await shot('4-selected');
      await $('button[data-filter=all]').click();
    });

    await step('expired token is refreshed; sync alarm exists', async () => {
      assert.ok(await inExt("return !!(await browser.alarms.get('sync'));"), 'sync alarm');
      await inExt("const { auth } = await browser.storage.local.get('auth'); await browser.storage.local.set({ auth: { ...auth, expiresAt: 0 } }); return true;");
      const before = await tokenCalls();
      await $('#refresh').click();
      await waitFor(async () => (await $('#status').getText()).startsWith('Оновлено') && (await tokenCalls()) === before + 1);
    });

    await step('click on a mark opens its week in the diary, highlighted', async () => {
      const popup = await driver.getWindowHandle();
      await driver.executeScript("[...document.querySelectorAll('.item')].find((e) => e.dataset.kind.startsWith('mark') && e.textContent.includes('Математика')).querySelector('.body').click();");
      await waitFor(async () => {
        for (const h of await driver.getAllWindowHandles()) {
          await driver.switchTo().window(h);
          if ((await driver.getCurrentUrl()).includes('/diary')) return true;
        }
        return false;
      }, 10000, 'diary tab');
      await waitFor(async () => (await $$('[data-anita-highlight]')).length > 0, 15000, 'highlight');
      const start = iso(day(-7)).split('-').reverse().slice(0, 2).join('.');
      assert.ok((await $('nit-week-range .date').getText()).startsWith(start), 'the week of the mark');
      assert.match(await $('[data-anita-highlight]').getText(), /1-й урок[\s\S]*Математика/);
      await driver.switchTo().window(popup);
    });

    await step('logout', async () => {
      await $('#logout').click();
      await waitFor(until.elementIsVisible($('#login')));
    });
  }
} catch (e) {
  try {
    await shot('fail');
    console.log('state at failure:', JSON.stringify(await inExt("const s = await browser.storage.local.get(['lastSync', '__mockLog']); return { lastSync: s.lastSync, log: (s.__mockLog || []).slice(-6) };")));
  } catch (d) { console.log('diagnostics failed:', d.message); }
  throw e;
} finally {
  console.log(results.join('\n'));
  await driver.quit();
  if (!LIVE) await diaryServer.close();
  rmSync(ext, { recursive: true, force: true });
  rmSync(xpi, { force: true });
}
