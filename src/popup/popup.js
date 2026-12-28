import { webLink } from '../lib/links.js';

const api = globalThis.browser ?? globalThis.chrome;

const $ = (id) => document.getElementById(id);
const WD = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const WD_LONG = ['неділю', 'понеділок', 'вівторок', 'середу', 'четвер', 'пʼятницю', 'суботу'];

// Firefox does not grant host permissions at install the way Chrome does: they have to be
// requested from a click. permissions.request() resolves at once if already granted.
const ORIGINS = { origins: api.runtime.getManifest().host_permissions || [] };
const requestAccess = () => api.permissions.request(ORIGINS).catch(() => false);
let hasAccess = true;

let state = { items: [], selected: {}, children: [], lastSync: null, auth: null };
let filter = 'all';
let showLogin = false;
let syncing = false;

const send = (msg) => api.runtime.sendMessage(msg);
const selKey = (it) => `${it.childId}|${it.targetKey}`;

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && k !== 'list') n[k] = v;
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c);
  return n;
}

const pad = (n) => String(n).padStart(2, '0');
const dm = (d) => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
function lessonDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

function dayHeader(t) {
  const d = new Date(t);
  const diff = Math.round((startOfDay(Date.now()) - startOfDay(t)) / 86400000);
  if (diff === 0) return `Сьогодні, ${dm(d)}`;
  if (diff === 1) return `Вчора, ${dm(d)}`;
  return `${WD[d.getDay()]}, ${dm(d)}`;
}

function ago(t) {
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return 'щойно';
  if (min < 60) return `${min} хв тому`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} год тому`;
  return `${dm(new Date(t))} ${hm(new Date(t))}`;
}

function markTone(label) {
  const n = Number(label);
  if (!Number.isFinite(n) || label === '') return 'n';
  if (n >= 10) return 'g';
  if (n >= 7) return 'a';
  return 'r';
}

function markBadge(v) {
  const label = v?.label || '—';
  return el('div', { class: `badge ${markTone(v?.label)}` }, label,
    v?.journalDayColumnName ? el('small', {}, v.journalDayColumnName.toLowerCase()) : null);
}

function links(urls) {
  const good = (urls || []).map((u) => ({ name: u.name, url: webLink(u.url) })).filter((u) => u.url);
  if (!good.length) return null;
  return el('div', { class: 'meta' }, ...good.flatMap((u, i) => [
    i ? ' · ' : '', el('a', { href: u.url, target: '_blank', rel: 'noopener' }, u.name || 'посилання'),
  ]));
}

function describe(it) {
  const ld = lessonDay(it.lessonDate);
  const lessonRef = `${WD[ld.getDay()].toLowerCase()} ${dm(ld)}`;
  const at = hm(new Date(it.eventAt));
  switch (it.kind) {
    case 'hw-added':
      return { badge: el('div', { class: 'badge n', title: 'Домашнє завдання' }, '✎'),
        text: el('div', { class: 'text' }, it.after.text), extra: links(it.after.urls),
        meta: `Нове д.з. на ${lessonRef} · ${at}` };
    case 'hw-changed':
      return { badge: el('div', { class: 'badge n', title: 'Домашнє завдання' }, '✎'),
        text: el('div', { class: 'text' }, el('del', {}, it.before.text), ' ', it.after.text),
        extra: links(it.after.urls), meta: `Змінено д.з. на ${lessonRef} · ${at}` };
    case 'hw-removed':
      return { badge: el('div', { class: 'badge n', title: 'Домашнє завдання' }, '✎'),
        text: el('div', { class: 'text' }, el('del', {}, it.before.text)),
        meta: `Д.з. на ${lessonRef} прибрано` };
    case 'mark-added':
      return { badge: markBadge(it.after),
        text: it.after.notes ? el('div', { class: 'text' }, it.after.notes) : null,
        meta: `Нова оцінка · урок ${lessonRef}` };
    case 'mark-changed': {
      const b = it.before; const a = it.after;
      const parts = [];
      if (b.label !== a.label) parts.push(el('span', {}, el('del', {}, b.label || '—'), ` → ${a.label || '—'}`));
      if ((b.notes || '') !== (a.notes || '')) parts.push(el('span', {}, b.notes ? el('del', {}, b.notes) : null, ' ', a.notes || ''));
      if ((b.journalDayColumnName || '') !== (a.journalDayColumnName || '')) parts.push(el('span', {}, `колонка: ${a.journalDayColumnName || '—'}`));
      return { badge: markBadge(a), text: el('div', { class: 'text' }, ...parts.flatMap((p, i) => [i ? ' · ' : '', p])),
        meta: `Оцінку змінено · урок ${lessonRef}` };
    }
    case 'mark-removed':
      return { badge: markBadge({ ...it.before, label: it.before.label }),
        text: el('div', { class: 'text' }, el('del', {}, `оцінка ${it.before.label || ''}`)),
        meta: `Оцінку видалено · урок ${lessonRef}` };
    default:
      return { badge: el('div', { class: 'badge n' }, '?'), text: null, meta: it.kind };
  }
}

function visibleItems() {
  let items = state.items.slice().sort((a, b) => b.eventAt - a.eventAt);
  if (filter === 'unread') items = items.filter((i) => !i.read);
  if (filter === 'mark') items = items.filter((i) => i.kind.startsWith('mark'));
  if (filter === 'hw') items = items.filter((i) => i.kind.startsWith('hw'));
  if (filter === 'selected') {
    const seen = new Set();
    items = items.filter((i) => {
      const k = selKey(i);
      if (!state.selected[k] || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  return items;
}

function renderItem(it, multiChild) {
  const d = describe(it);
  const key = selKey(it);
  const toggleRead = () => {
    it.read = !it.read; // show it at once; storage follows
    send({ type: 'set-read', ids: [it.id], read: it.read });
    render();
  };
  return el('div', { class: `item${it.read ? '' : ' unread'}`, 'data-id': it.id, 'data-kind': it.kind },
    el('span', { class: 'dot' }),
    el('input', { type: 'checkbox', checked: !!state.selected[key], title: 'Вибрати',
      'aria-label': `Вибрати: ${it.subject}`,
      onchange: (e) => send({ type: 'set-selected', keys: [key], selected: e.target.checked }) }),
    d.badge,
    el('div', { class: 'body', title: 'Відкрити цей день у щоденнику', onclick: (e) => {
      if (e.target.closest('a')) return;
      if (!it.read) toggleRead();
      send({ type: 'open-day', childId: it.childId, date: it.lessonDate, lessonNumber: it.lessonNumber, subject: it.subject });
    } },
      // A real button, so the day can be opened from the keyboard; the click bubbles to .body.
      el('button', { class: 'subj', type: 'button' }, it.subject, multiChild ? el('span', { class: 'child' }, ` · ${it.childName}`) : null),
      d.text, d.extra, el('div', { class: 'meta' }, d.meta)),
    el('button', { class: 'toggle', title: it.read ? 'Позначити непрочитаним' : 'Позначити прочитаним',
      'aria-label': it.read ? 'Позначити непрочитаним' : 'Позначити прочитаним', onclick: toggleRead },
    it.read ? '↺' : '✓'));
}

function render() {
  const unread = state.items.filter((i) => !i.read).length;
  const selCount = Object.keys(state.selected).length;
  document.querySelector('[data-count=unread]').textContent = unread ? `· ${unread}` : '';
  document.querySelector('[data-count=selected]').textContent = selCount ? `· ${selCount}` : '';
  for (const b of document.querySelectorAll('#filters button')) {
    b.classList.toggle('on', b.dataset.filter === filter);
    b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
  }
  $('clear-selection').hidden = !selCount;
  $('all-read').hidden = !unread;

  const ls = state.lastSync;
  const status = $('status');
  const waiting = !!ls?.waiting;
  status.classList.toggle('err', !!(ls && !ls.ok && !waiting));
  status.textContent = syncing ? 'Оновлюю…'
    : !ls ? 'Ще не оновлювалось'
      : waiting ? (ls.ok ? `Оновлено ${ago(ls.at)} · чекає на вкладку NIT` : 'Чекає на вкладку NIT')
        : ls.ok ? `Оновлено ${ago(ls.at)}` : 'Помилка оновлення';
  status.title = ls && !ls.ok && !waiting ? ls.error : '';
  $('refresh').classList.toggle('spin', syncing);

  $('access').hidden = hasAccess;
  const siteMode = !state.auth && state.siteAccess;
  const needLogin = showLogin || (!state.auth && !siteMode) || !!(ls && !ls.ok && ls.auth);
  $('login').hidden = !needLogin;
  $('site-mode').hidden = !siteMode || needLogin;
  $('logout').hidden = !state.auth;
  $('refresh').hidden = !state.auth && !siteMode;
  if (needLogin && state.auth && !$('username').value) $('username').value = state.login || '';
  const notice = $('notice');
  if (ls && !ls.ok && !waiting) {
    notice.hidden = false;
    notice.textContent = ls.error;
  } else notice.hidden = true;
  if (needLogin && !state.items.length) {
    $('feed').replaceChildren();
    $('filters').hidden = true;
    return;
  }
  $('filters').hidden = false;

  const child = state.children[0];
  if (child) $('open-diary').href = `https://app.nit.school/children/${child.id}/school/${child.schoolId}/diary`;

  const feed = $('feed');
  // Rebuilding the list would drop keyboard focus: remember which control had it.
  const focused = feed.contains(document.activeElement) ? document.activeElement : null;
  const focusId = focused?.closest('.item')?.dataset.id;
  const focusSel = focused?.matches('.toggle, .subj') ? `.${focused.className}` : 'input';
  feed.replaceChildren();
  const items = visibleItems();
  if (!items.length) {
    const msg = { all: 'Змін поки немає. Нові оцінки й домашні зʼявляться тут.', unread: 'Усе прочитано.',
      mark: 'Нових оцінок немає.', hw: 'Змін у домашніх немає.', selected: 'Нічого не вибрано. Ставте галочки біля записів.' }[filter];
    feed.append(el('div', { class: 'empty' }, msg));
    return;
  }
  const multiChild = state.children.length > 1;
  let lastDay = null;
  for (const it of items) {
    const day = startOfDay(it.eventAt);
    if (day !== lastDay) { feed.append(el('div', { class: 'day' }, dayHeader(it.eventAt))); lastDay = day; }
    feed.append(renderItem(it, multiChild));
  }
  if (focusId) [...feed.children].find((n) => n.dataset.id === focusId)?.querySelector(focusSel)?.focus({ preventScroll: true });
}

async function load() {
  hasAccess = await api.permissions.contains(ORIGINS).catch(() => true);
  const st = await api.storage.local.get(['items', 'selected', 'children', 'lastSync', 'auth', 'siteAccess', 'settings']);
  state = { items: st.items || [], selected: st.selected || {}, children: st.children || [], lastSync: st.lastSync || null,
    auth: st.auth ? true : null, login: st.auth?.login || '', siteAccess: !!st.siteAccess, settings: st.settings || {} };
  if (state.auth) showLogin = false;
  render();
}

async function refresh() {
  if (syncing) return;
  if (!hasAccess) return;
  syncing = true; render();
  try { await send({ type: 'sync-now' }); } finally { syncing = false; await load(); }
}

$('filters').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-filter]');
  if (!b) return;
  filter = b.dataset.filter; render();
});
$('refresh').addEventListener('click', refresh);
$('grant').addEventListener('click', async () => {
  if (await requestAccess()) { await load(); refresh(); }
});
$('logout').addEventListener('click', () => send({ type: 'logout' }));
$('show-login').addEventListener('click', () => { showLogin = true; render(); $('username').focus(); });
$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  // Ask first, while this is still the user's click.
  const access = requestAccess();
  const username = $('username').value.trim();
  const password = $('password').value;
  const err = $('login-error');
  if (!username || !password) { err.textContent = 'Введіть логін і пароль'; return; }
  err.textContent = '';
  if (!(await access)) { err.textContent = 'Без доступу до сайтів NIT Anita не працює. Дозвольте його й спробуйте ще раз.'; return; }
  hasAccess = true;
  $('login-btn').disabled = true;
  $('login-btn').textContent = 'Входжу…';
  syncing = true; render();
  try {
    const res = await send({ type: 'login', username, password });
    if (!res?.ok) err.textContent = res?.error || 'Не вдалося увійти';
    else $('password').value = '';
  } finally {
    $('login-btn').disabled = false;
    $('login-btn').textContent = 'Увійти';
    syncing = false;
    await load();
  }
});
for (const id of ['username', 'password']) $(id).addEventListener('input', () => { $('login-error').textContent = ''; });
function toggleSettings(open = $('settings').hidden) {
  $('settings').hidden = !open;
  $('settings-btn').setAttribute('aria-expanded', String(open));
  askClear(false);
  if (open) {
    toggleAbout(false);
    $('weeks-back').value = state.settings.weeksBack ?? 3;
    $('weeks-ahead').value = state.settings.weeksAhead ?? 1;
    $('weeks-back').focus();
  }
}
function toggleAbout(open = $('about').hidden) {
  $('about').hidden = !open;
  $('about-btn').setAttribute('aria-expanded', String(open));
  if (open) toggleSettings(false);
}
const manifest = api.runtime.getManifest();
$('version').textContent = manifest.version;
for (const a of document.querySelectorAll('[data-site]')) a.href = manifest.homepage_url + a.dataset.site;
$('about-btn').addEventListener('click', () => toggleAbout());
$('about-close').addEventListener('click', () => { toggleAbout(false); $('about-btn').focus(); });

// Deleting takes two clicks: the first one turns the button into the question.
function askClear(sure) {
  $('clear-data').classList.toggle('sure', sure);
  $('clear-data').textContent = sure ? 'Точно видалити? Це не можна скасувати' : 'Видалити всі дані Anita';
}
$('clear-data').addEventListener('click', async () => {
  if (!$('clear-data').classList.contains('sure')) { askClear(true); return; }
  await send({ type: 'clear-data' });
  toggleSettings(false);
  showLogin = false;
  $('username').value = '';
  await load();
});
$('settings-btn').addEventListener('click', () => toggleSettings());
$('settings-cancel').addEventListener('click', () => toggleSettings(false));
$('settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const settings = { weeksBack: Number($('weeks-back').value), weeksAhead: Number($('weeks-ahead').value) };
  toggleSettings(false);
  syncing = true; render();
  try { await send({ type: 'set-settings', settings }); } finally { syncing = false; await load(); }
});
$('all-read').addEventListener('click', () => send({ type: 'mark-all-read' }));
$('clear-selection').addEventListener('click', () => send({ type: 'clear-selection' }));
api.storage.onChanged.addListener((_c, area) => { if (area === 'local') load(); });

load().then(() => {
  const ls = state.lastSync;
  if ((state.auth || state.siteAccess) && (!ls || Date.now() - ls.at > 10 * 60_000)) refresh();
});
