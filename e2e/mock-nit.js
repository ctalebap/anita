// Stand-in for is.nit.school and api.nit.school, with editable diary data.
// `handle()` is plain JS with no Node APIs, so the same logic runs
//   - as an HTTP server (Chromium e2e), and
//   - inside a test copy of the extension as a fake fetch (Firefox e2e: Firefox will not
//     let an extension reach a server on this machine).

export const PARENT = '000000000000000000000a01';
export const CHILD = '000000000000000000000c01';
export const TEST_LOGIN = { username: 'parent@example.test', password: 'test-password-1' };

export function oidAt(date, n) {
  return Math.floor(date.getTime() / 1000).toString(16).padStart(8, '0') + String(n).padStart(16, '0');
}

/** Creates the mock state and its request handler. */
export function mockCore() {
  const b64u = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const jwt = (sub, ttl) => {
    const now = Math.floor(Date.now() / 1000);
    return `${b64u({ alg: 'none' })}.${b64u({ sub, iat: now, exp: now + ttl, client_id: 'nit' })}.x`;
  };
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const core = { log: [], lessons: [], validRefresh: new Set(), refreshSeq: 0 };

  // -> {status, json}
  core.handle = (method, path, query, headers, body) => {
    core.log.push(`${method} ${path}`);
    const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    if (path === '/connect/token') {
      const p = new URLSearchParams(body || '');
      if (p.get('grant_type') === 'password') {
        if (p.get('username') !== TEST_LOGIN.username || p.get('password') !== TEST_LOGIN.password) {
          return { status: 400, json: { error: 'invalid_grant', error_description: 'The username/password couple is invalid.' } };
        }
      } else if (p.get('grant_type') === 'refresh_token') {
        if (!core.validRefresh.has(p.get('refresh_token'))) return { status: 400, json: { error: 'invalid_grant' } };
        core.validRefresh.delete(p.get('refresh_token')); // rotation, like the real server
      } else return { status: 400, json: { error: 'unsupported_grant_type' } };
      const rt = `rt-${++core.refreshSeq}`;
      core.validRefresh.add(rt);
      return { status: 200, json: { access_token: jwt(PARENT, 900), refresh_token: rt, expires_in: 900, token_type: 'Bearer' } };
    }
    if (path === '/connect/revocation') return { status: 200, json: {} };
    if (!/^Bearer .+/.test(h.authorization || '')) return { status: 401, json: {} };
    if (path === `/api/v1/users/${PARENT}/relations/1`) {
      return { status: 200, json: { data: [{ id: CHILD, firstName: 'Дитина', fullName: 'Тест Дитина', subjects: [{ schoolId: 1, isStudent: true, class: { name: '1-Т' } }] }], total: 1 } };
    }
    if (path === '/api/v1/dashboard/diary') {
      if (h['x-nit-requested-user-id'] !== CHILD) return { status: 403, json: {} };
      const monday = new Date(new URLSearchParams(query).get('date'));
      const data = [];
      for (let i = 0; i < 6; i++) {
        const d = new Date(monday); d.setDate(d.getDate() + i);
        const day = iso(d);
        data.push({
          isDayOff: false, date: `${day}T00:00:00Z`, dayOfWeek: i + 1,
          subjects: core.lessons.filter((l) => l.date === day).map((l) => ({
            number: l.number, index: l.number, name: `${l.number}-й урок`, subject: l.subject,
            homework: l.homework || null, homeworkId: l.homeworkId || null, homeworkUpdatedAt: l.homeworkUpdatedAt || null,
            marks: (l.marks || []).map((m) => ({ absense: null, customMark: null, letterMark: null, leveledMark: null,
              notes: null, journalDayColumnName: null, day: `${day}T00:00:00Z`, ...m })),
            homeworkAttachments: [], urls: l.urls || [],
          })),
        });
      }
      return { status: 200, json: { data, total: data.length } };
    }
    return { status: 404, json: {} };
  };
  return core;
}

/** HTTP server around mockCore (Node only). */
export function createMock({ pageHtml } = {}) {
  const core = mockCore();
  let server;
  return {
    lessons: core.lessons, log: core.log,
    async listen() {
      const http = await import('node:http');
      server = http.createServer(async (req, res) => {
        let body = '';
        for await (const c of req) body += c;
        const url = new URL(req.url, 'http://x');
        // Like the real API, CORS is allowed for the NIT web app only: the extension
        // must rely on its host permissions, not on CORS headers.
        const cors = req.headers.origin === 'https://app.nit.school'
          ? { 'Access-Control-Allow-Origin': 'https://app.nit.school', 'Access-Control-Allow-Headers': '*' } : {};
        if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
        if (pageHtml && url.pathname.startsWith('/children')) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(pageHtml(url.pathname));
        }
        const r = core.handle(req.method, url.pathname, url.search, req.headers, body);
        res.writeHead(r.status, { 'Content-Type': 'application/json', ...cors });
        res.end(JSON.stringify(r.json));
      });
      return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
    },
    close: () => new Promise((r) => server.close(r)),
  };
}
