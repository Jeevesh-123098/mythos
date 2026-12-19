import { h, clear, debounce } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { invalidateCalendars } from '../lib/dateEditor.js';

let keySeq = 0;
const newKey = () => `k${++keySeq}`;

/** Convert a saved engine-shaped calendar into an editable draft (rules point at months by local key). */
function toDraft(cal) {
  const months = cal.months.map((m) => ({ ...m, _k: newKey() }));
  return {
    id: cal.id, name: cal.name, description: cal.description || '', isStandard: cal.isStandard, epoch: { weekdayOffset: cal.epoch?.weekdayOffset ?? 0 },
    months, weekdays: cal.weekdays.map((w) => ({ ...w })), eras: cal.eras.map((e) => ({ ...e })),
    rules: cal.rules.map((r) => ({ ...r, monthKey: months.find((m) => m.id === r.monthId)?._k ?? months[0]?._k })),
  };
}
function toPayload(d) {
  return {
    name: d.name, description: d.description, epoch: { weekdayOffset: Number(d.epoch.weekdayOffset) || 0 },
    months: d.months.map((m) => ({ id: m.id, name: m.name, days: Number(m.days), intercalary: !!m.intercalary })),
    weekdays: d.weekdays.map((w) => ({ id: w.id, name: w.name })),
    eras: d.eras.map((e) => ({ id: e.id, name: e.name, abbr: e.abbr, offset: Number(e.offset) || 0, backward: !!e.backward })),
    rules: d.rules.map((r) => ({ id: r.id, every: Number(r.every), offset: Number(r.offset) || 0, exceptEvery: r.exceptEvery === '' ? null : r.exceptEvery, unlessEvery: r.unlessEvery === '' ? null : r.unlessEvery, extraDays: Number(r.extraDays) || 1, monthIndex: d.months.findIndex((m) => m._k === r.monthKey) + 1 })),
  };
}

registerView({
  kind: 'calendars', title: 'Calendars', icon: '📅', singleton: true,
  async mount(el, tab, app) {
    let list = [], defaultId = null, selId = null, draft = null, dirty = false;
    const listEl = h('div', { class: 'stack', style: { width: '230px', flex: 'none' } });
    const editEl = h('div', { class: 'grow stack' });
    el.append(h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '20px' } }, listEl, editEl));

    async function reload(keepSel = true) {
      invalidateCalendars(app);
      const data = await app.api.get('/calendars');
      list = data.items; defaultId = data.defaultCalendarId;
      if (!keepSel || !list.some((c) => c.id === selId)) selId = defaultId || list[0]?.id;
      draft = toDraft(list.find((c) => c.id === selId)); dirty = false;
      app.setDirty(tab, false);
      renderList(); renderEditor();
    }

    function renderList() {
      clear(listEl).append(
        h('h2', {}, 'Calendars'),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn primary', onclick: createNew }, '＋ New'),
          h('button', { class: 'btn', onclick: duplicate }, 'Duplicate')),
        ...list.map((c) => h('button', { class: `nav-item ${c.id === selId ? 'active' : ''}`, style: { borderRadius: '6px', border: '1px solid var(--border)' }, onclick: async () => {
          if (dirty && !(await app.confirm({ title: 'Discard changes?', message: 'This calendar has unsaved edits.', confirmLabel: 'Discard', danger: true }))) return;
          selId = c.id; draft = toDraft(c); dirty = false; app.setDirty(tab, false); renderList(); renderEditor();
        } }, h('span', {}, c.name), c.id === defaultId && h('span', { class: 'badge' }, 'default'), c.isStandard && h('span', { class: 'badge' }, 'standard'))),
        h('p', { class: 'muted' }, 'Dates from different calendars are not comparable: Mythos never converts between calendars, so events are ordered only within one calendar.'));
    }

    async function createNew() {
      const v = await app.form({ title: 'New calendar', submitLabel: 'Create', fields: [{ name: 'name', label: 'Name', required: true }] });
      if (!v) return;
      try {
        const r = await app.api.post('/calendars', { name: v.name, months: [{ name: 'First Month', days: 30 }], weekdays: [], eras: [], rules: [] });
        selId = r.id; await reload();
      } catch (e) { app.toast(e.message, 'error'); }
    }
    async function duplicate() {
      try { const r = await app.api.post(`/calendars/${selId}/duplicate`, {}); selId = r.id; await reload(); app.toast('Calendar duplicated', 'ok'); } catch (e) { app.toast(e.message, 'error'); }
    }
    async function remove() {
      try { await app.api.del(`/calendars/${selId}`, {}); selId = null; await reload(false); app.toast('Calendar deleted', 'ok'); return; }
      catch (e) {
        if (e.details?.needsConfirm) {
          if (!(await app.confirm({ title: 'Delete calendar and its dates?', message: e.message, confirmLabel: 'Delete calendar and dates', danger: true }))) return;
          try { await app.api.del(`/calendars/${selId}`, { confirm: true }); selId = null; await reload(false); app.toast('Calendar deleted', 'ok'); } catch (e2) { app.toast(e2.message, 'error'); }
        } else app.toast(e.message, 'error');
      }
    }

    // ---------- live validation against stored dates ----------
    const status = h('div', { role: 'status' });
    const check = debounce(async () => {
      if (!draft) return;
      try {
        const r = await app.api.post(`/calendars/${draft.id}/check`, toPayload(draft));
        clear(status);
        if (!r.ok) status.append(h('div', { class: 'banner error' }, h('div', {}, h('strong', {}, '⚠ ' + (r.problems[0] || 'This change is not allowed')), r.examples?.length ? h('ul', { style: { margin: '4px 0 0' } }, r.examples.map((x) => h('li', {}, `${x.problem} (year ${x.year}${x.month ? `, month ${x.month}` : ''}${x.day ? `, day ${x.day}` : ''})`))) : null)));
        else status.append(h('div', { class: 'muted' }, '✓ Valid. Saving will keep all stored dates intact.'));
        saveBtn.disabled = !r.ok || !dirty;
      } catch (e) { clear(status).append(h('div', { class: 'banner error' }, e.message)); saveBtn.disabled = true; }
    }, 300);
    const touch = () => { dirty = true; app.setDirty(tab, true); saveBtn.disabled = true; check(); renderPreviewSoon(); };

    const saveBtn = h('button', { class: 'btn primary', disabled: true, onclick: async () => {
      saveBtn.disabled = true;
      try { await app.api.put(`/calendars/${draft.id}`, toPayload(draft)); app.toast('Calendar saved', 'ok'); await reload(); }
      catch (e) { app.toast(e.message, 'error'); saveBtn.disabled = false; }
    } }, 'Save calendar');

    // ---------- small editors ----------
    const num = (obj, key, opts = {}) => h('input', { type: 'number', step: 1, min: opts.min, value: obj[key] ?? '', style: { width: opts.w || '90px' }, 'aria-label': opts.label, oninput: (e) => { obj[key] = e.target.value === '' ? (opts.nullable ? '' : 0) : Number(e.target.value); touch(); } });
    const text = (obj, key, opts = {}) => h('input', { type: 'text', value: obj[key] ?? '', placeholder: opts.placeholder, 'aria-label': opts.label, style: opts.w ? { width: opts.w } : {}, oninput: (e) => { obj[key] = e.target.value; touch(); } });
    const move = (arr, i, d) => { const j = i + d; if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; touch(); renderEditor(); };
    const rowBtns = (arr, i, label, onRemove) => [
      h('button', { class: 'btn icon ghost', 'aria-label': `Move ${label} up`, disabled: i === 0, onclick: () => move(arr, i, -1) }, '↑'),
      h('button', { class: 'btn icon ghost', 'aria-label': `Move ${label} down`, disabled: i === arr.length - 1, onclick: () => move(arr, i, 1) }, '↓'),
      h('button', { class: 'btn icon ghost', 'aria-label': `Remove ${label}`, onclick: onRemove || (() => { arr.splice(i, 1); touch(); renderEditor(); }) }, '✕')];

    function renderEditor() {
      clear(editEl);
      if (!draft) return;
      const d = draft, yearDays = d.months.reduce((s, m) => s + (Number(m.days) || 0), 0);
      editEl.append(
        h('div', { class: 'row spread wrap' }, h('h2', {}, d.name),
          h('div', { class: 'row wrap' },
            selId !== defaultId && h('button', { class: 'btn', onclick: async () => { await app.api.post(`/calendars/${selId}/default`, {}); await reload(); app.toast('Default calendar updated', 'ok'); } }, 'Make default'),
            h('button', { class: 'btn danger', onclick: remove }, 'Delete'), saveBtn)),
        status,
        h('div', { class: 'card stack' },
          h('label', { class: 'field' }, h('span', {}, 'Name'), text(d, 'name', { label: 'Calendar name' })),
          h('label', { class: 'field' }, h('span', {}, 'Description'), h('textarea', { rows: 2, oninput: (e) => { d.description = e.target.value; touch(); } }, d.description)),
          h('label', { class: 'field' }, h('span', {}, 'Weekday of the first day of year 0 (0 = first weekday)'), num(d.epoch, 'weekdayOffset', { label: 'Weekday offset' }))),

        h('div', { class: 'card stack' }, h('div', { class: 'row spread' }, h('h3', {}, `Months (${d.months.length}, ${yearDays} days in a normal year)`), h('button', { class: 'btn', onclick: () => { d.months.push({ _k: newKey(), id: null, name: `Month ${d.months.length + 1}`, days: 30, intercalary: false }); touch(); renderEditor(); } }, '＋ Add month')),
          h('p', { class: 'muted', style: { margin: 0 } }, 'Intercalary months are days outside the weekday cycle (festival days). Once dates exist, months can be renamed, resized or added at the end, but not reordered.'),
          ...d.months.map((m, i) => h('div', { class: 'row wrap' }, h('span', { class: 'muted', style: { width: '24px' } }, i + 1), text(m, 'name', { label: `Month ${i + 1} name`, w: '180px' }), num(m, 'days', { min: 1, label: `${m.name} days`, w: '80px' }), h('span', { class: 'muted' }, 'days'),
            h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: m.intercalary, onchange: (e) => { m.intercalary = e.target.checked; touch(); } }), 'intercalary'),
            ...rowBtns(d.months, i, m.name || `month ${i + 1}`, () => { const k = m._k; d.months.splice(i, 1); d.rules = d.rules.filter((r) => r.monthKey !== k); touch(); renderEditor(); })))),

        h('div', { class: 'card stack' }, h('div', { class: 'row spread' }, h('h3', {}, `Weekdays (${d.weekdays.length})`), h('button', { class: 'btn', onclick: () => { d.weekdays.push({ id: null, name: `Day ${d.weekdays.length + 1}` }); touch(); renderEditor(); } }, '＋ Add weekday')),
          ...d.weekdays.map((w, i) => h('div', { class: 'row' }, text(w, 'name', { label: `Weekday ${i + 1} name`, w: '200px' }), ...rowBtns(d.weekdays, i, w.name || `weekday ${i + 1}`)))),

        h('div', { class: 'card stack' }, h('div', { class: 'row spread' }, h('h3', {}, 'Eras'), h('button', { class: 'btn', onclick: () => { d.eras.push({ id: null, name: 'New Era', abbr: 'NE', offset: 0, backward: false }); touch(); renderEditor(); } }, '＋ Add era')),
          h('p', { class: 'muted', style: { margin: 0 } }, 'Forward era: absolute year = offset + year. Counting-backward era: absolute year = offset − year (like BCE). Year 0 of a forward era with offset 0 is absolute year 0.'),
          ...d.eras.map((e, i) => h('div', { class: 'row wrap' }, text(e, 'name', { label: `Era ${i + 1} name`, w: '170px' }), text(e, 'abbr', { label: 'Abbreviation', placeholder: 'abbr', w: '70px' }), h('span', { class: 'muted' }, 'offset'), num(e, 'offset', { label: `${e.name} offset`, w: '90px' }),
            h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: e.backward, onchange: (ev) => { e.backward = ev.target.checked; touch(); } }), 'counts backward'), ...rowBtns(d.eras, i, e.name || `era ${i + 1}`)))),

        h('div', { class: 'card stack' }, h('div', { class: 'row spread' }, h('h3', {}, 'Leap rules'), h('button', { class: 'btn', onclick: () => { d.rules.push({ id: null, every: 4, offset: 0, exceptEvery: '', unlessEvery: '', extraDays: 1, monthKey: d.months[0]?._k }); touch(); renderEditor(); } }, '＋ Add leap rule')),
          h('p', { class: 'muted', style: { margin: 0 } }, 'A year is a leap year when it is divisible by “every”, except years divisible by “except every”, unless also divisible by “unless every”. (Gregorian: 4 / 100 / 400.)'),
          ...d.rules.map((r, i) => h('div', { class: 'row wrap' }, h('span', {}, 'Every'), num(r, 'every', { min: 1, w: '70px', label: 'Every N years' }), h('span', {}, 'years, except every'), num(r, 'exceptEvery', { nullable: true, w: '70px', label: 'Except every' }), h('span', {}, 'unless every'), num(r, 'unlessEvery', { nullable: true, w: '70px', label: 'Unless every' }),
            h('span', {}, '→ add'), num(r, 'extraDays', { min: 1, w: '60px', label: 'Extra days' }), h('span', {}, 'day(s) to'),
            h('select', { 'aria-label': 'Month receiving the extra days', onchange: (e) => { r.monthKey = e.target.value; touch(); } }, d.months.map((m) => h('option', { value: m._k, selected: m._k === r.monthKey }, m.name))),
            h('button', { class: 'btn icon ghost', 'aria-label': 'Remove leap rule', onclick: () => { d.rules.splice(i, 1); touch(); renderEditor(); } }, '✕'))),
          !d.rules.length && h('div', { class: 'muted' }, 'No leap rules: every year has the same length.')),
        previewCard());
      check();
      renderPreviewSoon();
    }

    // ---------- preview month grid + era conversion (uses the SAVED calendar; save to preview edits) ----------
    const previewState = { year: 1, month: 1, eraId: '', convYear: 1, convEra: '' };
    const gridEl = h('div'), convEl = h('div', { class: 'stack' });
    function previewCard() {
      const saved = list.find((c) => c.id === selId);
      const eraOpts = [h('option', { value: '' }, '(absolute year)'), ...saved.eras.map((e) => h('option', { value: e.id, selected: previewState.eraId === e.id }, e.name))];
      return h('div', { class: 'card stack' }, h('h3', {}, 'Preview (saved version)'),
        h('div', { class: 'row wrap' },
          h('select', { 'aria-label': 'Preview month', onchange: (e) => { previewState.month = Number(e.target.value); renderPreview(); } }, saved.months.map((m, i) => h('option', { value: i + 1, selected: previewState.month === i + 1 }, m.name))),
          h('select', { 'aria-label': 'Preview era', onchange: (e) => { previewState.eraId = e.target.value; renderPreview(); } }, eraOpts),
          h('input', { type: 'number', step: 1, value: previewState.year, 'aria-label': 'Preview year', style: { width: '90px' }, oninput: (e) => { previewState.year = Number(e.target.value); renderPreviewSoon(); } })),
        gridEl,
        h('h4', { style: { margin: '10px 0 0' } }, 'Year conversion within this calendar'),
        h('div', { class: 'row wrap' },
          h('select', { 'aria-label': 'Conversion era', onchange: (e) => { previewState.convEra = e.target.value; renderConv(); } }, [h('option', { value: '' }, '(absolute year)'), ...saved.eras.map((e) => h('option', { value: e.id }, e.name))]),
          h('input', { type: 'number', step: 1, value: previewState.convYear, 'aria-label': 'Year to convert', style: { width: '100px' }, oninput: (e) => { previewState.convYear = Number(e.target.value); renderConvSoon(); } })),
        convEl);
    }
    async function renderPreview() {
      try {
        const g = await app.api.get(`/calendars/${selId}/month${app.api.qs({ year: previewState.year, month: previewState.month, eraId: previewState.eraId })}`);
        clear(gridEl).append(
          h('div', { class: 'muted' }, `${g.monthName} · ${g.length} days${g.isLeap ? ' · leap year' : ''}${g.intercalary ? ' · intercalary (no weekdays)' : ''} · year has ${g.yearLength} days`),
          h('table', { class: 'data', style: { maxWidth: '640px' } },
            g.weekdays.length ? h('thead', {}, h('tr', {}, g.weekdays.map((w) => h('th', {}, w)))) : null,
            h('tbody', {}, g.weeks.map((w) => h('tr', {}, Array.from({ length: g.weekdayCount }, (_, i) => h('td', { style: { textAlign: 'center' } }, w[i]?.day ?? '')))))));
      } catch (e) { clear(gridEl).append(h('div', { class: 'banner error' }, e.message)); }
    }
    async function renderConv() {
      try {
        const r = await app.api.get(`/calendars/${selId}/years${app.api.qs(previewState.convEra ? { eraId: previewState.convEra, year: previewState.convYear } : { absYear: previewState.convYear })}`);
        clear(convEl).append(h('div', {}, `Absolute year ${r.absYear} · ${r.yearLength} days${r.isLeap ? ' (leap)' : ''}${r.firstWeekday ? ` · begins on ${r.firstWeekday}` : ''}`),
          h('ul', { style: { margin: 0 } }, r.equivalents.map((q) => h('li', {}, `${q.year} ${q.abbr || q.name}${q.year < 1 ? ' (before year 1 of this era)' : ''}`))));
      } catch (e) { clear(convEl).append(h('div', { class: 'muted' }, e.message)); }
    }
    const renderPreviewSoon = debounce(() => { if (selId) { renderPreview(); renderConv(); } }, 250);
    const renderConvSoon = debounce(renderConv, 250);

    await reload(false);
    return { isDirty: () => dirty, status: () => (dirty ? 'dirty' : 'saved'), onShow: () => {} };
  },
});
