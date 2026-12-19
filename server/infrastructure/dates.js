import { newId } from '../core/ids.js';
import { unprocessable, notFound } from '../core/errors.js';
import { validateDate, formatDate, dateRange } from '../domain/calendar.js';

/**
 * Fictional-date persistence. Every stored date keeps its CalendarId and precision.
 * Input shape: { calendarId, eraId?, year?, month?, day?, precision, approximationText? }
 */
export function normalizeDateInput(input) {
  const n = (v) => (v === '' || v == null ? null : Number(v));
  const d = {
    calendarId: input.calendarId,
    eraId: input.eraId || null,
    year: n(input.year), month: n(input.month), day: n(input.day),
    precision: input.precision || 'exact',
    approximationText: String(input.approximationText || '').trim(),
  };
  // Drop fields finer than the stated precision so we never invent or retain false precision.
  if (d.precision === 'unknown') { d.year = d.month = d.day = null; d.eraId = null; }
  if (d.precision === 'year') { d.month = d.day = null; }
  if (d.precision === 'month') { d.day = null; }
  return d;
}

/** Create/update/delete the date row. Passing null/undefined input deletes any existing row and returns null. */
export function saveDate(world, input, existingId = null) {
  const db = world.db;
  if (!input) { if (existingId) db.run('DELETE FROM CalendarDates WHERE CalendarDateId = ?', existingId); return null; }
  const d = normalizeDateInput(input);
  if (!d.calendarId) throw unprocessable('A calendar is required for dates');
  const cal = world.calendar(d.calendarId);
  const errs = validateDate(cal, d);
  if (errs.length) throw unprocessable(errs[0], errs);
  if (existingId && db.get('SELECT 1 FROM CalendarDates WHERE CalendarDateId = ?', existingId)) {
    db.run('UPDATE CalendarDates SET CalendarId=?, EraId=?, YearValue=?, MonthValue=?, DayValue=?, Precision=?, ApproximationText=? WHERE CalendarDateId=?', d.calendarId, d.eraId, d.year, d.month, d.day, d.precision, d.approximationText, existingId);
    return existingId;
  }
  const id = newId();
  db.run('INSERT INTO CalendarDates (CalendarDateId, CalendarId, EraId, YearValue, MonthValue, DayValue, Precision, ApproximationText) VALUES (?,?,?,?,?,?,?,?)', id, d.calendarId, d.eraId, d.year, d.month, d.day, d.precision, d.approximationText);
  return id;
}

export function rowToDate(world, r) {
  const date = { id: r.CalendarDateId, calendarId: r.CalendarId, eraId: r.EraId, year: r.YearValue, month: r.MonthValue, day: r.DayValue, precision: r.Precision, approximationText: r.ApproximationText };
  const cal = world.calendar(r.CalendarId);
  date.display = formatDate(cal, date);
  const range = dateRange(cal, date);
  date.sortKey = range ? range.start : null;
  date.range = range;
  return date;
}
export function loadDate(world, id) {
  if (!id) return null;
  const r = world.db.get('SELECT * FROM CalendarDates WHERE CalendarDateId = ?', id);
  return r ? rowToDate(world, r) : null;
}
export function requireDate(world, id) {
  const d = loadDate(world, id);
  if (!d) throw notFound('Date');
  return d;
}
export function deleteDate(world, id) { if (id) world.db.run('DELETE FROM CalendarDates WHERE CalendarDateId = ?', id); }
