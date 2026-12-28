import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAccessToken, acceptSiteAccess, SiteWaitError } from '../src/lib/sync.js';
import { AuthError } from '../src/lib/nit-api.js';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b64u({ alg: 'none' })}.${b64u(payload)}.x`;

function memStore(init = {}) {
  const data = structuredClone(init);
  return {
    data,
    async get(keys) {
      const ks = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(ks.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
    },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
  };
}
const noFetch = () => { throw new Error('no network expected'); };

test('own session wins over the borrowed site token', async () => {
  const store = memStore({
    auth: { accessToken: 'own', refreshToken: 'r', expiresAt: NOW + 600_000 },
    siteAccess: { accessToken: 'site', expiresAt: NOW + 600_000 },
  });
  assert.equal(await getAccessToken(store, noFetch, NOW), 'own');
});

test('without own session the site token is used while valid', async () => {
  const store = memStore({ siteAccess: { accessToken: 'site', expiresAt: NOW + 600_000 } });
  assert.equal(await getAccessToken(store, noFetch, NOW), 'site');
});

test('expired site token: wait for the site, do not ask for a password', async () => {
  const store = memStore({ siteAccess: { accessToken: 'site', expiresAt: NOW + 30_000 } });
  await assert.rejects(getAccessToken(store, noFetch, NOW), SiteWaitError);
});

test('nothing at all: sign-in needed', async () => {
  await assert.rejects(getAccessToken(memStore(), noFetch, NOW), AuthError);
});

test('acceptSiteAccess takes a valid token once, rejects expired or broken ones', async () => {
  const store = memStore();
  const tok = jwt({ sub: 'u1', exp: Math.floor(NOW / 1000) + 900 });
  assert.equal(await acceptSiteAccess(store, { accessToken: tok }, NOW), true);
  assert.equal(store.data.siteAccess.sub, 'u1');
  assert.equal(store.data.siteAccess.expiresAt, (Math.floor(NOW / 1000) + 900) * 1000);
  assert.equal(await acceptSiteAccess(store, { accessToken: tok }, NOW), false, 'same token again');
  const expired = jwt({ sub: 'u1', exp: Math.floor(NOW / 1000) - 1 });
  assert.equal(await acceptSiteAccess(store, { accessToken: expired }, NOW), false);
  assert.equal(await acceptSiteAccess(store, { accessToken: 'garbage' }, NOW), false);
  assert.ok(!('refreshToken' in store.data.siteAccess), 'never keeps a refresh token');
});

test('settings: defaults, limits and the weeks they select', async () => {
  const { normalizeSettings, weekStarts } = await import('../src/lib/sync.js');
  assert.deepEqual(normalizeSettings(), { weeksBack: 3, weeksAhead: 1 });
  assert.deepEqual(normalizeSettings({ weeksBack: 40, weeksAhead: -2 }), { weeksBack: 12, weeksAhead: 0 });
  assert.deepEqual(normalizeSettings({ weeksBack: '6', weeksAhead: 'x' }), { weeksBack: 6, weeksAhead: 1 });
  const w = weekStarts(new Date(2026, 11, 16), { weeksBack: 6, weeksAhead: 2 });
  assert.equal(w.length, 9);
  assert.equal(w[0].toDateString(), new Date(2026, 10, 2).toDateString());
  assert.equal(w[8].toDateString(), new Date(2026, 11, 28).toDateString());
});
