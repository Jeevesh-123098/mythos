import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../server/domain/calendar.js';
import { startTestServer } from './helpers.js';

const gregorian = () => ({
  id: 'g', name: 'Gregorian',
  months: [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].map((d, i) => ({ id: 'm' + i, name: 'M' + (i + 1), days: d })),
  weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((n) => ({ id: n, name: n })),
  eras: [{ id: 'ce', name: 'CE', abbr: 'CE', offset: 0, backward: false }, { id: 'bce', name: 'BCE', abbr: 'BCE', offset: 1, backward: true }],
  rules: [{ type: 'leap', every: 4, exceptEvery: 100, unlessEvery: 400, monthId: 'm1', extraDays: 1 }],
  epoch: { weekdayOffset: 5 },
});

test('leap years and lengths (Gregorian rules)', () => {
  const g = gregorian();
  assert.equal(C.isLeapYear(g, 1900), false);
  assert.equal(C.isLeapYear(g, 2000), true);
  assert.equal(C.isLeapYear(g, 2024), true);
  assert.equal(C.isLeapYear(g, 2023), false);
  assert.equal(C.monthLength(g, 2000, 2), 29);
  assert.equal(C.monthLength(g, 1900, 2), 28);
  assert.equal(C.yearLength(g, 2000), 366);
  assert.equal(C.yearLength(g, 2001), 365);
  // closed-form leap counting equals brute force
  const rule = g.rules[0];
  for (const y of [-500, -401, -1, 0, 1, 99, 100, 400, 2026]) {
    let n = 0;
    if (y >= 0) for (let k = 0; k < y; k++) n += C.isLeapRuleYear(rule, k) ? 1 : 0;
    else for (let k = y; k < 0; k++) n -= C.isLeapRuleYear(rule, k) ? 1 : 0;
    assert.equal(C.leapCount(rule, y), n, `leapCount(${y})`);
  }
});

test('day counts and weekdays', () => {
  const g = gregorian();
  assert.equal(C.toAbsoluteDay(g, 2026, 12, 7) - C.toAbsoluteDay(g, 2000, 1, 1), 9837);
  assert.equal(g.weekdays[C.weekdayIndex(g, 2000, 1, 1)].name, 'Sat');
  assert.equal(g.weekdays[C.weekdayIndex(g, 2026, 12, 7)].name, 'Mon');
  assert.equal(g.weekdays[C.weekdayIndex(g, 2024, 2, 29)].name, 'Thu');
});

test('toAbsoluteDay / fromAbsoluteDay round-trip across negative years', () => {
  const g = gregorian();
  for (const [y, m, d] of [[-4000, 1, 1], [-400, 2, 29], [-1, 12, 31], [0, 2, 29], [1, 1, 1], [1899, 12, 31], [2000, 2, 29], [9999, 6, 15]]) {
    const n = C.toAbsoluteDay(g, y, m, d);
    assert.deepEqual(C.fromAbsoluteDay(g, n), { absYear: y, month: m, day: d });
  }
  // consecutive days are consecutive numbers
  assert.equal(C.toAbsoluteDay(g, 2000, 3, 1) - C.toAbsoluteDay(g, 2000, 2, 29), 1);
  assert.equal(C.toAbsoluteDay(g, 1, 1, 1) - C.toAbsoluteDay(g, 0, 12, 31), 1);
});

test('eras convert both directions', () => {
  const g = gregorian();
  assert.equal(C.toAbsoluteYear(g, 'ce', 500), 500);
  assert.equal(C.toAbsoluteYear(g, 'bce', 1), 0);
  assert.equal(C.toAbsoluteYear(g, 'bce', 44), -43);
  assert.equal(C.fromAbsoluteYear(g, 'bce', -43), 44);
  assert.equal(C.fromAbsoluteYear(g, 'ce', 500), 500);
  // a custom era that starts at absolute year 1000
  const f = { ...gregorian(), eras: [{ id: 'ar', name: 'After Ruin', abbr: 'AR', offset: 1000, backward: false }] };
  assert.equal(C.toAbsoluteYear(f, 'ar', 5), 1005);
  assert.equal(C.fromAbsoluteYear(f, 'ar', 1005), 5);
  assert.throws(() => C.toAbsoluteYear(f, 'nope', 1));
});

test('intercalary days sit outside the weekday cycle', () => {
  const cal = {
    id: 'x', name: 'Sixty', epoch: { weekdayOffset: 0 }, eras: [], rules: [],
    weekdays: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
    months: [{ id: 'a', name: 'First', days: 6 }, { id: 'f', name: 'Feast', days: 2, intercalary: true }, { id: 'b', name: 'Second', days: 6 }],
  };
  assert.equal(C.weekdayIndex(cal, 1, 2, 1), null);
  const lastBefore = C.weekdayIndex(cal, 1, 1, 6);
  const firstAfter = C.weekdayIndex(cal, 1, 3, 1);
  assert.equal(firstAfter, (lastBefore + 1) % 3, 'weekday count skips the feast days');
  assert.equal(C.yearLength(cal, 1), 14);
});

test('date validation and precision rules', () => {
  const g = gregorian();
  const ok = (d) => C.validateDate(g, { calendarId: 'g', ...d }).length === 0;
  assert.ok(ok({ precision: 'exact', year: 2000, month: 2, day: 29 }));
  assert.ok(!ok({ precision: 'exact', year: 1900, month: 2, day: 29 }), 'no Feb 29 in 1900');
  assert.ok(!ok({ precision: 'exact', year: 2000, month: 13, day: 1 }));
  assert.ok(!ok({ precision: 'exact', year: 2000, month: 1, day: null }), 'exact needs a day');
  assert.ok(ok({ precision: 'month', year: 2000, month: 5 }));
  assert.ok(ok({ precision: 'year', year: -300 }));
  assert.ok(ok({ precision: 'approximate', year: 300, approximationText: 'around harvest' }));
  assert.ok(ok({ precision: 'unknown' }));
  assert.ok(!ok({ precision: 'unknown', year: 5 }));
  assert.ok(!ok({ precision: 'year', year: 5, eraId: 'zzz' }));
  assert.ok(!ok({ precision: 'bogus', year: 5 }));
});

test('ranges, formatting never invent precision, comparison needs the same calendar', () => {
  const g = gregorian();
  const yr = { calendarId: 'g', precision: 'year', year: 2000, eraId: 'ce' };
  const r = C.dateRange(g, yr);
  assert.equal(r.end - r.start + 1, 366);
  assert.equal(C.formatDate(g, yr), '2000 CE');
  assert.equal(C.formatDate(g, { calendarId: 'g', precision: 'month', year: 2000, month: 3 }), 'M3 2000');
  assert.equal(C.formatDate(g, { calendarId: 'g', precision: 'approximate', year: 300, eraId: 'bce', approximationText: 'dawn age' }), 'c. 300 BCE (dawn age)');
  assert.equal(C.formatDate(g, { precision: 'unknown' }), 'Unknown date');
  assert.equal(C.dateRange(g, { precision: 'unknown' }), null);
  const a = { calendarId: 'g', precision: 'exact', year: 1, month: 1, day: 1 };
  const b = { calendarId: 'g', precision: 'exact', year: 1, month: 1, day: 2 };
  assert.equal(C.compareDates(g, a, b), -1);
  assert.equal(C.compareDates(g, b, a), 1);
  assert.equal(C.compareDates(g, a, { ...a, calendarId: 'other' }), null);
  assert.equal(C.compareDates(g, a, { precision: 'unknown', calendarId: 'g' }), null);
});

test('month grid pads to the first weekday', () => {
  const g = gregorian();
  const grid = C.monthGrid(g, 2026, 12);
  assert.equal(grid.weekdayCount, 7);
  assert.equal(grid.weeks[0].findIndex((c) => c && c.day === 1), 1, '1 Dec 2026 is a Tuesday');
  assert.equal(grid.weeks.flat().filter(Boolean).length, 31);
});

// ---------------- API ----------------
const days = (n) => Array.from({ length: n }, (_, i) => ({ name: `Day${i + 1}` }));
const fantasy = () => ({
  name: 'Calendar of Ash', description: 'Test',
  epoch: { weekdayOffset: 0 },
  months: [{ name: 'Emberwane', days: 30 }, { name: 'Frostfall', days: 30 }, { name: 'Greenrise', days: 31 }],
  weekdays: days(5),
  eras: [{ name: 'Age of Ash', abbr: 'AA', offset: 0 }, { name: 'Before Ash', abbr: 'BA', offset: 1, backward: true }],
  rules: [{ every: 4, monthIndex: 2, extraDays: 1 }],
});

test('calendar API: list, create, edit, format, month grid', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'Cal World' })).data, W = `/api/worlds/${w.id}`;
    const list = (await t.get(`${W}/calendars`)).data;
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].name, 'Gregorian');
    assert.equal(list.defaultCalendarId, list.items[0].id);
    const greg = list.items[0];
    assert.equal(greg.months.length, 12); assert.equal(greg.weekdays.length, 7); assert.equal(greg.eras.length, 2);

    // live format endpoint: valid + invalid
    let r = await t.post(`${W}/calendars/format`, { calendarId: greg.id, precision: 'exact', year: 2000, month: 2, day: 29, eraId: greg.eras[0].id });
    assert.equal(r.status, 200); assert.equal(r.data.display, '29 February 2000 CE');
    r = await t.post(`${W}/calendars/format`, { calendarId: greg.id, precision: 'exact', year: 1900, month: 2, day: 29 });
    assert.equal(r.status, 422); assert.match(r.data.error.message, /February has 28 days/);
    r = await t.post(`${W}/calendars/format`, { calendarId: greg.id, precision: 'year', year: 5, month: 3, day: 4 });
    assert.equal(r.data.display, '5', 'finer fields are dropped, precision is not invented');

    // create
    r = await t.post(`${W}/calendars`, fantasy());
    assert.equal(r.status, 200);
    const calId = r.data.id;
    assert.equal(r.data.calendar.rules[0].monthId, r.data.calendar.months[1].id);
    assert.equal((await t.post(`${W}/calendars`, { ...fantasy(), months: [] })).status, 400);
    assert.equal((await t.post(`${W}/calendars`, { ...fantasy(), name: ' ' })).status, 400);
    assert.equal((await t.post(`${W}/calendars`, { ...fantasy(), months: [{ name: 'X', days: 0 }] })).status, 400);

    // month grid
    r = await t.get(`${W}/calendars/${calId}/month?year=4&month=2&eraId=${r.data.calendar?.eras?.[0]?.id ?? ''}`);
    assert.equal(r.status, 200); assert.equal(r.data.length, 31, 'leap extra day in Frostfall in year 4');
    assert.equal(r.data.weekdayCount, 5);
    assert.equal((await t.get(`${W}/calendars/${calId}/month?year=4&month=9`)).status, 400);

    // years helper
    const cal = (await t.get(`${W}/calendars/${calId}`)).data.calendar;
    r = await t.get(`${W}/calendars/${calId}/years?eraId=${cal.eras[1].id}&year=1`);
    assert.equal(r.data.absYear, 0);
    assert.equal(r.data.equivalents.find((e) => e.abbr === 'AA').year, 0);

    // edit: rename + change length is fine when no dates exist
    const edit = { name: 'Ash Reckoning', description: '', epoch: cal.epoch, months: cal.months.map((m, i) => ({ ...m, days: i === 0 ? 28 : m.days })), weekdays: cal.weekdays, eras: cal.eras, rules: cal.rules };
    r = await t.put(`${W}/calendars/${calId}`, edit);
    assert.equal(r.status, 200); assert.equal(r.data.calendar.months[0].days, 28);
    assert.equal((await t.get(`${W}/calendars`)).data.items.find((c) => c.id === calId).name, 'Ash Reckoning', 'cache invalidated');
  } finally { await t.close(); }
});

test('calendar API: edits that would invalidate stored dates are refused (409); delete rules', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'Guard World' })).data, W = `/api/worlds/${w.id}`;
    const calId = (await t.post(`${W}/calendars`, fantasy())).data.id;
    const cal = (await t.get(`${W}/calendars/${calId}`)).data.calendar;
    const ev = (await t.post(`${W}/entries`, { title: 'Ash Fall', entryType: 'event' })).data.id;
    // a leap-day date in Frostfall (month 2), year 4
    let r = await t.put(`${W}/events/by-entry/${ev}`, { startDate: { calendarId: calId, eraId: cal.eras[0].id, precision: 'exact', year: 4, month: 2, day: 31 } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const def = (over = {}) => ({ name: cal.name, description: '', epoch: cal.epoch, months: cal.months, weekdays: cal.weekdays, eras: cal.eras, rules: cal.rules, ...over });

    // removing the leap rule makes day 31 invalid
    r = await t.put(`${W}/calendars/${calId}`, def({ rules: [] }));
    assert.equal(r.status, 409);
    assert.equal(r.data.error.details.total, 1);
    assert.equal(r.data.error.details.examples[0].day, 31);
    // dry-run reports the same without writing
    r = await t.post(`${W}/calendars/${calId}/check`, def({ rules: [] }));
    assert.equal(r.data.ok, false);
    // shrinking the month length is refused too
    r = await t.put(`${W}/calendars/${calId}`, def({ months: cal.months.map((m, i) => (i === 1 ? { ...m, days: 20 } : m)), rules: [] }));
    assert.equal(r.status, 409);
    // removing the era that the date uses is refused
    r = await t.put(`${W}/calendars/${calId}`, def({ eras: [cal.eras[1]] }));
    assert.equal(r.status, 409);
    // reordering months is refused once dates exist
    r = await t.put(`${W}/calendars/${calId}`, def({ months: [cal.months[1], cal.months[0], cal.months[2]] }));
    assert.equal(r.status, 409);
    assert.match(r.data.error.message, /reordered/);
    // harmless edit: rename + append a month works
    r = await t.put(`${W}/calendars/${calId}`, def({ name: 'Ash 2', months: [...cal.months, { name: 'Lastgleam', days: 5, intercalary: true }] }));
    assert.equal(r.status, 200);
    assert.equal(r.data.calendar.months.length, 4);
    // the stored date is untouched
    assert.equal((await t.get(`${W}/events/by-entry/${ev}`)).data.startDate.display, '31 Frostfall 4 AA');

    // delete: needs confirm because a date exists; cannot delete the last calendar
    r = await t.del(`${W}/calendars/${calId}`);
    assert.equal(r.status, 409); assert.equal(r.data.error.details.needsConfirm, true);
    r = await t.del(`${W}/calendars/${calId}`, { confirm: true });
    assert.equal(r.status, 200); assert.equal(r.data.removedDates, 1);
    assert.equal((await t.get(`${W}/events/by-entry/${ev}`)).data.startDate, null, 'date removed with its calendar');
    const only = (await t.get(`${W}/calendars`)).data;
    assert.equal(only.items.length, 1);
    assert.equal((await t.del(`${W}/calendars/${only.items[0].id}`, { confirm: true })).status, 409, 'last calendar cannot be deleted');

    // default + duplicate
    const dup = (await t.post(`${W}/calendars/${only.items[0].id}/duplicate`, {})).data;
    assert.equal(dup.calendar.name, 'Gregorian (copy)'); assert.equal(dup.calendar.rules.length, 1);
    assert.equal(dup.calendar.rules[0].monthId, dup.calendar.months[1].id, 'leap rule points at the copy\'s own February');
    await t.post(`${W}/calendars/${dup.id}/default`, {});
    assert.equal((await t.get(`${W}/calendars`)).data.defaultCalendarId, dup.id);
    await t.del(`${W}/calendars/${dup.id}`, {});
    assert.notEqual((await t.get(`${W}/calendars`)).data.defaultCalendarId, dup.id, 'default falls back when the default calendar is deleted');
  } finally { await t.close(); }
});
