import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSnapshot, diffSnapshots, initialEvents, mergeSnapshots, applyEvents, objectIdTime, markLabel,
} from '../src/lib/diff.js';
import { week, lesson, mark, oid } from './fixtures.js';

const RANGE = { from: '2026-12-07', to: '2026-12-13' };
const NOW = Date.parse('2026-12-14T12:00:00Z');

function snap(lessonsByDay) {
  return buildSnapshot([week(lessonsByDay)], RANGE);
}

test('objectIdTime reads the creation time', () => {
  const id = oid('2026-12-08T10:00:00Z');
  assert.equal(objectIdTime(id), Date.parse('2026-12-08T10:00:00Z'));
  assert.equal(objectIdTime('nope'), null);
});

test('markLabel', () => {
  assert.equal(markLabel({ point: '11' }), '11');
  assert.equal(markLabel({ point: '', absense: 0 }), 'н');
  assert.equal(markLabel({ point: null, letterMark: 'зар' }), 'зар');
});

test('no changes → no events', () => {
  const s = snap({ '2026-12-07': [lesson('Математика', { hw: 'П.21', marks: [mark('11')] })] });
  assert.deepEqual(diffSnapshots(s, structuredClone(s), NOW), []);
});

test('new homework and changed homework text', () => {
  const a = snap({ '2026-12-07': [lesson('STEAM', { hw: 'Принести роботу', hwId: 'h1' })] });
  const b = snap({
    '2026-12-07': [lesson('STEAM', { hw: 'Завдання в зошиті', hwId: 'h1', hwAt: '2026-12-14T10:38:00Z' })],
    '2026-12-08': [lesson('Математика', { hw: 'П.25', hwId: 'h2', hwAt: '2026-12-13T19:35:00Z' })],
  });
  const ev = diffSnapshots(a, b, NOW);
  assert.equal(ev.length, 2);
  const changed = ev.find((e) => e.kind === 'hw-changed');
  assert.equal(changed.before.text, 'Принести роботу');
  assert.equal(changed.after.text, 'Завдання в зошиті');
  assert.equal(changed.targetKey, 'hw:h1');
  const added = ev.find((e) => e.kind === 'hw-added');
  assert.equal(added.subject, 'Математика');
  assert.equal(added.eventAt, Date.parse('2026-12-13T19:35:00Z'));
});

test('homework re-saved with the same text is not a change', () => {
  const a = snap({ '2026-12-07': [lesson('STEAM', { hw: 'Те саме', hwId: 'h1', hwAt: '2026-12-01T00:00:00Z' })] });
  const b = snap({ '2026-12-07': [lesson('STEAM', { hw: 'Те саме', hwId: 'h1', hwAt: '2026-12-02T00:00:00Z' })] });
  assert.deepEqual(diffSnapshots(a, b, NOW), []);
});

test('mark added, changed (same id), removed', () => {
  const m1 = mark('8', { id: oid('2026-12-08T10:00:00Z', 1) });
  const m2 = mark('10', { id: oid('2026-12-09T10:00:00Z', 2) });
  const a = snap({ '2026-12-07': [lesson('Математика', { marks: [m1, m2] })] });
  const b = snap({
    '2026-12-07': [lesson('Математика', { marks: [{ ...m1, point: '10' }] })],
    '2026-12-08': [lesson('Українська мова', { marks: [mark('12', { id: oid('2026-12-14T09:00:00Z', 3) })] })],
  });
  const ev = diffSnapshots(a, b, NOW);
  const kinds = ev.map((e) => e.kind).sort();
  assert.deepEqual(kinds, ['mark-added', 'mark-changed', 'mark-removed']);
  const ch = ev.find((e) => e.kind === 'mark-changed');
  assert.equal(ch.before.label, '8');
  assert.equal(ch.after.label, '10');
  const add = ev.find((e) => e.kind === 'mark-added');
  assert.equal(add.eventAt, Date.parse('2026-12-14T09:00:00Z'));
});

test('a teacher comment change on the same mark is a change', () => {
  const m = mark('11', { id: oid('2026-12-08T10:00:00Z', 1) });
  const a = snap({ '2026-12-07': [lesson('Німецька', { marks: [m] })] });
  const b = snap({ '2026-12-07': [lesson('Німецька', { marks: [{ ...m, notes: 'Молодець!' }] })] });
  const ev = diffSnapshots(a, b, NOW);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].kind, 'mark-changed');
});

test('marks outside the fetched range are not reported as removed', () => {
  const old = buildSnapshot([week({ '2026-11-02': [lesson('Математика', { marks: [mark('9')] })] })], { from: '2026-11-02', to: '2026-11-08' });
  const next = snap({});
  assert.deepEqual(diffSnapshots(old, next, NOW), []);
});

test('initialEvents keeps only the last 7 days', () => {
  const s = snap({
    '2026-12-07': [
      lesson('A', { hw: 'old', hwId: 'h1', hwAt: '2026-11-30T00:00:00Z' }),
      lesson('B', { hw: 'fresh', hwId: 'h2', hwAt: '2026-12-12T00:00:00Z' }),
      lesson('C', { marks: [mark('7', { id: oid('2026-12-01T00:00:00Z', 1) }), mark('12', { id: oid('2026-12-13T00:00:00Z', 2) })] }),
    ],
  });
  const ev = initialEvents(s, NOW);
  assert.deepEqual(ev.map((e) => e.subject).sort(), ['B', 'C']);
});

test('mergeSnapshots keeps weeks that were not fetched again', () => {
  const prev = buildSnapshot([week({ '2026-11-23': [lesson('A', { hw: 'x', hwId: 'h0' })] })], { from: '2026-11-23', to: '2026-11-29' });
  const next = snap({ '2026-12-07': [lesson('B', { hw: 'y', hwId: 'h1' })] });
  const merged = mergeSnapshots(prev, next, '2026-11-01');
  assert.deepEqual(Object.keys(merged.homeworks).sort(), ['h0', 'h1']);
  const pruned = mergeSnapshots(prev, next, '2026-12-01');
  assert.deepEqual(Object.keys(pruned.homeworks), ['h1']);
});

test('applyEvents merges into an unread item and keeps the first "before"', () => {
  const e1 = { kind: 'hw-changed', targetKey: 'hw:h1', subject: 'S', lessonDate: '2026-12-07', before: { text: 'v1' }, after: { text: 'v2' }, eventAt: 1 };
  const e2 = { ...e1, before: { text: 'v2' }, after: { text: 'v3' }, eventAt: 2 };
  let items = applyEvents([], [e1], { childId: 'c', now: 10 });
  items = applyEvents(items, [e2], { childId: 'c', now: 20 });
  assert.equal(items.length, 1);
  assert.equal(items[0].before.text, 'v1');
  assert.equal(items[0].after.text, 'v3');

  items[0].read = true;
  const e3 = { ...e1, before: { text: 'v3' }, after: { text: 'v4' }, eventAt: 3 };
  items = applyEvents(items, [e3], { childId: 'c', now: 30 });
  assert.equal(items.length, 2, 'a read item is history, a new change is a new item');
});

test('applyEvents: added then removed before reading cancels out', () => {
  const add = { kind: 'mark-added', targetKey: 'mark:1', subject: 'S', lessonDate: 'd', before: null, after: { label: '5' }, eventAt: 1 };
  const rem = { ...add, kind: 'mark-removed', before: { label: '5' }, after: null };
  let items = applyEvents([], [add], { childId: 'c', now: 1 });
  items = applyEvents(items, [rem], { childId: 'c', now: 2 });
  assert.equal(items.length, 0);
});

test('widening the range back: older weeks are a baseline, not news', () => {
  const NOW = Date.parse('2026-12-14T12:00:00Z');
  const cur = { '2026-12-07': [lesson('Математика', { marks: [mark('10', { id: oid('2026-12-07T10:00:00Z') })] })] };
  const prev = mergeSnapshots(null, buildSnapshot([week(cur)], { from: '2026-11-23', to: '2026-12-20' }), '2026-10-15', NOW - 3600_000);
  assert.equal(prev.coveredFrom, '2026-11-23');
  const older = {
    '2026-11-02': [lesson('Історія', { hw: 'параграф 5', hwId: 'h-old', marks: [mark('8', { id: oid('2026-11-02T10:00:00Z') })] })],
    // A mark put just now for an old lesson is still news.
    '2026-11-03': [lesson('Фізика', { marks: [mark('11', { id: oid('2026-12-14T11:30:00Z'), createdAt: NOW - 1800_000 })] })],
  };
  const next = buildSnapshot([week(older), week(cur)], { from: '2026-11-02', to: '2026-12-20' });
  const events = diffSnapshots(prev, next, NOW);
  assert.deepEqual(events.map((e) => `${e.kind} ${e.subject}`), ['mark-added Фізика']);
  const merged = mergeSnapshots(prev, next, '2026-10-15', NOW);
  assert.equal(merged.coveredFrom, '2026-11-02');
  // Narrowing again keeps what was fetched: coverage stays, nothing is reported as removed.
  const narrow = buildSnapshot([week(cur)], { from: '2026-11-30', to: '2026-12-20' });
  assert.deepEqual(diffSnapshots(merged, narrow, NOW), []);
  assert.equal(mergeSnapshots(merged, narrow, '2026-10-15', NOW).coveredFrom, '2026-11-02');
});
