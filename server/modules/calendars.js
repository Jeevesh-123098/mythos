import { newId, nowIso } from '../core/ids.js';
import { badRequest, notFound, conflict, unprocessable } from '../core/errors.js';
import { normalizeDateInput } from '../infrastructure/dates.js';
import {
  validateDate, formatDate, dateRange, monthGrid, monthLength, yearLength, isLeapYear,
  toAbsoluteYear, fromAbsoluteYear, weekdayIndex,
} from '../domain/calendar.js';

export const name = 'calendars';

const calIds = (db) => db.all('SELECT CalendarId FROM Calendars ORDER BY IsStandard DESC, Name COLLATE NOCASE').map((r) => r.CalendarId);

/** Validates and normalises a calendar definition payload. Returns an engine-shaped object (ids may be null for new rows). */
function normalizeDefinition(b) {
  const nm = String(b.name ?? '').trim();
  if (!nm) throw badRequest('A calendar name is required');
  if (nm.length > 120) throw badRequest('Calendar name is too long');
  const months = (b.months || []).map((m, i) => {
    const days = Number(m.days);
    if (!String(m.name ?? '').trim()) throw badRequest(`Month ${i + 1} needs a name`);
    if (!Number.isInteger(days) || days < 1 || days > 1000) throw badRequest(`${m.name}: days must be a whole number from 1 to 1000`);
    return { id: m.id || null, name: String(m.name).trim(), days, intercalary: !!m.intercalary };
  });
  if (!months.length) throw badRequest('A calendar needs at least one month');
  const weekdays = (b.weekdays || []).map((w, i) => {
    if (!String(w.name ?? '').trim()) throw badRequest(`Weekday ${i + 1} needs a name`);
    return { id: w.id || null, name: String(w.name).trim() };
  });
  const eras = (b.eras || []).map((e, i) => {
    if (!String(e.name ?? '').trim()) throw badRequest(`Era ${i + 1} needs a name`);
    const offset = Number(e.offset ?? 0);
    if (!Number.isInteger(offset)) throw badRequest(`${e.name}: offset must be a whole number`);
    return { id: e.id || null, name: String(e.name).trim(), abbr: String(e.abbr ?? '').trim(), offset, backward: !!e.backward };
  });
  const rules = (b.rules || []).map((r, i) => {
    const every = Number(r.every);
    if (!Number.isInteger(every) || every < 1) throw badRequest(`Leap rule ${i + 1}: "every" must be a whole number of at least 1`);
    const extraDays = Number(r.extraDays ?? 1);
    if (!Number.isInteger(extraDays) || extraDays < 1) throw badRequest(`Leap rule ${i + 1}: extra days must be at least 1`);
    const opt = (v) => (v == null || v === '' ? null : Number(v));
    const exceptEvery = opt(r.exceptEvery), unlessEvery = opt(r.unlessEvery);
    if (exceptEvery != null && (!Number.isInteger(exceptEvery) || exceptEvery < 1)) throw badRequest(`Leap rule ${i + 1}: "except every" must be a whole number`);
    if (unlessEvery != null && (!Number.isInteger(unlessEvery) || unlessEvery < 1)) throw badRequest(`Leap rule ${i + 1}: "unless every" must be a whole number`);
    if (unlessEvery != null && exceptEvery == null) throw badRequest(`Leap rule ${i + 1}: "unless every" needs an "except every" value`);
    return { id: r.id || null, type: 'leap', every, offset: Number(r.offset || 0), exceptEvery, unlessEvery, monthId: r.monthId || null, monthIndex: r.monthIndex ?? null, extraDays };
  });
  const weekdayOffset = Number(b.epoch?.weekdayOffset ?? 0);
  if (!Number.isInteger(weekdayOffset)) throw badRequest('Weekday offset must be a whole number');
  return { name: nm, description: String(b.description ?? '').slice(0, 2000), months, weekdays, eras, rules, epoch: { weekdayOffset } };
}

/** Assign ids (keeping existing ones), resolve leap-rule month references, and return the engine-shaped calendar. */
function materialize(def, calId, existingIds) {
  const keep = (x, set) => (x.id && set.has(x.id) ? x.id : newId());
  const months = def.months.map((m) => ({ ...m, id: keep(m, existingIds.months) }));
  const weekdays = def.weekdays.map((w) => ({ ...w, id: keep(w, existingIds.weekdays) }));
  const eras = def.eras.map((e) => ({ ...e, id: keep(e, existingIds.eras) }));
  const rules = def.rules.map((r) => {
    let monthId = r.monthId && months.some((m) => m.id === r.monthId) ? r.monthId : null;
    if (!monthId && r.monthIndex != null) monthId = months[Number(r.monthIndex) - 1]?.id ?? null;
    if (!monthId) throw badRequest('Each leap rule must name the month that receives the extra day(s)');
    return { id: keep(r, existingIds.rules), type: 'leap', every: r.every, offset: r.offset, exceptEvery: r.exceptEvery, unlessEvery: r.unlessEvery, monthId, extraDays: r.extraDays };
  });
  return { id: calId, name: def.name, description: def.description, isStandard: false, epoch: def.epoch, months, weekdays, eras, rules };
}

const existingIdsOf = (db, calId) => ({
  months: new Set(db.all('SELECT MonthId FROM CalendarMonths WHERE CalendarId = ?', calId).map((r) => r.MonthId)),
  weekdays: new Set(db.all('SELECT WeekdayId FROM CalendarWeekdays WHERE CalendarId = ?', calId).map((r) => r.WeekdayId)),
  eras: new Set(db.all('SELECT EraId FROM CalendarEras WHERE CalendarId = ?', calId).map((r) => r.EraId)),
  rules: new Set(db.all('SELECT RuleId FROM CalendarRules WHERE CalendarId = ?', calId).map((r) => r.RuleId)),
});

function writeRows(db, cal) {
  const ids = (sql) => db.all(sql, cal.id).map((r) => Object.values(r)[0]);
  const prune = (table, col, keep, sqlIds) => { for (const id of ids(sqlIds)) if (!keep.includes(id)) db.run(`DELETE FROM ${table} WHERE ${col} = ?`, id); };
  db.run('UPDATE Calendars SET Name = ?, Description = ?, EpochDefinition = ? WHERE CalendarId = ?', cal.name, cal.description, JSON.stringify(cal.epoch), cal.id);
  prune('CalendarMonths', 'MonthId', cal.months.map((m) => m.id), 'SELECT MonthId FROM CalendarMonths WHERE CalendarId = ?');
  prune('CalendarWeekdays', 'WeekdayId', cal.weekdays.map((m) => m.id), 'SELECT WeekdayId FROM CalendarWeekdays WHERE CalendarId = ?');
  prune('CalendarEras', 'EraId', cal.eras.map((m) => m.id), 'SELECT EraId FROM CalendarEras WHERE CalendarId = ?');
  prune('CalendarRules', 'RuleId', cal.rules.map((m) => m.id), 'SELECT RuleId FROM CalendarRules WHERE CalendarId = ?');
  cal.months.forEach((m, i) => db.run(
    `INSERT INTO CalendarMonths (MonthId, CalendarId, Name, SortOrder, DefaultDayCount, IsIntercalary) VALUES (?,?,?,?,?,?)
     ON CONFLICT(MonthId) DO UPDATE SET Name=excluded.Name, SortOrder=excluded.SortOrder, DefaultDayCount=excluded.DefaultDayCount, IsIntercalary=excluded.IsIntercalary`, m.id, cal.id, m.name, i + 1, m.days, m.intercalary));
  cal.weekdays.forEach((w, i) => db.run('INSERT INTO CalendarWeekdays (WeekdayId, CalendarId, Name, SortOrder) VALUES (?,?,?,?) ON CONFLICT(WeekdayId) DO UPDATE SET Name=excluded.Name, SortOrder=excluded.SortOrder', w.id, cal.id, w.name, i + 1));
  cal.eras.forEach((e, i) => db.run(
    `INSERT INTO CalendarEras (EraId, CalendarId, Name, Abbreviation, YearOffset, CountsBackward, SortOrder) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(EraId) DO UPDATE SET Name=excluded.Name, Abbreviation=excluded.Abbreviation, YearOffset=excluded.YearOffset, CountsBackward=excluded.CountsBackward, SortOrder=excluded.SortOrder`, e.id, cal.id, e.name, e.abbr, e.offset, e.backward, i + 1));
  for (const r of cal.rules) {
    const json = JSON.stringify({ every: r.every, offset: r.offset, exceptEvery: r.exceptEvery, unlessEvery: r.unlessEvery, monthId: r.monthId, extraDays: r.extraDays });
    db.run('INSERT INTO CalendarRules (RuleId, CalendarId, RuleType, RuleDefinitionJson) VALUES (?,?,?,?) ON CONFLICT(RuleId) DO UPDATE SET RuleDefinitionJson=excluded.RuleDefinitionJson', r.id, cal.id, 'leap', json);
  }
}

/** Returns problems (with examples) for stored dates that would no longer be valid under the new definition. */
function datesBrokenBy(db, cal, oldMonthIds) {
  const rows = db.all('SELECT * FROM CalendarDates WHERE CalendarId = ?', cal.id);
  const bad = [];
  // Dates store the month as a position, so month order must stay stable once dates exist.
  if (rows.length && oldMonthIds) {
    const n = Math.min(oldMonthIds.length, cal.months.length);
    for (let i = 0; i < n; i++) if (oldMonthIds[i] !== cal.months[i].id) return { total: rows.length, problems: ['Months cannot be reordered or removed from the middle while dates use this calendar. Rename them, change their length, or add new months at the end.'], examples: [] };
  }
  for (const r of rows) {
    const d = { calendarId: r.CalendarId, eraId: r.EraId, year: r.YearValue, month: r.MonthValue, day: r.DayValue, precision: r.Precision };
    const errs = validateDate(cal, d);
    if (errs.length) bad.push({ id: r.CalendarDateId, problem: errs[0], year: r.YearValue, month: r.MonthValue, day: r.DayValue });
  }
  return { total: bad.length, problems: bad.length ? [`${bad.length} stored date(s) would become invalid under this change.`] : [], examples: bad.slice(0, 10) };
}

const usage = (db, calId) => ({
  dates: db.value('SELECT COUNT(*) FROM CalendarDates WHERE CalendarId = ?', calId) || 0,
});

export function register(router) {
  const base = '/api/worlds/:wid';

  router.get(`${base}/calendars`, (ctx) => {
    const w = ctx.world;
    return { items: calIds(w.db).map((id) => w.calendar(id)), defaultCalendarId: w.db.value('SELECT DefaultCalendarId FROM WorldMetadata') };
  });

  // Live validation + display for the date editor. Invalid input => 422 with a readable message.
  router.post(`${base}/calendars/format`, (ctx) => {
    const d = normalizeDateInput(ctx.body || {});
    if (!d.calendarId) throw unprocessable('A calendar is required');
    const cal = ctx.world.calendar(d.calendarId);
    const problems = validateDate(cal, d);
    if (problems.length) throw unprocessable(problems[0], problems);
    const range = dateRange(cal, d);
    return { display: formatDate(cal, d), sortKey: range ? range.start : null, range, problems: [] };
  });

  router.post(`${base}/calendars`, (ctx) => {
    const db = ctx.db, w = ctx.world;
    const def = normalizeDefinition(ctx.body);
    const id = newId();
    db.tx(() => {
      db.run('INSERT INTO Calendars (CalendarId, Name, Description, IsStandard, EpochDefinition) VALUES (?,?,?,0,?)', id, def.name, def.description, JSON.stringify(def.epoch));
      writeRows(db, materialize(def, id, existingIdsOf(db, id)));
      if (!db.value('SELECT DefaultCalendarId FROM WorldMetadata')) db.run('UPDATE WorldMetadata SET DefaultCalendarId = ?', id);
    });
    w.invalidateCalendar(id);
    return { id, calendar: w.calendar(id) };
  });

  router.get(`${base}/calendars/:id`, (ctx) => ({ calendar: ctx.world.calendar(ctx.params.id), usage: usage(ctx.db, ctx.params.id) }));

  router.put(`${base}/calendars/:id`, (ctx) => {
    const db = ctx.db, w = ctx.world, id = ctx.params.id;
    const old = w.calendar(id);
    const def = normalizeDefinition(ctx.body);
    const cal = materialize(def, id, existingIdsOf(db, id));
    const broken = datesBrokenBy(db, cal, old.months.map((m) => m.id));
    if (broken.problems.length) throw conflict(broken.problems[0], broken);
    db.tx(() => writeRows(db, cal));
    w.invalidateCalendar(id);
    return { calendar: w.calendar(id) };
  });

  // Dry run: same checks as PUT, nothing is written. Lets the editor warn before saving.
  router.post(`${base}/calendars/:id/check`, (ctx) => {
    const db = ctx.db, w = ctx.world, id = ctx.params.id;
    const old = w.calendar(id);
    let cal;
    try { cal = materialize(normalizeDefinition(ctx.body), id, existingIdsOf(db, id)); } catch (e) { return { ok: false, problems: [e.message], examples: [], total: 0 }; }
    const broken = datesBrokenBy(db, cal, old.months.map((m) => m.id));
    return { ok: !broken.problems.length, ...broken };
  });

  router.delete(`${base}/calendars/:id`, (ctx) => {
    const db = ctx.db, w = ctx.world, id = ctx.params.id;
    w.calendar(id);
    if (db.value('SELECT COUNT(*) FROM Calendars') <= 1) throw conflict('At least one calendar must remain.');
    const u = usage(db, id);
    if (u.dates && !ctx.body?.confirm) throw conflict(`${u.dates} stored date(s) use this calendar. Deleting it removes those dates from events, relationships and other records.`, { ...u, needsConfirm: true });
    db.tx(() => {
      db.run('DELETE FROM Calendars WHERE CalendarId = ?', id);
      if (db.value('SELECT DefaultCalendarId FROM WorldMetadata') === id || !db.value('SELECT DefaultCalendarId FROM WorldMetadata')) {
        db.run('UPDATE WorldMetadata SET DefaultCalendarId = (SELECT CalendarId FROM Calendars ORDER BY IsStandard DESC, Name LIMIT 1), UpdatedAt = ?', nowIso());
      }
    });
    w.invalidateCalendar(id);
    ctx.app.logger.info('calendar deleted', { world: ctx.params.wid, id, dates: u.dates });
    return { deleted: true, removedDates: u.dates };
  });

  router.post(`${base}/calendars/:id/default`, (ctx) => {
    ctx.world.calendar(ctx.params.id);
    ctx.db.run('UPDATE WorldMetadata SET DefaultCalendarId = ?, UpdatedAt = ?', ctx.params.id, nowIso());
    return { defaultCalendarId: ctx.params.id };
  });

  router.post(`${base}/calendars/:id/duplicate`, (ctx) => {
    const db = ctx.db, w = ctx.world;
    const src = w.calendar(ctx.params.id);
    const def = normalizeDefinition({
      name: ctx.body?.name || `${src.name} (copy)`, description: src.description, epoch: src.epoch,
      months: src.months.map((m) => ({ ...m, id: null })), weekdays: src.weekdays.map((x) => ({ ...x, id: null })), eras: src.eras.map((e) => ({ ...e, id: null })),
      rules: src.rules.map((r) => ({ ...r, id: null, monthId: null, monthIndex: src.months.findIndex((m) => m.id === r.monthId) + 1 })),
    });
    const id = newId();
    db.tx(() => {
      db.run('INSERT INTO Calendars (CalendarId, Name, Description, IsStandard, EpochDefinition) VALUES (?,?,?,0,?)', id, def.name, def.description, JSON.stringify(def.epoch));
      writeRows(db, materialize(def, id, existingIdsOf(db, id)));
    });
    return { id, calendar: w.calendar(id) };
  });

  // Month grid for the preview. `year` is an ERA year when eraId is given, otherwise an absolute year.
  router.get(`${base}/calendars/:id/month`, (ctx) => {
    const cal = ctx.world.calendar(ctx.params.id);
    const year = Number(ctx.query.year ?? 1), month = Number(ctx.query.month ?? 1);
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > cal.months.length) throw badRequest(`Month must be between 1 and ${cal.months.length}`);
    const eraId = ctx.query.eraId || null;
    if (eraId && !cal.eras.some((e) => e.id === eraId)) throw badRequest('That era does not belong to this calendar');
    const abs = toAbsoluteYear(cal, eraId, year);
    const g = monthGrid(cal, abs, month);
    return { calendarId: cal.id, year, eraId, absYear: abs, month, monthName: cal.months[month - 1].name, intercalary: cal.months[month - 1].intercalary, length: monthLength(cal, abs, month), yearLength: yearLength(cal, abs), isLeap: isLeapYear(cal, abs), weekdays: cal.weekdays.map((x) => x.name), ...g };
  });

  // Era <-> absolute-year helper for the "example conversion" panel (same calendar only; no cross-calendar conversion).
  router.get(`${base}/calendars/:id/years`, (ctx) => {
    const cal = ctx.world.calendar(ctx.params.id);
    let abs;
    if (ctx.query.absYear != null && ctx.query.absYear !== '') abs = Number(ctx.query.absYear);
    else abs = toAbsoluteYear(cal, ctx.query.eraId || null, Number(ctx.query.year));
    if (!Number.isInteger(abs)) throw badRequest('Enter a whole number year');
    return {
      absYear: abs, isLeap: isLeapYear(cal, abs), yearLength: yearLength(cal, abs),
      firstWeekday: cal.weekdays.length ? cal.weekdays[weekdayIndex(cal, abs, cal.months.findIndex((m) => !m.intercalary) + 1 || 1, 1) ?? 0]?.name ?? null : null,
      equivalents: cal.eras.map((e) => ({ eraId: e.id, name: e.name, abbr: e.abbr, year: fromAbsoluteYear(cal, e.id, abs) })),
    };
  });
}
