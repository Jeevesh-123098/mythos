import { h, clear } from './dom.js';

/**
 * Fictional-date editor widget (used by events, family, dynasties, succession, custom fields).
 *
 *   const ed = await dateEditor({ app, value })       // value = saved date object or null
 *   container.append(ed.el);  ed.getValue() -> {calendarId, eraId, year, month, day, precision, approximationText} | null
 *
 * It keeps the calendar identity and precision explicit: an "exact" date needs year+month+day, a "year" date only
 * a year, "approximate" accepts free text, "unknown" has no numbers. Empty (precision "none") returns null.
 * Calendars come from GET /calendars -> { items:[engine-shaped calendars], defaultCalendarId }.
 */
let calCache = new WeakMap();
export async function loadCalendars(app, force = false) {
  if (!force && calCache.has(app.api)) return calCache.get(app.api);
  const data = await app.api.get('/calendars');
  calCache.set(app.api, data);
  return data;
}
export function invalidateCalendars(app) { calCache.delete(app.api); }

export async function dateEditor({ app, value = null, allowEmpty = true, label }) {
  const { items: calendars, defaultCalendarId } = await loadCalendars(app);
  const calOf = (id) => calendars.find((c) => c.id === id) || calendars[0];
  const initial = value || { calendarId: defaultCalendarId || calendars[0]?.id, precision: allowEmpty ? 'none' : 'exact' };
  const st = { ...initial, precision: value ? value.precision : initial.precision };

  const calSel = h('select', { 'aria-label': 'Calendar' }, calendars.map((c) => h('option', { value: c.id, selected: c.id === st.calendarId }, c.name)));
  const precSel = h('select', { 'aria-label': 'Date precision' },
    allowEmpty && h('option', { value: 'none' }, '— no date —'),
    [['exact', 'Exact day'], ['month', 'Month and year'], ['year', 'Year only'], ['approximate', 'Approximate'], ['unknown', 'Unknown']].map(([v, l]) => h('option', { value: v, selected: st.precision === v }, l)));
  const eraSel = h('select', { 'aria-label': 'Era' });
  const monthSel = h('select', { 'aria-label': 'Month' });
  const year = h('input', { type: 'number', step: 1, placeholder: 'Year', 'aria-label': 'Year', value: st.year ?? '', style: { width: '90px' } });
  const day = h('input', { type: 'number', step: 1, min: 1, placeholder: 'Day', 'aria-label': 'Day', value: st.day ?? '', style: { width: '70px' } });
  const approx = h('input', { type: 'text', placeholder: 'e.g. "late in the reign of Aldric"', 'aria-label': 'Approximation note', value: st.approximationText || '' });
  const preview = h('div', { class: 'muted' });
  const row = h('div', { class: 'row wrap' });

  function refill() {
    const cal = calOf(calSel.value);
    clear(eraSel).append(h('option', { value: '' }, '(no era)'), ...cal.eras.map((e) => h('option', { value: e.id, selected: e.id === st.eraId }, e.name)));
    clear(monthSel).append(...cal.months.map((m, i) => h('option', { value: i + 1, selected: st.month === i + 1 }, m.name + (m.intercalary ? ' (intercalary)' : ''))));
    layout();
  }
  function layout() {
    const p = precSel.value, cal = calOf(calSel.value);
    clear(row);
    if (p === 'none') { row.append(calSel, precSel); preview.textContent = ''; return; }
    row.append(calSel, precSel);
    if (p !== 'unknown') {
      if (cal.eras.length) row.append(eraSel);
      if (['exact', 'month', 'approximate'].includes(p)) row.append(monthSel);
      if (['exact', 'approximate'].includes(p)) row.append(day);
      row.append(year);
      if (p === 'approximate') { monthSel.insertAdjacentHTML('afterbegin', ''); }
    }
    if (p === 'approximate' || p === 'unknown') row.append(approx);
    update();
  }
  async function update() {
    const v = ed.getValue();
    if (!v) { preview.textContent = ''; return; }
    try { const r = await app.api.post('/calendars/format', v); preview.textContent = r.display; preview.style.color = ''; }
    catch (e) { preview.textContent = e.message; preview.style.color = 'var(--danger)'; }
  }
  const ed = {
    el: h('div', { class: 'stack', style: { gap: '4px' } }, label && h('span', { class: 'muted' }, label), row, preview),
    getValue() {
      const p = precSel.value;
      if (p === 'none') return null;
      const n = (x) => (x.value === '' ? null : Number(x.value));
      const v = { calendarId: calSel.value, precision: p, eraId: eraSel.value || null, year: null, month: null, day: null, approximationText: approx.value.trim() };
      if (p !== 'unknown') { v.year = n(year); if (['exact', 'month', 'approximate'].includes(p)) v.month = monthSel.value ? Number(monthSel.value) : null; if (['exact', 'approximate'].includes(p)) v.day = n(day); }
      if (p === 'approximate' && !monthSel.isConnected) v.month = null;
      return v;
    },
    /** Returns an error string if required parts are missing (server validates calendar-specific rules). */
    problem() {
      const v = ed.getValue(); if (!v) return null;
      if (v.precision !== 'unknown' && v.year == null) return 'Enter a year';
      if (v.precision === 'exact' && (v.month == null || v.day == null)) return 'Enter a day and month';
      return null;
    },
  };
  for (const el of [calSel, eraSel, monthSel, year, day, approx]) el.addEventListener('input', () => { if (el === calSel) { st.eraId = null; st.month = null; refill(); } else update(); });
  precSel.addEventListener('change', () => { layout(); });
  refill();
  return ed;
}
