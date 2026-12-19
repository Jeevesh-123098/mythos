/**
 * Fictional calendar engine (pure domain logic - no DB, no UI, no JS Date).
 *
 * Calendar shape:
 *  { id, name, months:[{id,name,days,intercalary}], weekdays:[{id,name}],
 *    eras:[{id,name,abbr,offset,backward}], rules:[{type:'leap',every,offset,exceptEvery,unlessEvery,monthId,extraDays}],
 *    epoch:{weekdayOffset} }
 *
 * Date shape (what we persist in CalendarDates):
 *  { calendarId, eraId, year, month, day, precision, approximationText }
 *  precision: exact | month | year | approximate | unknown. `year` is the ERA year when eraId is set.
 *  Absolute year: forward era = offset + year, backward era = offset - year; no era = year itself.
 *
 * Dates of different calendars are never compared (compareDates returns null) unless a conversion exists.
 */
export const PRECISIONS = ['exact', 'month', 'year', 'approximate', 'unknown'];

const floorDiv = (a, b) => Math.floor(a / b);
const mod = (a, b) => ((a % b) + b) % b;
const gcd = (a, b) => (b === 0 ? Math.abs(a) : gcd(b, a % b));
const lcm = (a, b) => Math.abs(a * b) / gcd(a, b);

/** Number of integers k in [0, y) (signed for negative y) with (k - off) divisible by n. */
function countMultiples(y, n, off) {
  const N = (v) => floorDiv(v - 1 - off, n);
  return N(y) - N(0);
}

/** Number of leap years of one rule in [0, y) (signed). Leap = every && !(exceptEvery && !unlessEvery). */
export function leapCount(rule, y) {
  const every = rule.every, off = rule.offset || 0;
  if (!every || every < 1) return 0;
  let total = countMultiples(y, every, off);
  if (rule.exceptEvery) {
    const lAB = lcm(every, rule.exceptEvery);
    total -= countMultiples(y, lAB, off);
    if (rule.unlessEvery) total += countMultiples(y, lcm(lAB, rule.unlessEvery), off);
  }
  return total;
}

export function isLeapRuleYear(rule, y) {
  const every = rule.every, off = rule.offset || 0;
  if (!every || every < 1) return false;
  const divides = (n) => mod(y - off, n) === 0;
  if (!divides(every)) return false;
  if (rule.exceptEvery && divides(rule.exceptEvery)) return !!(rule.unlessEvery && divides(rule.unlessEvery));
  return true;
}

const leapRules = (cal) => (cal.rules || []).filter((r) => r.type === 'leap' && r.extraDays);

export function monthLength(cal, absYear, monthIndex) {
  const m = cal.months[monthIndex - 1];
  if (!m) throw new RangeError(`Month ${monthIndex} does not exist in ${cal.name}`);
  let d = m.days;
  for (const r of leapRules(cal)) if (r.monthId === m.id && isLeapRuleYear(r, absYear)) d += r.extraDays;
  return d;
}
export const yearLength = (cal, absYear) => cal.months.reduce((s, _m, i) => s + monthLength(cal, absYear, i + 1), 0);
export const isLeapYear = (cal, absYear) => leapRules(cal).some((r) => isLeapRuleYear(r, absYear));

const baseYear = (cal) => cal.months.reduce((s, m) => s + m.days, 0);
const baseNonInter = (cal) => cal.months.reduce((s, m) => s + (m.intercalary ? 0 : m.days), 0);

/** Days from the start of year 0 to the start of absYear (negative for years before 0). */
export function daysBeforeYear(cal, absYear) {
  let n = baseYear(cal) * absYear;
  for (const r of leapRules(cal)) n += r.extraDays * leapCount(r, absYear);
  return n;
}
function nonInterBeforeYear(cal, absYear) {
  let n = baseNonInter(cal) * absYear;
  for (const r of leapRules(cal)) {
    const m = cal.months.find((x) => x.id === r.monthId);
    if (m && !m.intercalary) n += r.extraDays * leapCount(r, absYear);
  }
  return n;
}

/** Day number (0 = first day of year 0) for an absolute-year date. */
export function toAbsoluteDay(cal, absYear, month, day) {
  let n = daysBeforeYear(cal, absYear);
  for (let i = 1; i < month; i++) n += monthLength(cal, absYear, i);
  return n + (day - 1);
}

export function fromAbsoluteDay(cal, n) {
  const avg = (yearLength(cal, 0) + yearLength(cal, 1)) / 2 || baseYear(cal);
  let y = Math.floor(n / avg);
  while (daysBeforeYear(cal, y) > n) y--;
  while (daysBeforeYear(cal, y + 1) <= n) y++;
  let rem = n - daysBeforeYear(cal, y);
  for (let i = 1; i <= cal.months.length; i++) {
    const len = monthLength(cal, y, i);
    if (rem < len) return { absYear: y, month: i, day: rem + 1 };
    rem -= len;
  }
  throw new Error('unreachable');
}

/** Weekday index (0-based) or null for intercalary days / calendars without weekdays. */
export function weekdayIndex(cal, absYear, month, day) {
  const W = (cal.weekdays || []).length;
  const m = cal.months[month - 1];
  if (!W || !m || m.intercalary) return null;
  let n = nonInterBeforeYear(cal, absYear);
  for (let i = 1; i < month; i++) if (!cal.months[i - 1].intercalary) n += monthLength(cal, absYear, i);
  n += day - 1;
  return mod(n + (cal.epoch?.weekdayOffset || 0), W);
}

// ---- eras ----
export function eraById(cal, eraId) { return (cal.eras || []).find((e) => e.id === eraId); }
export function toAbsoluteYear(cal, eraId, year) {
  if (!eraId) return year;
  const e = eraById(cal, eraId);
  if (!e) throw new RangeError('Unknown era');
  return e.backward ? e.offset - year : e.offset + year;
}
export function fromAbsoluteYear(cal, eraId, absYear) {
  if (!eraId) return absYear;
  const e = eraById(cal, eraId);
  return e.backward ? e.offset - absYear : absYear - e.offset;
}

// ---- dates ----
/** Returns a list of problems (empty = valid). Never throws for user data. */
export function validateDate(cal, d) {
  const errs = [];
  if (!PRECISIONS.includes(d.precision)) return ['Unknown date precision'];
  if (d.eraId && !eraById(cal, d.eraId)) errs.push('Era does not belong to this calendar');
  const need = { exact: ['year', 'month', 'day'], month: ['year', 'month'], year: ['year'], approximate: ['year'], unknown: [] }[d.precision];
  for (const k of need) if (!Number.isInteger(d[k])) errs.push(`A ${k} is required for ${d.precision} dates`);
  if (d.precision === 'unknown' && (d.year != null || d.month != null || d.day != null)) errs.push('An unknown date cannot have year, month or day');
  if (errs.length) return errs;
  if (d.month != null) {
    if (d.month < 1 || d.month > cal.months.length) errs.push(`Month must be between 1 and ${cal.months.length}`);
    else if (d.day != null && d.year != null) {
      const len = monthLength(cal, toAbsoluteYear(cal, d.eraId || null, d.year), d.month);
      if (d.day < 1 || d.day > len) errs.push(`${cal.months[d.month - 1].name} has ${len} days in that year`);
    }
  } else if (d.day != null) errs.push('A day needs a month');
  return errs;
}

/** Earliest/latest absolute day the date could mean (for ordering and timeline bars). null if unknown. */
export function dateRange(cal, d) {
  if (d.precision === 'unknown' || d.year == null) return null;
  const y = toAbsoluteYear(cal, d.eraId || null, d.year);
  if (d.month != null && d.day != null) { const n = toAbsoluteDay(cal, y, d.month, d.day); return { start: n, end: n }; }
  if (d.month != null) return { start: toAbsoluteDay(cal, y, d.month, 1), end: toAbsoluteDay(cal, y, d.month, monthLength(cal, y, d.month)) };
  return { start: daysBeforeYear(cal, y), end: daysBeforeYear(cal, y + 1) - 1 };
}
export const sortKey = (cal, d) => dateRange(cal, d)?.start ?? null;

/** Compare two dates of the SAME calendar by earliest possible day. Different calendars -> null (no implicit conversion). */
export function compareDates(cal, a, b) {
  if (a.calendarId !== b.calendarId) return null;
  const ka = sortKey(cal, a), kb = sortKey(cal, b);
  if (ka == null || kb == null) return null;
  return ka === kb ? 0 : ka < kb ? -1 : 1;
}

/** Human-readable text that never invents precision. */
export function formatDate(cal, d) {
  if (!d || d.precision === 'unknown') return d?.approximationText ? `Unknown date (${d.approximationText})` : 'Unknown date';
  const era = d.eraId ? eraById(cal, d.eraId) : null;
  const eraTxt = era ? ` ${era.abbr || era.name}` : '';
  const mName = d.month != null ? cal.months[d.month - 1]?.name ?? `month ${d.month}` : null;
  let core;
  if (d.precision === 'exact') core = `${d.day} ${mName} ${d.year}`;
  else if (d.precision === 'month') core = `${mName} ${d.year}`;
  else if (d.precision === 'year') core = `${d.year}`;
  else core = [d.day, mName, d.year].filter((x) => x != null).join(' ');
  core += eraTxt;
  if (d.precision === 'approximate') return `c. ${core}${d.approximationText ? ` (${d.approximationText})` : ''}`;
  return core;
}

/** Build a month grid for a calendar view: weeks of {day, weekday} cells (null = padding). */
export function monthGrid(cal, absYear, month) {
  const W = (cal.weekdays || []).length || 7;
  const len = monthLength(cal, absYear, month);
  const inter = cal.months[month - 1].intercalary;
  const first = inter ? 0 : weekdayIndex(cal, absYear, month, 1) ?? 0;
  const cells = [];
  for (let i = 0; i < first; i++) cells.push(null);
  for (let d = 1; d <= len; d++) cells.push({ day: d, weekday: inter ? null : weekdayIndex(cal, absYear, month, d) });
  const weeks = [];
  for (let i = 0; i < cells.length; i += W) weeks.push(cells.slice(i, i + W));
  return { weekCount: weeks.length, weekdayCount: W, weeks };
}

/** Normalise a calendar row set (as loaded from the DB) into the engine's shape. */
export function buildCalendar({ calendar, months, weekdays, eras, rules }) {
  const epoch = safeJson(calendar.EpochDefinition, {});
  return {
    id: calendar.CalendarId,
    name: calendar.Name,
    description: calendar.Description,
    isStandard: !!calendar.IsStandard,
    epoch,
    months: [...months].sort((a, b) => a.SortOrder - b.SortOrder).map((m) => ({ id: m.MonthId, name: m.Name, days: m.DefaultDayCount, intercalary: !!m.IsIntercalary })),
    weekdays: [...weekdays].sort((a, b) => a.SortOrder - b.SortOrder).map((w) => ({ id: w.WeekdayId, name: w.Name })),
    eras: [...eras].sort((a, b) => a.SortOrder - b.SortOrder).map((e) => ({ id: e.EraId, name: e.Name, abbr: e.Abbreviation, offset: e.YearOffset, backward: !!e.CountsBackward })),
    rules: rules.map((r) => ({ id: r.RuleId, type: r.RuleType, ...safeJson(r.RuleDefinitionJson, {}) })),
  };
}
function safeJson(s, fallback) { try { return JSON.parse(s); } catch { return fallback; } }
