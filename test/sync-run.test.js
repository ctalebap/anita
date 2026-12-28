// Whole sync runs against the NIT mock: answers that must not turn into fake news or
// leave one family's data with another.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockCore, oidAt, CHILD } from '../e2e/mock-nit.js';
import { buildSnapshot } from '../src/lib/diff.js';
import { syncOnce } from '../src/lib/sync.js';
import { localIso, mondayOf } from '../src/lib/nit-api.js';
import { webLink } from '../src/lib/links.js';

const token = (sub) => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.x`;
const PARENT_TOKEN = token('000000000000000000000a01');

function setup() {
  const data = { auth: { accessToken: PARENT_TOKEN, expiresAt: Date.now() + 900_000 } };
  const store = {
    get: async (keys) => structuredClone(Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]]))),
    set: async (o) => { Object.assign(data, structuredClone(o)); },
  };
  const core = mockCore();
  core.lessons.push({ date: localIso(mondayOf(new Date())), number: 1, subject: 'Математика',
    marks: [{ id: oidAt(new Date(Date.now() - 3600_000), 1), point: '8' }] });
  const env = { data, store, answer: null };
  env.sync = (extra) => syncOnce({ store, ...extra, fetchImpl: async (url, o = {}) => {
    const u = new URL(url);
    const r = env.answer?.(u.pathname) || core.handle(o.method || 'GET', u.pathname, u.search, o.headers, '');
    return new Response(JSON.stringify(r.json), { status: r.status });
  } });
  return env;
}
const relations = (data) => (p) => (p.includes('/relations/') ? { status: 200, json: { data } } : null);

test('an answer without a list is an error, not a wave of removed marks', async () => {
  const env = setup();
  await env.sync();
  const before = structuredClone(env.data);
  env.answer = (p) => (p.endsWith('/diary') ? { status: 200, json: { message: 'maintenance' } } : null);
  await assert.rejects(env.sync(), /незрозумілу/);
  assert.deepEqual(env.data, before);
});

test('server errors do not show the user id', async () => {
  const env = setup();
  env.answer = () => ({ status: 500, json: {} });
  await assert.rejects(env.sync(), (e) => /500/.test(e.message) && !/users|a01/.test(e.message));
});

test('an account without children is an error and keeps the feed', async () => {
  const env = setup();
  await env.sync();
  env.answer = relations([]);
  await assert.rejects(env.sync(), /немає дітей/);
  assert.equal(env.data.items.length, 1);
});

test('another account: data of children it cannot see is dropped', async () => {
  const env = setup();
  await env.sync();
  env.data.selected = { [`${CHILD}|mark:1`]: true };
  env.data.auth.accessToken = token('another-parent');
  env.answer = (p) => relations([{ id: 'kid2', firstName: 'Б', subjects: [{ schoolId: 2, isStudent: true }] }])(p)
    || (p.endsWith('/diary') ? { status: 200, json: { data: [] } } : null);
  await env.sync();
  assert.deepEqual(env.data.items, []);
  assert.deepEqual(env.data.selected, {});
  assert.deepEqual(Object.keys(env.data.snapshots), ['kid2']);
});

test('another parent of the same child keeps the feed', async () => {
  const env = setup();
  await env.sync();
  env.data.auth.accessToken = token('another-parent');
  env.answer = relations([{ id: CHILD, firstName: 'Дитина', subjects: [{ schoolId: 1, isStudent: true }] }]);
  await env.sync();
  assert.equal(env.data.items.length, 1);
});

test('reading an item while a sync is loading is not lost', async () => {
  const env = setup();
  await env.sync();
  await env.sync({ lock: async (fn) => { env.data.items[0].read = true; return fn(); } });
  assert.equal(env.data.items[0].read, true);
});

test('a mark belongs to the day it is shown under, also in items saved earlier', async () => {
  const env = setup();
  const monday = localIso(mondayOf(new Date()));
  await env.sync();
  env.data.items[0].lessonDate = '2000-01-01'; // as an older version might have stored it
  await env.sync();
  assert.equal(env.data.items[0].lessonDate, monday);
  const snap = buildSnapshot([{ data: [{ date: '2026-12-14T00:00:00Z',
    subjects: [{ number: 1, subject: 'M', marks: [{ id: 'm', point: '8', day: '2026-12-13T22:00:00Z' }] }] }] }]);
  assert.equal(snap.marks.m.lessonDate, '2026-12-14');
});

test('webLink lets only web addresses through', () => {
  assert.equal(webLink('https://a.ua/x'), 'https://a.ua/x');
  assert.equal(webLink('www.a.ua/x'), 'https://www.a.ua/x');
  for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'file:///c:/x', '', null]) assert.equal(webLink(bad), null);
});
