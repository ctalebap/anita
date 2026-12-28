// One sync run: tokens → children → weeks → snapshot diff → feed items.
// Storage and fetch are passed in, so tests can run it with fakes.

import { buildSnapshot, diffSnapshots, initialEvents, mergeSnapshots, applyEvents, fixLessonDays } from './diff.js';
import {
  AuthError, fetchChildren, fetchWeek, refreshTokens, loginWithPassword, mondayOf, addDays, localIso, jwtPayload,
} from './nit-api.js';

export const WEEKS_BACK = 3;
export const WEEKS_AHEAD = 1;
export const LIMITS = { weeksBack: [1, 12], weeksAhead: [0, 4] };
const KEEP_DAYS = 60;
const MAX_ITEMS = 500;

/**
 * Not an error the user must act on: there is no own session, and the access token
 * borrowed from an app.nit.school tab has expired. The next visit to the site fixes it.
 */
export class SiteWaitError extends Error {
  constructor(message = 'Відкрийте app.nit.school, щоб оновити') {
    super(message);
    this.name = 'SiteWaitError';
  }
}

/**
 * Valid access token. Own session first (refreshed when about to expire); without one,
 * the short-lived token borrowed from an open app.nit.school tab.
 */
export async function getAccessToken(store, fetchImpl, now = Date.now()) {
  const { auth, siteAccess } = await store.get(['auth', 'siteAccess']);
  if (auth?.accessToken) {
    if (auth.expiresAt && auth.expiresAt - 60_000 > now) return auth.accessToken;
    if (!auth.refreshToken) throw new AuthError('Сесія закінчилася. Увійдіть знову');
    const fresh = await refreshTokens(fetchImpl, auth.refreshToken);
    await store.set({ auth: { ...auth, ...fresh } });
    return fresh.accessToken;
  }
  if (siteAccess?.accessToken && siteAccess.expiresAt - 60_000 > now) return siteAccess.accessToken;
  if (siteAccess) throw new SiteWaitError();
  throw new AuthError('Увійдіть у NIT в Anita');
}

/**
 * Access token reported by the content script on app.nit.school. Only the access token
 * is taken, never the site's refresh token: NIT rotates refresh tokens, so using it
 * would log the site out. Returns true when the token is new.
 */
export async function acceptSiteAccess(store, { accessToken, expiresAt } = {}, now = Date.now()) {
  const p = accessToken && jwtPayload(accessToken);
  if (!p?.sub) return false;
  const exp = p.exp ? p.exp * 1000 : Number(expiresAt) || 0;
  if (exp <= now) return false;
  const { siteAccess } = await store.get('siteAccess');
  if (siteAccess?.accessToken === accessToken) return false;
  await store.set({ siteAccess: { accessToken, expiresAt: exp, sub: p.sub, seenAt: now } });
  return true;
}

/** Sign in with a password and keep only the tokens. */
export async function login(store, fetchImpl, username, password) {
  const tokens = await loginWithPassword(fetchImpl, username, password);
  const user = jwtPayload(tokens.accessToken)?.sub || null;
  await store.set({ auth: { ...tokens, user, login: username } });
  return tokens;
}

/** Settings from storage, with defaults and limits applied. */
export function normalizeSettings(s = {}) {
  const clamp = (v, [lo, hi], def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, n)) : def;
  };
  return {
    weeksBack: clamp(s.weeksBack, LIMITS.weeksBack, WEEKS_BACK),
    weeksAhead: clamp(s.weeksAhead, LIMITS.weeksAhead, WEEKS_AHEAD),
  };
}

export function weekStarts(now = new Date(), { weeksBack = WEEKS_BACK, weeksAhead = WEEKS_AHEAD } = {}) {
  const m = mondayOf(now);
  const out = [];
  for (let i = -weeksBack; i <= weeksAhead; i++) out.push(addDays(m, i * 7));
  return out;
}

/**
 * Fetch, compare, store. Returns {added, items}.
 * store: {get(keys) → obj, set(obj)} (chrome.storage.local compatible).
 * lock: runs the final read-compare-write alone, so that feed changes made while the
 * weeks were loading (mark as read, select) are neither delayed nor lost.
 */
export async function syncOnce({ store, fetchImpl, now = Date.now(), lock = (fn) => fn() }) {
  let token = await getAccessToken(store, fetchImpl, now);
  const call = async (fn) => {
    try {
      return await fn(token);
    } catch (e) {
      if (!(e instanceof AuthError)) throw e;
      // The token may have been revoked early: refresh once and retry.
      const { auth, siteAccess } = await store.get(['auth', 'siteAccess']);
      if (!auth && siteAccess) {
        await store.set({ siteAccess: { ...siteAccess, expiresAt: 0 } });
        throw new SiteWaitError();
      }
      if (!auth?.refreshToken) throw e;
      await store.set({ auth: { ...auth, expiresAt: 0 } });
      token = await getAccessToken(store, fetchImpl, now);
      return fn(token);
    }
  };

  const children = await call((t) => fetchChildren(fetchImpl, t));
  if (!children.length) throw new Error('У цьому акаунті НІТ немає дітей. Потрібен акаунт батьків');
  const owner = jwtPayload(token)?.sub || null;
  const settings = normalizeSettings((await store.get('settings')).settings);
  const starts = weekStarts(new Date(now), settings);
  const range = { from: localIso(starts[0]), to: localIso(addDays(starts[starts.length - 1], 6)) };
  const keepDays = Math.max(KEEP_DAYS, settings.weeksBack * 7 + 7);
  const keepFrom = localIso(new Date(now - keepDays * 86400_000));
  const fetched = [];
  for (const child of children) {
    const weeks = [];
    for (const monday of starts) weeks.push(await call((t) => fetchWeek(fetchImpl, t, child, monday)));
    fetched.push([child, buildSnapshot(weeks, range)]);
  }
  return lock(() => commit({ store, children, fetched, owner, keepFrom, now }));
}

async function commit({ store, children, fetched, owner, keepFrom, now }) {
  let st = await store.get(['snapshots', 'items', 'selected', 'owner', 'auth']);
  if (st.owner && owner && st.owner !== owner) st = { ...st, ...onlyChildren(st, children) };
  const snapshots = st.snapshots || {};
  let items = st.items || [];
  let added = 0;
  for (const [child, next] of fetched) {
    const prev = snapshots[child.id];
    const events = prev ? diffSnapshots(prev, next, now) : initialEvents(next, now);
    const before = items.length;
    items = fixLessonDays(items, child.id, next);
    items = applyEvents(items, events, { childId: child.id, childName: child.name, now });
    added += Math.max(0, items.length - before);
    snapshots[child.id] = mergeSnapshots(prev, next, keepFrom, now);
  }

  items = trimItems(items);
  await store.set({ snapshots, items, selected: st.selected || {}, children, owner,
    lastSync: { at: now, ok: true, mode: st.auth ? 'own' : 'site' } });
  return { added, items, children };
}

/**
 * Another NIT account is in use now: drop the data of children it has no access to.
 * Children both accounts share (two parents, one computer) keep their feed.
 */
function onlyChildren({ snapshots = {}, items = [], selected = {} }, children) {
  const ids = new Set(children.map((c) => c.id));
  const pick = (obj, idOf) => Object.fromEntries(Object.entries(obj).filter(([k]) => ids.has(idOf(k))));
  return {
    snapshots: pick(snapshots, (k) => k),
    items: items.filter((it) => ids.has(it.childId)),
    selected: pick(selected, (k) => k.split('|')[0]),
  };
}

/** Keep the feed bounded: unread items stay, the oldest read ones go first. */
export function trimItems(items) {
  if (items.length <= MAX_ITEMS) return items;
  const sorted = items.slice().sort((a, b) => (a.read - b.read) || (b.detectedAt - a.detectedAt));
  const keep = new Set(sorted.slice(0, MAX_ITEMS));
  return items.filter((it) => keep.has(it));
}
