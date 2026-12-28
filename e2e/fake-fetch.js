// Test-only: copied into the Firefox test build and installed as the background's fetch.
// Serves NIT requests from mockCore() without any network. Diary data and token state
// live in storage (keys starting with "__mock"), so the test can change them and they
// survive Firefox suspending the background page.
import { mockCore } from './mock-nit.js';

const api = globalThis.browser ?? globalThis.chrome;

export async function fakeFetch(input, opts = {}) {
  const core = mockCore();
  const st = await api.storage.local.get(['__mockLessons', '__mockRefresh', '__mockLog']);
  core.lessons.push(...(st.__mockLessons || []));
  core.validRefresh = new Set(st.__mockRefresh?.valid || []);
  core.refreshSeq = st.__mockRefresh?.seq || 0;
  const u = new URL(String(input));
  const r = core.handle(opts.method || 'GET', u.pathname, u.search, opts.headers || {}, opts.body ? String(opts.body) : '');
  await api.storage.local.set({
    __mockRefresh: { valid: [...core.validRefresh], seq: core.refreshSeq },
    __mockLog: [...(st.__mockLog || []), ...core.log].slice(-200),
  });
  return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'Content-Type': 'application/json' } });
}

globalThis.fetch = fakeFetch;
