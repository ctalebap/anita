// Background: periodic sync, feed state changes, toolbar badge.
// Two queues. `serial`: writes to `items` / `selected`, so a sync and a click in the popup
// never overwrite each other. `session`: syncs, sign-in and sign-out, one at a time. A sync
// holds `serial` only for its final write, so clicks do not wait for the network.

import { syncOnce, login, acceptSiteAccess, SiteWaitError, normalizeSettings } from './lib/sync.js';
import { AuthError, revokeToken } from './lib/nit-api.js';

const api = globalThis.browser ?? globalThis.chrome;
const SYNC_MINUTES = 30;

const store = {
  get: (keys) => api.storage.local.get(keys),
  set: (obj) => api.storage.local.set(obj),
  remove: (keys) => api.storage.local.remove(keys),
};

// The session tokens live in storage.local, which content scripts can read by default.
// Ours does not need it. (Firefox may not have this method.)
api.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch?.(() => {});

function makeQueue() {
  let queue = Promise.resolve();
  return (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };
}
const serial = makeQueue();
const session = makeQueue();

/** fetch with a time limit (a hung request would block every later sync) and a readable error. */
async function request(url, opts) {
  try {
    return await fetch(url, { ...opts, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new Error('Немає звʼязку з НІТ. Anita спробує ще раз');
  }
}

async function updateBadge() {
  const { items = [], lastSync } = await store.get(['items', 'lastSync']);
  const unread = items.filter((i) => !i.read).length;
  if (lastSync && !lastSync.ok && lastSync.auth) {
    await api.action.setBadgeText({ text: '!' });
    await api.action.setBadgeBackgroundColor({ color: '#A32D2D' });
    await api.action.setTitle({ title: `Anita: ${lastSync.error}` });
    return;
  }
  await api.action.setBadgeText({ text: unread ? String(unread > 99 ? '99+' : unread) : '' });
  await api.action.setBadgeBackgroundColor({ color: '#185FA5' });
  await api.action.setTitle({ title: unread ? `Anita: непрочитаних ${unread}` : 'Anita' });
}

function sync(reason) {
  return session(async () => {
    try {
      const res = await syncOnce({ store, fetchImpl: request, lock: serial });
      return { ok: true, added: res.added };
    } catch (e) {
      const { lastSync } = await store.get('lastSync');
      if (e instanceof SiteWaitError) {
        // Waiting for the next visit to app.nit.school: keep the last result, no error badge.
        await store.set({ lastSync: { ...(lastSync || { at: Date.now(), ok: false }), waiting: true, checkedAt: Date.now() } });
        return { ok: false, waiting: true, error: e.message };
      }
      const auth = e instanceof AuthError;
      await store.set({ lastSync: { at: Date.now(), ok: false, auth, error: e.message, lastOkAt: lastSync?.ok ? lastSync.at : lastSync?.lastOkAt } });
      console.warn('anita sync failed', reason, e);
      return { ok: false, error: e.message, auth };
    } finally {
      await updateBadge();
    }
  });
}

function mutateItems(fn) {
  return serial(async () => {
    const st = await store.get(['items', 'selected']);
    const items = st.items || [];
    const selected = st.selected || {};
    fn(items, selected);
    await store.set({ items, selected });
    await updateBadge();
    return { ok: true };
  });
}

const SITE_SYNC_MINUTES = 10;
const JUMP_TTL_MS = 3 * 60_000;
const APP = 'https://app.nit.school';
const DIARY = (child) => `${APP}/children/${child.id}/school/${child.schoolId}/diary`;

/**
 * Show a lesson's day in the NIT diary: reuse an open app.nit.school tab when there is one.
 * A diary tab of the same child just scrolls; otherwise the tab loads the diary and the
 * content script picks the day up from `pendingJump` when it starts.
 */
async function openDay(msg) {
  const { children = [] } = await store.get('children');
  const child = children.find((c) => c.id === msg.childId) || children[0];
  const url = child ? DIARY(child) : `${APP}/children`;
  const jump = { type: 'jump', date: msg.date, lessonNumber: msg.lessonNumber, subject: msg.subject };
  const tabs = (await api.tabs.query({ url: `${APP}/*` }).catch(() => []))
    .filter((t) => t.url?.startsWith(`${APP}/`)); // never take over a tab of another site
  const tab = tabs.find((t) => t.url?.startsWith(url)) || tabs.find((t) => t.active) || tabs[0];
  if (tab?.url?.startsWith(url)) {
    const done = await api.tabs.sendMessage(tab.id, jump).catch(() => false);
    if (done) {
      await api.tabs.update(tab.id, { active: true });
      await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return { ok: true, reused: true };
    }
  }
  await store.set({ pendingJump: { ...jump, at: Date.now() } });
  if (tab) {
    await api.tabs.update(tab.id, { url, active: true });
    await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
  } else {
    await api.tabs.create({ url });
  }
  return { ok: true, reused: !!tab };
}

const handlers = {
  'open-day': (msg) => openDay(msg),
  async 'take-jump'() {
    const { pendingJump } = await store.get('pendingJump');
    if (!pendingJump) return null;
    await store.remove('pendingJump');
    return Date.now() - pendingJump.at < JUMP_TTL_MS ? pendingJump : null;
  },
  async 'site-access'(msg) {
    const fresh = await session(() => acceptSiteAccess(store, msg));
    const { auth, lastSync } = await store.get(['auth', 'lastSync']);
    if (fresh && !auth) {
      const stale = !lastSync || !lastSync.ok || lastSync.waiting || Date.now() - lastSync.at > SITE_SYNC_MINUTES * 60_000;
      if (stale) sync('site-access');
    }
    return { ok: true };
  },
  async login(msg) {
    try {
      await session(() => login(store, request, msg.username, msg.password));
    } catch (e) {
      return { ok: false, error: e.message };
    }
    return sync('login');
  },
  logout: () => session(async () => {
    const { auth } = await store.get('auth');
    await store.remove(['auth', 'lastSync']);
    await revokeToken(request, auth?.refreshToken);
    await updateBadge();
    return { ok: true };
  }),
  // Everything Anita keeps: marks, homework, tokens, settings.
  'clear-data': () => session(() => serial(async () => {
    const { auth } = await store.get('auth');
    await api.storage.local.clear();
    await updateBadge();
    await revokeToken(request, auth?.refreshToken);
    return { ok: true };
  })),
  'sync-now': () => sync('popup'),
  async 'set-settings'({ settings }) {
    const { settings: old } = await store.get('settings');
    const next = normalizeSettings({ ...old, ...settings });
    await store.set({ settings: next });
    return sync('settings').then(() => next);
  },
  'set-read': (msg) => mutateItems((items) => {
    const ids = new Set(msg.ids);
    for (const it of items) if (ids.has(it.id)) it.read = !!msg.read;
  }),
  'mark-all-read': () => mutateItems((items) => {
    for (const it of items) it.read = true;
  }),
  'set-selected': (msg) => mutateItems((_items, selected) => {
    for (const k of msg.keys) {
      if (msg.selected) selected[k] = true;
      else delete selected[k];
    }
  }),
  'clear-selection': () => mutateItems((_items, selected) => {
    for (const k of Object.keys(selected)) delete selected[k];
  }),
};

// The only messages the content script on app.nit.school may send; the rest is for the popup.
const FROM_SITE = new Set(['site-access', 'take-jump']);

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const h = Object.hasOwn(handlers, msg?.type) && handlers[msg.type];
  if (!h) return false;
  if (!FROM_SITE.has(msg.type) && !sender.url?.startsWith(api.runtime.getURL(''))) return false;
  Promise.resolve(h(msg)).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true;
});

api.alarms.onAlarm.addListener((a) => {
  if (a.name === 'sync') sync('alarm');
});

async function ensureAlarm() {
  const a = await api.alarms.get('sync');
  if (!a) api.alarms.create('sync', { periodInMinutes: SYNC_MINUTES, delayInMinutes: 1 });
}

api.runtime.onInstalled.addListener(() => { ensureAlarm(); updateBadge(); });
api.runtime.onStartup.addListener(() => { ensureAlarm(); sync('startup'); });
ensureAlarm();
