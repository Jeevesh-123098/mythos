import { h, clear } from '../lib/dom.js';
import { registerView, registerInspectorSection } from '../registry.js';
import { entryPicker } from '../lib/pickers.js';
import { s, createCanvas, palette, download } from './parts/svgCanvas.js';
import { editDialog, entryLink, sectionHead, note } from './parts/genealogyUi.js';

const eid = (entry) => (entry.entry || entry);

// ------------------------------------------------------------------ inspector: Relationships (every entry)
registerInspectorSection({
  id: 'relationships', order: 40, appliesTo: () => true,
  render(entry, app) {
    const e = eid(entry);
    const box = h('div', { class: 'insp-section' });
    async function load() {
      clear(box);
      const add = h('button', { class: 'btn', title: 'Add a relationship', onclick: () => addRelationship(app, e, load) }, '＋ Add');
      const graph = h('button', { class: 'btn ghost', title: 'Show in relationship graph', onclick: () => app.openTab('graph', { root: e.id }, { title: 'Relationship Graph' }) }, '🕸️');
      box.append(sectionHead('Relationships', graph, add));
      try {
        const { items } = await app.api.get(`/relationships?entryId=${e.id}`);
        if (!items.length) { box.append(note('No relationships yet.')); return; }
        box.append(h('ul', { style: { listStyle: 'none', padding: 0, margin: 0 } }, items.map((r) => h('li', { style: { padding: '4px 0', borderBottom: '1px dotted var(--border)' } },
          h('div', { class: 'row' }, h('span', { class: 'muted' }, r.label), h('span', { class: 'grow' }, entryLink(app, r.other)),
            h('button', { class: 'btn ghost icon', 'aria-label': `Remove relationship with ${r.other.title}`, title: 'Remove', onclick: async () => { if (await app.confirm({ title: 'Remove relationship', message: `Remove “${r.label} ${r.other.title}”? Both entries are kept.`, confirmLabel: 'Remove', danger: true })) { await app.api.del(`/relationships/${r.id}`); load(); } } }, '✕')),
          (r.description || r.startDate || r.endDate) && h('div', { class: 'muted' }, [r.startDate && `from ${r.startDate.display}`, r.endDate && `to ${r.endDate.display}`, r.description].filter(Boolean).join(' · '))))));
      } catch (err) { box.append(h('div', { class: 'banner error' }, err.message)); }
    }
    load();
    return box;
  },
});

async function addRelationship(app, e, done) {
  const { items: types } = await app.api.get('/relationship-types');
  const options = types.flatMap((t) => (t.symmetric ? [{ value: `${t.id}|out`, label: `${e.title} — ${t.name}` }] : [{ value: `${t.id}|out`, label: `${e.title} — ${t.name} …` }, { value: `${t.id}|in`, label: `${e.title} — ${t.inverseName} …` }]));
  await editDialog(app, {
    title: `Add relationship for ${e.title}`, submitLabel: 'Add relationship', wide: true,
    description: 'Pick how this entry relates to another. The other entry sees the inverse automatically.',
    fields: [
      { name: 'kind', label: 'Relationship', type: 'select', options },
      { name: 'other', label: 'Other entry', type: 'entry', required: true, exclude: e.id },
      { name: 'description', label: 'Notes (optional)', type: 'textarea' },
      { name: 'startDate', label: 'Started (optional)', type: 'date' },
      { name: 'endDate', label: 'Ended (optional)', type: 'date' },
    ],
    onSubmit: async (v) => {
      const [typeId, dir] = v.kind.split('|');
      await app.api.post('/relationships', { sourceId: dir === 'out' ? e.id : v.other, targetId: dir === 'out' ? v.other : e.id, typeId, description: v.description, startDate: v.startDate, endDate: v.endDate });
      app.emit('relationships:changed', { id: e.id });
      done();
    },
  });
}

// ------------------------------------------------------------------ graph view
function simulate(nodes, edges, iterations = 160) {
  const n = nodes.length;
  if (!n) return;
  const byId = new Map(nodes.map((x) => [x.id, x]));
  const rings = new Map();
  nodes.forEach((nd) => { const d = nd.depth ?? 1; rings.set(d, (rings.get(d) || 0) + 1); });
  const idx = new Map();
  nodes.forEach((nd) => { const d = nd.depth ?? 1; const i = idx.get(d) || 0; idx.set(d, i + 1); const a = (i / rings.get(d)) * Math.PI * 2 + d * 0.5; const r = d * 170; nd.x = Math.cos(a) * r; nd.y = Math.sin(a) * r; });
  const K = 150;
  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = nodes[i], b = nodes[j]; let dx = a.x - b.x, dy = a.y - b.y; let d2 = dx * dx + dy * dy;
      if (d2 < 1) { dx = (i - j) * 0.1; dy = 0.1; d2 = 1; }
      const d = Math.sqrt(d2); if (d > 500) continue;
      const f = (K * K) / d2 * 0.9; a.x += (dx / d) * f * cool; a.y += (dy / d) * f * cool; b.x -= (dx / d) * f * cool; b.y -= (dy / d) * f * cool;
    }
    for (const e of edges) {
      const a = byId.get(e.source), b = byId.get(e.target); if (!a || !b) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1; const f = (d - K) * 0.05 * cool;
      a.x += (dx / d) * f; a.y += (dy / d) * f; b.x -= (dx / d) * f; b.y -= (dy / d) * f;
    }
    for (const nd of nodes) { nd.x *= 1 - 0.01 * cool; nd.y *= 1 - 0.01 * cool; }
  }
}

registerView({
  kind: 'graph', title: 'Relationship Graph', icon: '🕸️', singleton: true, fill: true,
  async mount(el, tab, app) {
    const st = { root: tab.params.root || null, depth: 2, limit: 150, family: true, hiddenTypes: new Set(), hiddenEntryTypes: new Set(), data: null, selected: null };
    const canvas = createCanvas();
    const info = h('span', { class: 'muted', role: 'status' });
    const rootPicker = entryPicker({ app, placeholder: 'Centre the graph on an entry…', onSelect: (it) => { st.root = it?.id || null; st.limit = 150; load(); } });
    const depthSel = h('select', { 'aria-label': 'Depth', onchange: () => { st.depth = Number(depthSel.value); load(); } }, [1, 2, 3, 4].map((d) => h('option', { value: d, selected: d === st.depth }, `Depth ${d}`)));
    const more = h('button', { class: 'btn hidden', onclick: () => { st.limit += 100; load(); } }, 'Show more');
    const filterBtn = h('button', { class: 'btn', onclick: (e) => openFilters(e.currentTarget) }, 'Filters ▾');
    const legend = h('div', { class: 'muted', style: { padding: '4px 12px' } });
    const toolbar = h('div', { class: 'toolbar', style: { padding: '10px 14px 0', marginBottom: '8px' } },
      h('div', { style: { width: '280px' } }, rootPicker), depthSel, filterBtn, more,
      h('button', { class: 'btn', onclick: () => { layoutNow(); } }, 'Re-arrange'),
      h('button', { class: 'btn icon', 'aria-label': 'Zoom in', onclick: () => canvas.zoom(1.25) }, '＋'),
      h('button', { class: 'btn icon', 'aria-label': 'Zoom out', onclick: () => canvas.zoom(0.8) }, '－'),
      h('button', { class: 'btn', onclick: fit }, 'Fit'),
      h('button', { class: 'btn', onclick: exportSvg }, 'Export SVG'), info);
    const wrap = h('div', { class: 'canvas-wrap' }, canvas.svg);
    el.append(toolbar, wrap, legend);
    canvas.svg.setAttribute('aria-label', 'Relationship graph');

    if (st.root) { const sm = (await app.api.get(`/entries/resolve?ids=${st.root}`)).items[0]; if (sm?.exists) rootPicker.setValue(sm); }

    function openFilters(anchor) {
      const d = st.data; if (!d) return;
      const body = h('div', { class: 'stack' },
        h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: st.family, onchange: (e) => { st.family = e.target.checked; load(); } }), 'Include family relationships'),
        h('strong', {}, 'Relationship types'),
        h('div', { style: { maxHeight: '220px', overflow: 'auto' } }, [...d.types.map((t) => ({ id: t.id, name: t.name }))].map((t) => h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !st.hiddenTypes.has(t.id), onchange: (e) => { e.target.checked ? st.hiddenTypes.delete(t.id) : st.hiddenTypes.add(t.id); } }), t.name))),
        h('strong', {}, 'Entry types'),
        h('div', { class: 'row wrap' }, app.types.map((t) => h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !st.hiddenEntryTypes.has(t.key), onchange: (e) => { e.target.checked ? st.hiddenEntryTypes.delete(t.key) : st.hiddenEntryTypes.add(t.key); } }), `${t.icon} ${t.plural}`))));
      const m = app.modal({ title: 'Graph filters', content: body, footer: [h('button', { class: 'btn primary', onclick: () => { m.close(true); load(); } }, 'Apply')] });
    }

    async function load() {
      info.textContent = 'Loading…';
      const allTypes = st.data?.types || [];
      const typesParam = st.hiddenTypes.size ? [...allTypes.map((t) => t.id).filter((x) => !st.hiddenTypes.has(x)), ...(st.family ? ['family'] : [])].join(',') : '';
      const entryTypes = st.hiddenEntryTypes.size ? app.types.map((t) => t.key).filter((k) => !st.hiddenEntryTypes.has(k)).join(',') : '';
      try {
        st.data = await app.api.get(`/graph${app.api.qs({ root: st.root, depth: st.depth, limit: st.limit, family: st.family ? 1 : 0, types: typesParam, entryTypes })}`);
      } catch (e) { info.textContent = e.message; return; }
      layoutNow();
    }
    let nodeEls = new Map(), edgeEls = [];
    function layoutNow() {
      const d = st.data; if (!d) return;
      d.nodes.forEach((n) => { delete n.x; });
      simulate(d.nodes, d.edges);
      draw(); fit();
    }
    function draw() {
      const d = st.data, P = palette();
      clear(canvas.g); nodeEls = new Map(); edgeEls = [];
      const symmetric = new Set(d.types.filter((t) => t.symmetric).map((t) => t.id));
      canvas.g.append(s('defs', {}, s('marker', { id: 'arr', viewBox: '0 0 10 10', refX: 30, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, s('path', { d: 'M0 0L10 5L0 10z', fill: P.soft }))));
      const byId = new Map(d.nodes.map((n) => [n.id, n]));
      const eLayer = s('g'), nLayer = s('g');
      canvas.g.append(eLayer, nLayer);
      const showLabels = d.edges.length <= 80;
      for (const e of d.edges) {
        const line = s('line', { stroke: e.kind === 'family' ? P.forest : P.soft, 'stroke-width': 1.5, 'stroke-dasharray': e.kind === 'family' ? '6 4' : null, 'marker-end': e.kind === 'rel' && !symmetric.has(e.typeId) ? 'url(#arr)' : null }, s('title', {}, `${byId.get(e.source)?.title} — ${e.label} → ${byId.get(e.target)?.title}`));
        const label = showLabels ? s('text', { 'font-size': 11, fill: P.soft, 'text-anchor': 'middle', 'pointer-events': 'none' }, e.label) : null;
        eLayer.append(line); if (label) eLayer.append(label);
        edgeEls.push({ e, line, label });
      }
      for (const n of d.nodes) {
        const isRoot = n.id === st.root;
        const gEl = s('g', { tabindex: 0, role: 'button', 'aria-label': `${n.title}, ${n.typeLabel || ''}. Press Enter to open.`, style: 'cursor:pointer',
          onkeydown: (ev) => { if (ev.key === 'Enter') app.openEntry(n.id); } },
          s('circle', { r: 24, fill: P.surface, stroke: isRoot ? P.focus : P.gold, 'stroke-width': isRoot ? 4 : 2 }),
          s('text', { 'text-anchor': 'middle', y: 7, 'font-size': 20, 'pointer-events': 'none' }, n.icon || '•'),
          s('text', { 'text-anchor': 'middle', y: 42, 'font-size': 12, 'font-weight': 600, fill: P.ink, 'pointer-events': 'none' }, n.title.length > 22 ? n.title.slice(0, 21) + '…' : n.title),
          s('title', {}, `${n.title} (${n.typeLabel || ''})`));
        let drag = null, moved = false;
        gEl.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); drag = { x: ev.clientX, y: ev.clientY, nx: n.x, ny: n.y }; moved = false; gEl.setPointerCapture(ev.pointerId); });
        gEl.addEventListener('pointermove', (ev) => { if (!drag) return; const k = canvas.t.k; const dx = (ev.clientX - drag.x) / k, dy = (ev.clientY - drag.y) / k; if (Math.abs(dx) + Math.abs(dy) > 3) moved = true; n.x = drag.nx + dx; n.y = drag.ny + dy; place(); });
        gEl.addEventListener('pointerup', () => { drag = null; });
        gEl.addEventListener('click', () => { if (!moved) app.openEntry(n.id); });
        gEl.addEventListener('dblclick', () => { st.root = n.id; rootPicker.setValue(n); load(); });
        nLayer.append(gEl); nodeEls.set(n.id, gEl);
      }
      place();
      info.textContent = `${d.nodes.length} of ${d.total} entries · ${d.edges.length} links` + (d.truncated ? ' (capped)' : '');
      more.classList.toggle('hidden', !d.truncated);
      legend.textContent = d.nodes.length ? 'Click a node to open it · double-click to centre on it · drag to move · solid lines = relationships, dashed green = family' : st.root ? 'This entry has no relationships yet. Add some from its inspector.' : 'Pick an entry above to explore its relationships, or add relationships to entries to see them here.';
    }
    function place() {
      const d = st.data; const byId = new Map(d.nodes.map((n) => [n.id, n]));
      for (const n of d.nodes) nodeEls.get(n.id)?.setAttribute('transform', `translate(${n.x} ${n.y})`);
      for (const { e, line, label } of edgeEls) {
        const a = byId.get(e.source), b = byId.get(e.target);
        line.setAttribute('x1', a.x); line.setAttribute('y1', a.y); line.setAttribute('x2', b.x); line.setAttribute('y2', b.y);
        label?.setAttribute('x', (a.x + b.x) / 2); label?.setAttribute('y', (a.y + b.y) / 2 - 4);
      }
    }
    function bounds() { const ns = st.data?.nodes || []; if (!ns.length) return null; const xs = ns.map((n) => n.x), ys = ns.map((n) => n.y); return { x0: Math.min(...xs) - 70, y0: Math.min(...ys) - 50, x1: Math.max(...xs) + 70, y1: Math.max(...ys) + 70 }; }
    function fit() { const b = bounds(); if (!b) return canvas.fit(0, 0); canvas.fit(b.x1 - b.x0, b.y1 - b.y0); canvas.t.x -= b.x0 * canvas.t.k; canvas.t.y -= b.y0 * canvas.t.k; canvas.g.setAttribute('transform', `translate(${canvas.t.x} ${canvas.t.y}) scale(${canvas.t.k})`); }
    function exportSvg() {
      const b = bounds(); if (!b) return app.toast('Nothing to export yet', 'info');
      const P = palette(), clone = canvas.g.cloneNode(true);
      clone.setAttribute('transform', `translate(${-b.x0} ${-b.y0})`);
      const w = b.x1 - b.x0, hgt = b.y1 - b.y0;
      const svg = s('svg', { xmlns: 'http://www.w3.org/2000/svg', width: w, height: hgt, viewBox: `0 0 ${w} ${hgt}`, 'font-family': 'Segoe UI, Arial, sans-serif' }, s('rect', { width: w, height: hgt, fill: P.bg }), clone);
      download('relationship-graph.svg', new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
    }
    await load();
    return { onParams(p) { if (p.root && p.root !== st.root) { st.root = p.root; app.api.get(`/entries/resolve?ids=${p.root}`).then((r) => r.items[0]?.exists && rootPicker.setValue(r.items[0])); load(); } }, onShow: fit };
  },
});
