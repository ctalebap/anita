// Pure logic: turn NIT diary weeks into a snapshot and compare snapshots.
// No browser APIs here, so it runs under node:test as is.

export const MARK_FIELDS = [
  'point', 'letterMark', 'leveledMark', 'customMark', 'absense', 'notes',
  'journalDayColumnName',
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Mongo ObjectId → creation time in ms, or null. */
export function objectIdTime(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{24}$/i.test(id)) return null;
  return parseInt(id.slice(0, 8), 16) * 1000;
}

export function isoDay(value) {
  return String(value || '').slice(0, 10);
}

function pickMark(m) {
  const out = {};
  for (const f of MARK_FIELDS) out[f] = m[f] ?? null;
  return out;
}

/** Text shown for a mark value: "11", "н" (absence), or a custom/letter mark. */
export function markLabel(v) {
  if (!v) return '';
  const val = v.point || v.letterMark || v.leveledMark || v.customMark || '';
  if (val) return String(val);
  if (v.absense !== null && v.absense !== undefined) return 'н';
  return '';
}

/**
 * weeks: array of API responses ({data: days[]}) for one child.
 * Returns {homeworks: {key: hw}, marks: {id: mark}, from, to} where from/to are the
 * ISO days covered by the fetched weeks (inclusive).
 */
export function buildSnapshot(weeks, range) {
  const homeworks = {};
  const marks = {};
  for (const week of weeks) {
    for (const day of week?.data || []) {
      const lessonDate = isoDay(day.date);
      for (const s of day.subjects || []) {
        const text = (s.homework || '').trim();
        if (text) {
          const key = s.homeworkId || `${lessonDate}#${s.number}#${s.subject}`;
          if (!homeworks[key]) {
            homeworks[key] = {
              key,
              subject: s.subject,
              lessonDate,
              lessonNumber: s.number,
              text,
              updatedAt: s.homeworkUpdatedAt || null,
              urls: (s.urls || []).map((u) => ({ name: u.name, url: u.url })),
              attachments: (s.homeworkAttachments || []).length,
            };
          }
        }
        for (const m of s.marks || []) {
          if (!m?.id) continue;
          marks[m.id] = {
            id: m.id,
            subject: s.subject,
            // The day it is shown under. Not m.day: that may be another day (UTC midnight).
            lessonDate,
            lessonNumber: s.number,
            createdAt: objectIdTime(m.id),
            ...pickMark(m),
          };
        }
      }
    }
  }
  return { homeworks, marks, from: range?.from || null, to: range?.to || null };
}

function inRange(day, from, to) {
  return (!from || day >= from) && (!to || day <= to);
}

function markChanged(a, b) {
  return MARK_FIELDS.some((f) => (a[f] ?? null) !== (b[f] ?? null));
}

function eventTimeOfHw(hw, now) {
  const t = hw.updatedAt ? Date.parse(hw.updatedAt) : NaN;
  return Number.isFinite(t) ? t : now;
}

function hwView(hw) {
  return { text: hw.text, updatedAt: hw.updatedAt, urls: hw.urls };
}

function markView(m) {
  const v = pickMark(m);
  v.label = markLabel(m);
  return v;
}

/**
 * Compare the previous snapshot with the new one.
 * Removals are reported only for lessons inside the new snapshot's range, because
 * only those weeks were fetched again.
 * Returns change events (without read/selected state).
 */
export function diffSnapshots(prev, next, now = Date.now()) {
  const events = [];
  const from = next.from;
  const to = next.to;
  // Weeks older than anything fetched before (the range was just widened back) are a
  // baseline, not news: their marks and homework were not added just now.
  const known = prev.coveredFrom ?? prev.from;
  const fresh = (day) => !known || day >= known;

  for (const [key, hw] of Object.entries(next.homeworks)) {
    const old = prev.homeworks[key];
    if (!old) {
      if (!fresh(hw.lessonDate)) continue;
      events.push({
        kind: 'hw-added', targetKey: `hw:${key}`, subject: hw.subject,
        lessonDate: hw.lessonDate, lessonNumber: hw.lessonNumber,
        before: null, after: hwView(hw), eventAt: eventTimeOfHw(hw, now),
      });
    } else if (old.text !== hw.text || (old.updatedAt || null) !== (hw.updatedAt || null)) {
      // A new updatedAt with the same text is noise: the teacher re-saved it.
      if (old.text === hw.text) continue;
      events.push({
        kind: 'hw-changed', targetKey: `hw:${key}`, subject: hw.subject,
        lessonDate: hw.lessonDate, lessonNumber: hw.lessonNumber,
        before: hwView(old), after: hwView(hw), eventAt: eventTimeOfHw(hw, now),
      });
    }
  }
  for (const [key, old] of Object.entries(prev.homeworks)) {
    if (next.homeworks[key] || !inRange(old.lessonDate, from, to)) continue;
    events.push({
      kind: 'hw-removed', targetKey: `hw:${key}`, subject: old.subject,
      lessonDate: old.lessonDate, lessonNumber: old.lessonNumber,
      before: hwView(old), after: null, eventAt: now,
    });
  }

  for (const [id, m] of Object.entries(next.marks)) {
    const old = prev.marks[id];
    if (!old) {
      // An old lesson still counts when the mark itself was made after the last sync.
      const late = m.createdAt && prev.syncedAt && m.createdAt > prev.syncedAt;
      if (!fresh(m.lessonDate) && !late) continue;
      events.push({
        kind: 'mark-added', targetKey: `mark:${id}`, subject: m.subject,
        lessonDate: m.lessonDate, lessonNumber: m.lessonNumber,
        before: null, after: markView(m), eventAt: m.createdAt || now,
      });
    } else if (markChanged(old, m)) {
      events.push({
        kind: 'mark-changed', targetKey: `mark:${id}`, subject: m.subject,
        lessonDate: m.lessonDate, lessonNumber: m.lessonNumber,
        before: markView(old), after: markView(m), eventAt: now,
      });
    }
  }
  for (const [id, old] of Object.entries(prev.marks)) {
    if (next.marks[id] || !inRange(old.lessonDate, from, to)) continue;
    events.push({
      kind: 'mark-removed', targetKey: `mark:${id}`, subject: old.subject,
      lessonDate: old.lessonDate, lessonNumber: old.lessonNumber,
      before: markView(old), after: null, eventAt: now,
    });
  }
  return events;
}

/**
 * First run: there is nothing to compare with, so recent things become events
 * (homework updated and marks created within `days`).
 */
export function initialEvents(snapshot, now = Date.now(), days = 7) {
  const empty = { homeworks: {}, marks: {}, from: snapshot.from, to: snapshot.to };
  const since = now - days * DAY_MS;
  return diffSnapshots(empty, snapshot, now).filter((e) => {
    if (e.kind === 'hw-added') return e.after.updatedAt && Date.parse(e.after.updatedAt) >= since;
    if (e.kind === 'mark-added') return e.eventAt >= since && e.eventAt !== now;
    return false;
  });
}

/**
 * Merge the old snapshot with the new one: lessons outside the new range keep their
 * old entries (so a later fetch of those weeks still has something to compare with),
 * but anything older than `keepFrom` is dropped.
 */
export function mergeSnapshots(prev, next, keepFrom, now = Date.now()) {
  const keep = (day) => !keepFrom || day >= keepFrom;
  const homeworks = {};
  const marks = {};
  for (const [k, v] of Object.entries(prev?.homeworks || {})) {
    if (keep(v.lessonDate) && !inRange(v.lessonDate, next.from, next.to)) homeworks[k] = v;
  }
  for (const [k, v] of Object.entries(prev?.marks || {})) {
    if (keep(v.lessonDate) && !inRange(v.lessonDate, next.from, next.to)) marks[k] = v;
  }
  Object.assign(homeworks, next.homeworks);
  Object.assign(marks, next.marks);
  // How far back the merged data reaches: the new range, plus older kept entries.
  const prevCov = prev?.coveredFrom ?? prev?.from ?? next.from;
  const kept = keepFrom && prevCov < keepFrom ? keepFrom : prevCov;
  const coveredFrom = !next.from ? kept : (!kept || next.from < kept ? next.from : kept);
  return { homeworks, marks, from: next.from, to: next.to, coveredFrom, syncedAt: now };
}

/**
 * Add events to the feed. An unread item about the same target (same homework or
 * mark) is updated in place, keeping its original "before", so a homework edited
 * three times before you look shows one item: first text → latest text.
 */
export function applyEvents(items, events, { childId, childName, now = Date.now() } = {}) {
  const out = items.slice();
  for (const e of events) {
    const idx = out.findIndex((it) => !it.read && it.childId === childId && it.targetKey === e.targetKey);
    if (idx >= 0) {
      const cur = out[idx];
      const kind = mergeKind(cur.kind, e.kind);
      if (kind === null) {
        out.splice(idx, 1); // added then removed before you saw it
        continue;
      }
      out[idx] = { ...cur, kind, after: e.after, eventAt: e.eventAt, detectedAt: now,
        subject: e.subject, lessonDate: e.lessonDate, lessonNumber: e.lessonNumber };
      continue;
    }
    out.push({
      id: `${childId}|${e.targetKey}|${now}|${out.length}`,
      childId, childName, ...e, detectedAt: now, read: false,
    });
  }
  return out;
}

/** Marks in the feed take the lesson's day from the fresh snapshot (older versions could store a wrong one). */
export function fixLessonDays(items, childId, snapshot) {
  return items.map((it) => {
    if (it.childId !== childId || !it.targetKey?.startsWith('mark:')) return it;
    const m = snapshot.marks[it.targetKey.slice(5)];
    return m && m.lessonDate !== it.lessonDate ? { ...it, lessonDate: m.lessonDate, lessonNumber: m.lessonNumber } : it;
  });
}

function mergeKind(oldKind, newKind) {
  const [type, oldAct] = oldKind.split('-');
  const newAct = newKind.split('-')[1];
  if (oldAct === 'added' && newAct === 'removed') return null;
  if (oldAct === 'added') return `${type}-added`;
  if (newAct === 'removed') return `${type}-removed`;
  return `${type}-changed`;
}
