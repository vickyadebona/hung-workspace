import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayIso, dayNumber, sanitizeViews, timelineRange, timelineSpan, type PropertyDef, type Row } from '../src/lib/dbschema.ts';

const schema: PropertyDef[] = [
  { id: 'start', name: 'Start', type: 'date' },
  { id: 'end', name: 'End', type: 'date' },
  { id: 'status', name: 'Status', type: 'select', options: [{ id: 'todo', name: 'To do', color: 'gray' }] },
  { id: 'note', name: 'Note', type: 'text' },
];
const row = (props: Row['props']): Row => ({ id: 'r1', title: 'x', props, createdAt: '', updatedAt: '' });

test('day numbers round-trip through ISO dates, across daylight-saving changes', () => {
  for (const iso of ['1970-01-01', '2026-03-08', '2026-03-29', '2026-11-01', '2028-02-29']) assert.equal(dayIso(dayNumber(iso)), iso);
  assert.equal(dayNumber('2026-03-09') - dayNumber('2026-03-08'), 1);
});

test('a row spans its start to its end; one date alone makes a one-day item', () => {
  const s = dayNumber('2026-12-01');
  assert.deepEqual(timelineSpan(row({ start: '2026-12-01', end: '2026-12-05' }), 'start', 'end'), { start: s, end: s + 4 });
  assert.deepEqual(timelineSpan(row({ start: '2026-12-01' }), 'start', 'end'), { start: s, end: s });
  assert.deepEqual(timelineSpan(row({ end: '2026-12-01' }), 'start', 'end'), { start: s, end: s });
  assert.deepEqual(timelineSpan(row({ start: '2026-12-01', end: '2026-11-20' }), 'start', 'end'), { start: s, end: s });
  assert.deepEqual(timelineSpan(row({ start: '2026-12-01', end: '2026-12-09' }), 'start'), { start: s, end: s });
  assert.equal(timelineSpan(row({ start: 'not a date' }), 'start', 'end'), null);
  assert.equal(timelineSpan(row({}), 'start', 'end'), null);
});

test('the range covers every item and today, and never grows past three years', () => {
  const today = dayNumber('2026-12-11');
  const r = timelineRange([{ start: today + 100, end: today + 120 }], today);
  assert.ok(r.from <= today && r.to >= today + 120);
  const huge = timelineRange([{ start: today - 5000, end: today - 4990 }, { start: today + 10, end: today + 20 }], today);
  assert.ok(huge.to - huge.from <= 3 * 366);
  assert.ok(huge.from <= today && huge.to >= today);
});

test('timeline views keep a start, an optional different end, a colour select and a zoom', () => {
  const [v] = sanitizeViews([{ id: 'v1', name: 'Timeline', type: 'timeline', dateProp: 'start', endProp: 'end', groupBy: 'status', zoom: 'month', filters: [], sorts: [] }], schema);
  assert.deepEqual([v.dateProp, v.endProp, v.groupBy, v.zoom], ['start', 'end', 'status', 'month']);
  const [w] = sanitizeViews([{ id: 'v1', name: 'Timeline', type: 'timeline', dateProp: 'gone', endProp: 'start', groupBy: 'note', zoom: 'decade', filters: [], sorts: [] }], schema);
  assert.equal(w.dateProp, 'start'); // falls back to the first date property
  assert.equal(w.endProp, undefined); // the end can't be the same property as the start
  assert.equal(w.groupBy, undefined); // colour only by a select
  assert.equal(w.zoom, undefined);
  const [t] = sanitizeViews([{ id: 'v1', name: 'Table', type: 'table', endProp: 'end', zoom: 'week', filters: [], sorts: [] }], schema);
  assert.equal(t.endProp, undefined);
  assert.equal(t.zoom, undefined);
});
