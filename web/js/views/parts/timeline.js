import { h, clear, debounce } from '../../lib/dom.js';
import { entryPicker } from '../../lib/pickers.js';
import { loadCalendars } from '../../lib/dateEditor.js';

const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of kids.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(c));
  return el;
};

/** Label an absolute year using the calendar's eras (forward eras preferred, largest offset that fits). */
export function yearLabel(cal, abs) {
  const fwd = cal.eras.filter((e) => !e.backward && abs - e.offset >= 1).sort((a, b) => b.offset - a.offset)[0];
  if (fwd) return `${abs - fwd.offset} ${fwd.abbr || fwd.name}`;
  const back = cal.eras.filter((e) => e.backward && e.offset - abs >= 1).sort((a, b) => a.offset - b.offset)[0];
  if (back) return `${back.offset - abs} ${back.abbr || back.name}`;
  return String(abs);
}
const niceStep = (span, target) => { const raw = span / target, p = 10 ** Math.floor(Math.log10(raw)); const f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; };

/**
 * Timeline workspace: SVG with zoom (wheel / buttons) and pan (drag). Bars = ranges, diamonds = single
 * dates (a thin whisker shows year/month uncertainty), dashed outline = approximate. Dates of other calendars and
 * undated events are listed below, never plotted.
 */
export async function mountTimeline(el, app) {
  const { items: calendars, defaultCalendarId } = await loadCalendars(app);
  const f = { calendarId: defaultCalendarId || calendars[0].id, type: '', participant: '' };
  let data = null, view = { min: 0, max: 100 };
  const calSel = h('select', { 'aria-label': 'Calendar', style: { width: 'auto' } }, calendars.map((c) => h('option', { value: c.id, selected: c.id === f.calendarId }, c.name)));
  const typeSel = h('select', { 'aria-label': 'Event type', style: { width: 'auto' } }, h('option', { value: '' }, 'All event types'));
  const picker = entryPicker({ app, types: ['character', 'organization', 'kingdom', 'location'], placeholder: 'Filter by participant…', onSelect: (it) => { f.participant = it?.id || ''; load(); } });
  const stage = h('div', { class: 'canvas-wrap', style: { minHeight: '340px', height: '52vh', flex: 'none', border: '1px solid var(--border)', borderRadius: '8px' } });
  const info = h('div', { class: 'stack' });
  const zoomBy = (k) => { const c = (view.min + view.max) / 2, half = ((view.max - view.min) / 2) * k; view = { min: c - half, max: c + half }; draw(); };
  const fit = () => { if (!data?.bounds) return; const pad = Math.max(1, (data.bounds.maxYear - data.bounds.minYear) * 0.06); view = { min: data.bounds.minYear - pad, max: data.bounds.maxYear + pad }; draw(); };
  el.append(
    h('div', { class: 'toolbar' }, calSel, typeSel, h('div', { style: { minWidth: '220px' } }, picker),
      h('button', { class: 'btn icon', title: 'Zoom in', 'aria-label': 'Zoom in', onclick: () => zoomBy(0.5) }, '＋'),
      h('button', { class: 'btn icon', title: 'Zoom out', 'aria-label': 'Zoom out', onclick: () => zoomBy(2) }, '－'),
      h('button', { class: 'btn', onclick: fit }, 'Fit all'),
      h('span', { class: 'muted' }, 'Scroll to zoom, drag to pan. Click an event to open it.')),
    stage, info);
  calSel.onchange = () => { f.calendarId = calSel.value; load(); };
  typeSel.onchange = () => { f.type = typeSel.value; load(); };

  async function load() {
    try {
      data = await app.api.get(`/timeline${app.api.qs({ calendarId: f.calendarId, types: f.type, participant: f.participant })}`);
    } catch (e) { app.toast(e.message, 'error'); return; }
    if (typeSel.options.length === 1) {
      const evs = (await app.api.get('/events')).eventTypes;
      for (const t of evs) typeSel.append(h('option', { value: t }, t[0].toUpperCase() + t.slice(1)));
      typeSel.value = f.type;
    }
    fit();
    renderInfo();
  }

  function layoutLanes(entries, xOf, charW = 6.5) {
    const lanes = [];
    for (const it of entries) {
      const x1 = xOf(it.startYear), x2 = Math.max(xOf(it.endYear), x1 + 12);
      const textEnd = x1 + 14 + it.title.length * charW;
      const right = it.isRange ? Math.max(x2, textEnd) : textEnd;
      let i = lanes.findIndex((end) => end + 6 < x1);
      if (i < 0) { i = lanes.length; lanes.push(0); }
      lanes[i] = right;
      it._lane = i; it._x1 = x1; it._x2 = x2;
    }
    return lanes.length;
  }

  function draw() {
    clear(stage);
    if (!data) return;
    const W = stage.clientWidth || 900, margin = 30, axisY = 28;
    if (!data.items.length && !data.periods.length) {
      stage.append(h('div', { class: 'empty' }, h('div', { class: 'big' }, '⏳'), h('h3', {}, 'Nothing to plot in this calendar'), h('p', {}, 'Open an event and give it a date, or pick another calendar.')));
      return;
    }
    const xOf = (y) => margin + ((y - view.min) / (view.max - view.min)) * (W - 2 * margin);
    const lanesN = layoutLanes(data.items, xOf);
    const perLanes = layoutLanes(data.periods, xOf);
    const periodH = perLanes ? perLanes * 22 + 8 : 0;
    const H = axisY + periodH + 20 + lanesN * 28 + 30;
    stage.style.height = `${Math.max(340, H)}px`;
    const svg = sv('svg', { viewBox: `0 0 ${W} ${Math.max(340, H)}`, role: 'img', 'aria-label': `Timeline of ${data.items.length} events in ${data.calendar.name}` });
    // axis + gridlines
    const step = niceStep(view.max - view.min, Math.max(3, W / 110));
    for (let y = Math.ceil(view.min / step) * step; y <= view.max; y += step) {
      const x = xOf(y);
      svg.append(sv('line', { x1: x, x2: x, y1: axisY, y2: Math.max(340, H), stroke: 'var(--border)', 'stroke-dasharray': '2 4' }),
        sv('text', { x, y: 18, 'text-anchor': 'middle', fill: 'var(--ink-soft)', 'font-size': 11 }, yearLabel(data.calendar, Math.round(y))));
    }
    svg.append(sv('line', { x1: 0, x2: W, y1: axisY, y2: axisY, stroke: 'var(--gold)', 'stroke-width': 2 }));
    // periods
    data.periods.forEach((p) => {
      const y = axisY + 6 + p._lane * 22;
      svg.append(sv('g', { class: 'period', tabindex: 0 },
        sv('title', {}, `${p.title}: ${p.display}${p.endDisplay ? ` – ${p.endDisplay}` : ''}`),
        sv('rect', { x: p._x1, y, width: Math.max(4, p._x2 - p._x1), height: 18, rx: 4, fill: 'var(--forest)', opacity: 0.28, stroke: 'var(--forest)', 'stroke-dasharray': p.approximate ? '4 3' : null }),
        sv('text', { x: p._x1 + 5, y: y + 13, fill: 'var(--ink)', 'font-size': 11, 'font-style': 'italic' }, p.title)));
    });
    // events
    const top = axisY + periodH + 22;
    data.items.forEach((it) => {
      const y = top + it._lane * 28;
      const open = () => app.openEntry(it.entryId);
      const g = sv('g', { tabindex: 0, role: 'link', 'aria-label': `${it.title}, ${it.display}`, style: 'cursor:pointer', onclick: null });
      g.addEventListener('click', open); g.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
      g.append(sv('title', {}, `${it.title}\n${it.display}${it.endDisplay ? ` – ${it.endDisplay}` : ''}${it.approximate ? '\n(approximate date)' : ''}`));
      if (it.isRange) g.append(sv('rect', { x: it._x1, y: y - 7, width: Math.max(6, it._x2 - it._x1), height: 14, rx: 3, fill: 'var(--gold)', opacity: 0.85, stroke: 'var(--ink)', 'stroke-dasharray': it.approximate ? '4 3' : null }));
      else {
        if (it.uncertain && it._x2 - it._x1 > 14) g.append(sv('line', { x1: it._x1, x2: it._x2, y1: y, y2: y, stroke: 'var(--gold)', 'stroke-width': 2, opacity: 0.6 }));
        g.append(sv('path', { d: `M${it._x1} ${y - 7} l7 7 l-7 7 l-7 -7 z`, fill: it.approximate ? 'none' : 'var(--gold)', stroke: 'var(--ink)', 'stroke-width': 1.5, 'stroke-dasharray': it.approximate ? '3 2' : null }));
      }
      g.append(sv('text', { x: (it.isRange ? Math.max(it._x2, it._x1 + 6) : it._x1 + 11) + 4, y: y + 4, class: 'node-label', 'font-size': 12 }, it.title));
      svg.append(g);
    });
    stage.append(svg);
    // zoom + pan
    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect(), frac = (e.clientX - rect.left) / rect.width, k = e.deltaY > 0 ? 1.25 : 0.8;
      const at = view.min + frac * (view.max - view.min), span = (view.max - view.min) * k;
      view = { min: at - frac * span, max: at + (1 - frac) * span }; draw();
    }, { passive: false });
    svg.addEventListener('pointerdown', (e) => {
      if (e.target.closest('g[role=link]')) return;
      svg.classList.add('panning'); svg.setPointerCapture(e.pointerId);
      let lastX = e.clientX;
      const move = (ev) => { const per = (view.max - view.min) / svg.getBoundingClientRect().width; const dx = (ev.clientX - lastX) * per; lastX = ev.clientX; view = { min: view.min - dx, max: view.max - dx }; draw(); };
      const up = () => { svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up); svg.classList.remove('panning'); };
      svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up);
    });
  }

  function renderInfo() {
    clear(info);
    if (data.note) info.append(h('div', { class: 'banner' }, 'ℹ️ ', data.note));
    if (data.undated.length) info.append(h('div', { class: 'card' }, h('h3', {}, `Undated (${data.undated.length})`), h('p', { class: 'muted' }, 'These have no usable date, so they are not placed on the axis.'),
      h('div', { class: 'row wrap' }, data.undated.map((u) => h('button', { class: 'chip', onclick: () => u.entryId && app.openEntry(u.entryId) }, u.title)))));
    for (const oc of data.otherCalendars) info.append(h('div', { class: 'card' }, h('h3', {}, `${oc.calendarName} (different calendar)`),
      h('p', { class: 'muted' }, 'Not comparable with the calendar shown above.'),
      h('ul', { style: { margin: 0 } }, oc.items.map((u) => h('li', {}, u.entryId ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openEntry(u.entryId); } }, u.title) : u.title, ` — ${u.display}${u.endDisplay ? ` – ${u.endDisplay}` : ''}`)))));
  }

  const ro = new ResizeObserver(debounce(() => draw(), 100));
  ro.observe(stage);
  await load();
  return { unmount() { ro.disconnect(); }, onShow() { draw(); }, refresh: load };
}
