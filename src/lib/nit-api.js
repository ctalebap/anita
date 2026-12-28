// NIT API calls. `fetchImpl` is injectable for tests.

export const API = 'https://api.nit.school/api/v1';
export const TOKEN_URL = 'https://is.nit.school/connect/token';
export const CLIENT_ID = 'nit';
export const APP_URL = 'https://app.nit.school';

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

/** Decode a JWT payload without verifying it (we only read sub/exp). */
export function jwtPayload(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(
      atob(part).split('').map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''),
    );
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function headers(token, child) {
  const h = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'X-NIT-CLIENT': 'web',
    'X-NIT-LOCALE': 'uk',
  };
  if (child) {
    h['X-NIT-REQUESTED-USER-ID'] = child.id;
    h['X-NIT-REQUESTED-SCHOOL-ID'] = String(child.schoolId);
    h.Alias = 'user-diary';
  }
  return h;
}

async function getJson(fetchImpl, url, token, child) {
  const r = await fetchImpl(url, { headers: headers(token, child) });
  if (r.status === 401) throw new AuthError('Сесія NIT закінчилася');
  // No URL in the message: it is shown in the popup and holds the user's id.
  if (!r.ok) throw new Error(`НІТ тимчасово не відповідає (${r.status}). Anita спробує ще раз`);
  const j = await r.json().catch(() => null);
  // Anything but a list must not pass for an empty diary: every mark would look removed.
  if (!Array.isArray(j?.data)) throw new Error('НІТ надіслав незрозумілу відповідь. Anita спробує ще раз');
  return j;
}

/** Children of the signed-in parent, with the school where each one is a student. */
export async function fetchChildren(fetchImpl, token) {
  const sub = jwtPayload(token)?.sub;
  if (!sub) throw new AuthError('Не вдалося прочитати токен NIT');
  const j = await getJson(fetchImpl, `${API}/users/${encodeURIComponent(sub)}/relations/1`, token);
  const out = [];
  for (const u of j.data) {
    const school = (u.subjects || []).find((s) => s.isStudent) || (u.subjects || [])[0];
    if (!school) continue;
    out.push({
      id: u.id,
      name: u.firstName || u.fullName || u.id,
      fullName: u.fullName || '',
      schoolId: school.schoolId,
      className: school.class?.name || '',
    });
  }
  return out;
}

/** Monday of the week containing `date` (local time). */
export function mondayOf(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dow = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - dow);
  return d;
}

export function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

export function localIso(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Diary for the week that starts on `monday`. The web app passes Date.toDateString(). */
export async function fetchWeek(fetchImpl, token, child, monday) {
  const url = `${API}/dashboard/diary?date=${encodeURIComponent(monday.toDateString())}`;
  return getJson(fetchImpl, url, token, child);
}

export const SCOPE = 'openid profile permission other_info identity.api nit.api router.api offline_access chat.api school.api olympiad.api';
export const REVOKE_URL = 'https://is.nit.school/connect/revocation';

async function tokenRequest(fetchImpl, params, failMessage) {
  const body = new URLSearchParams({ client_id: CLIENT_ID, scope: SCOPE, ...params });
  const r = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  if (!r.ok) {
    let detail = '';
    try { detail = (await r.json()).error_description || ''; } catch { /* not json */ }
    if (r.status === 400 || r.status === 401) {
      // The usual "couple is invalid" only repeats our message in English.
      throw new AuthError(detail && !/invalid/i.test(detail) ? `${failMessage} (${detail})` : failMessage);
    }
    throw new Error(`NIT недоступний (${r.status})`);
  }
  const j = await r.json();
  return {
    accessToken: j.access_token,
    refreshToken: j.refresh_token || params.refresh_token || null,
    expiresAt: Date.now() + (j.expires_in || 900) * 1000,
  };
}

/**
 * Sign in the way app.nit.school does (password grant). This gives the extension its
 * own session, separate from the browser tab's, so neither one spends the other's
 * refresh token. The password is sent to is.nit.school only and is not stored.
 */
export function loginWithPassword(fetchImpl, username, password) {
  return tokenRequest(fetchImpl, { grant_type: 'password', username, password }, 'Невірний логін або пароль');
}

/** NIT rotates refresh tokens: the old one stops working, so always keep the new one. */
export function refreshTokens(fetchImpl, refreshToken) {
  return tokenRequest(fetchImpl, { grant_type: 'refresh_token', refresh_token: refreshToken }, 'Сесія Anita в NIT закінчилася');
}

export async function revokeToken(fetchImpl, token, hint = 'refresh_token') {
  if (!token) return;
  await fetchImpl(REVOKE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, token, token_type_hint: hint }),
  }).catch(() => {});
}
