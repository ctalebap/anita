// Runs on app.nit.school.
// 1. No-password mode: hands the site's current access token (valid about 15 min) to Anita.
//    The refresh token is never read: NIT rotates it, and using it from the extension
//    would log this tab out.
// 2. "Open the day": the diary page has no URL for a given week, so Anita asks this script
//    to step the week arrows to the right week, scroll to the lesson and highlight it.

(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const send = (msg) => {
    try {
      return Promise.resolve(api.runtime.sendMessage(msg)).catch(() => null);
    } catch {
      return Promise.resolve(null); // Anita was updated or removed: this old copy can't reach it.
    }
  };

  // ---- 1. access token ----
  let last = '';
  function report() {
    const accessToken = localStorage.getItem('access_token');
    if (!accessToken || accessToken === last) return;
    last = accessToken;
    send({ type: 'site-access', accessToken, expiresAt: Number(localStorage.getItem('expires_at')) || 0 });
  }
  report();
  setInterval(report, 20_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) report(); });

  // ---- 2. jump to a day ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(fn, ms = 10_000, step = 150) {
    const end = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  }
  const pad = (n) => String(n).padStart(2, '0');
  const leaves = (root) => [...root.querySelectorAll('*')].filter((e) => !e.children.length);
  const text = (e) => (e.textContent || '').replace(/\s+/g, ' ').trim();

  /** "14.12-20.12" (also with years or a long dash) → Monday of that week as a Date, with the year closest to `near`. */
  function weekStart(rangeText, near) {
    const m = /(\d{1,2})\.(\d{1,2})(?:\.\d{2,4})?\s*[-–—]/.exec(rangeText || '');
    if (!m) return null;
    let d = new Date(near.getFullYear(), Number(m[2]) - 1, Number(m[1]));
    const half = 183 * 86_400_000;
    if (d - near > half) d = new Date(d.getFullYear() - 1, d.getMonth(), d.getDate());
    if (near - d > half) d = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
    return d;
  }

  function highlight(el) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const prev = { outline: el.style.outline, outlineOffset: el.style.outlineOffset, transition: el.style.transition };
    el.style.transition = 'outline-color 0.6s';
    el.style.outline = '3px solid #185FA5';
    el.style.outlineOffset = '2px';
    el.dataset.anitaHighlight = '1';
    setTimeout(() => {
      el.style.outline = prev.outline;
      el.style.outlineOffset = prev.outlineOffset;
      el.style.transition = prev.transition;
      delete el.dataset.anitaHighlight;
    }, 4000);
  }

  const shownWeek = () => {
    const range = document.querySelector('nit-week-range');
    return range && text(range.querySelector('.date') || range);
  };

  let jumping = false;
  let latest = 0; // a newer jump ends the watch of the previous one
  /**
   * Go to the lesson. A page that is still starting may switch back to the current week
   * when its first request ends: watch for that a little and go again, unless the user
   * has already clicked something.
   */
  async function jump(msg) {
    const me = ++latest;
    if (!(await goTo(msg))) return false;
    const week = shownWeek();
    let touched = false;
    const touch = (e) => { if (e.isTrusted) touched = true; };
    addEventListener('pointerdown', touch, true);
    addEventListener('keydown', touch, true);
    (async () => {
      for (let i = 0; i < 20 && !touched && me === latest; i++) {
        await sleep(250);
        if (!touched && me === latest && !jumping && shownWeek() !== week) await goTo(msg);
      }
      removeEventListener('pointerdown', touch, true);
      removeEventListener('keydown', touch, true);
    })();
    return true;
  }

  async function goTo({ date, lessonNumber, subject }) {
    if (jumping || !/\/diary/.test(location.pathname)) return false;
    jumping = true;
    try {
      const [y, mo, d] = date.split('-').map(Number);
      const target = new Date(y, mo - 1, d);
      // Step the week arrows until the shown week contains the target day.
      for (let i = 0; i < 60; i++) {
        const range = await waitFor(() => document.querySelector('nit-week-range'), 15_000);
        if (!range) return false;
        const label = text(range.querySelector('.date') || range);
        const from = weekStart(label, target);
        if (!from) return false;
        const to = new Date(from); to.setDate(to.getDate() + 6);
        if (target >= from && target <= to) break;
        const arrow = range.querySelector(target < from ? '.left' : '.right');
        if (!arrow) return false;
        arrow.click();
        await waitFor(() => text(range.querySelector('.date') || range) !== label, 5_000);
      }
      // The day block is labelled "Понеділок, 07.12"; lessons "3-й урок".
      const dm = `${pad(d)}.${pad(mo)}`;
      const isDay = new RegExp(`,\\s*${dm.replace('.', '\\.')}(\\.\\d{2,4})?$`);
      const dayLabel = await waitFor(() => leaves(document.body).find((e) => isDay.test(text(e))));
      if (!dayLabel) return false;
      let day = dayLabel;
      for (let i = 0; i < 8 && day.parentElement; i++) {
        day = day.parentElement;
        if (leaves(day).some((e) => /^\d+-й урок$/.test(text(e)))) break;
      }
      let el = day;
      const lessonLabel = lessonNumber && leaves(day).find((e) => text(e) === `${lessonNumber}-й урок`);
      if (lessonLabel) {
        el = lessonLabel;
        while (el.parentElement && el.parentElement !== day && !(subject && text(el).includes(subject))) el = el.parentElement;
      }
      await sleep(200);
      highlight(el);
      return true;
    } finally {
      jumping = false;
    }
  }

  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'jump') return false;
    jump(msg).then(sendResponse, () => sendResponse(false));
    return true;
  });

  // Opened by Anita: pick up the pending jump.
  if (/\/diary/.test(location.pathname)) {
    send({ type: 'take-jump' }).then((j) => { if (j?.date) jump(j); });
  }
})();
