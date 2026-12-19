import { h, clear, debounce } from '../lib/dom.js';
import { registerView, registerInspectorSection } from '../registry.js';
import { entryPicker } from '../lib/pickers.js';
import { s, createCanvas, palette, download, svgToPng } from './parts/svgCanvas.js';
import { editDialog, entryLink, sectionHead, note, dynastyColor, showWarnings } from './parts/genealogyUi.js';

const eid = (entry) => (entry.entry || entry);
const TYPE_LABEL = { biological_parent: 'Parent', adoptive_parent: 'Adoptive parent', guardian: 'Guardian', spouse: 'Spouse', former_spouse: 'Former spouse' };

// ------------------------------------------------------------------ inspector: Family (characters)
registerInspectorSection({
  id: 'family', order: 30, appliesTo: (entry) => eid(entry).type === 'character',
  render(entry, app) {
    const e = eid(entry);
    const box = h('div', { class: 'insp-section' });
    async function load() {
      clear(box);
      const menuBtn = h('button', { class: 'btn', onclick: (ev) => app.menu(ev.currentTarget, [
        { label: 'Add parent…', onClick: () => addEdge(app, e, 'parent', load) }, { label: 'Add child…', onClick: () => addEdge(app, e, 'child', load) },
        { label: 'Add spouse…', onClick: () => addEdge(app, e, 'spouse', load) }, { label: 'Add guardian…', onClick: () => addEdge(app, e, 'guardian', load) }, { label: 'Add ward…', onClick: () => addEdge(app, e, 'ward', load) },
      ]) }, '＋ Add');
      const tree = h('button', { class: 'btn ghost', title: 'Open in family tree', onclick: () => app.openTab('family-trees', { root: e.id }, { title: 'Family Trees' }) }, '🌳');
      box.append(sectionHead('Family', tree, menuBtn));
      let f;
      try { f = await app.api.get(`/family/characters/${e.id}`); } catch (err) { box.append(h('div', { class: 'banner error' }, err.message)); return; }
      const group = (label, rows) => rows.length && h('div', { style: { margin: '4px 0' } }, h('div', { class: 'muted' }, label),
        rows.map((r) => h('div', { class: 'row' }, h('span', { class: 'grow' }, entryLink(app, r.other), r.type && !['biological_parent', 'spouse'].includes(r.type) && h('span', { class: 'badge', style: { marginLeft: '6px' } }, TYPE_LABEL[r.type]?.toLowerCase() || r.type)),
          r.edgeId && h('button', { class: 'btn ghost icon', 'aria-label': `Remove family link with ${r.other.title}`, title: 'Remove this link (the character is kept)', onclick: async () => { if (await app.confirm({ title: 'Remove family link', message: `Remove the link between ${e.title} and ${r.other.title}? Both characters are kept.`, confirmLabel: 'Remove', danger: true })) { await app.api.del(`/family/relationships/${r.edgeId}`); app.emit('family:changed', { id: e.id }); load(); } } }, '✕'))));
      const plain = (label, arr) => arr.length && h('div', { style: { margin: '4px 0' } }, h('div', { class: 'muted' }, label), h('div', { class: 'row wrap' }, arr.map((x) => entryLink(app, x))));
      const blocks = [group('Parents', f.parents), group('Spouses', f.spouses.filter((r) => r.type === 'spouse')), group('Former spouses', f.spouses.filter((r) => r.type === 'former_spouse')), group('Children', f.children),
        plain('Full siblings', f.siblings.full), plain('Half siblings', f.siblings.half), plain('Grandparents', f.grandparents), plain('Grandchildren', f.grandchildren), group('Guardians', f.guardians), group('Wards', f.wards)].filter(Boolean);
      if (!blocks.length) box.append(note('No family recorded yet.'));
      else box.append(...blocks, note(`${f.ancestorCount} known ancestor(s), ${f.descendantCount} descendant(s)${f.birth ? ` · born ${f.birth.display}` : ''}`));
    }
    load();
    return box;
  },
});

async function addEdge(app, e, role, done) {
  const parentish = role === 'parent' || role === 'child';
  const typeOptions = {
    parent: [['biological_parent', 'Biological parent'], ['adoptive_parent', 'Adoptive parent']], child: [['biological_parent', 'Biological child'], ['adoptive_parent', 'Adopted child']],
    spouse: [['spouse', 'Spouse'], ['former_spouse', 'Former spouse']], guardian: [['guardian', 'Guardian']], ward: [['guardian', 'Ward']],
  }[role];
  const names = { parent: 'parent', child: 'child', spouse: 'spouse', guardian: 'guardian', ward: 'ward' };
  await editDialog(app, {
    title: `Add ${names[role]} for ${e.title}`, submitLabel: 'Add', wide: true,
    fields: [
      { name: 'type', label: 'Kind', type: 'select', options: typeOptions.map(([v, l]) => ({ value: v, label: l })) },
      { name: 'other', label: `Character (${names[role]})`, type: 'entry', entryTypes: ['character'], exclude: e.id, required: true },
      { name: 'startDate', label: role === 'parent' ? 'Date of birth of this character (optional)' : role === 'child' ? 'Date of birth of the child (optional)' : 'Start (optional)', type: 'date' },
      { name: 'endDate', label: 'End (optional)', type: 'date' },
      { name: 'notes', label: 'Notes (optional)', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      const asSource = role === 'child' || role === 'spouse' || role === 'ward';
      const res = await app.api.post('/family/relationships', { fromId: asSource ? e.id : v.other, toId: asSource ? v.other : e.id, type: v.type, startDate: v.startDate, endDate: v.endDate, notes: v.notes });
      showWarnings(app, res.warnings);
      app.emit('family:changed', { id: e.id });
      done();
    },
  });
}

// ------------------------------------------------------------------ family tree workspace
const TYPES = [['vertical', 'Vertical'], ['horizontal', 'Horizontal'], ['compact', 'Compact'], ['ancestors', 'Ancestors only'], ['descendants', 'Descendants only']];

function edgePath(a, b, W, H, horizontal) {
  if (horizontal) { const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2; return `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`; }
  const x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, y2 = b.y, my = (y1 + y2) / 2;
  return `M${x1} ${y1} C${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
}

/** Draws the tree into group `g`. interactive handlers are optional so the same code produces exports. */
function drawTree(g, data, P, { rootId, handlers = null, selected = null } = {}) {
  clear(g);
  const W = data.nodeW, H = data.nodeH, horizontal = data.type === 'horizontal';
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const eLayer = s('g'), nLayer = s('g');
  g.append(eLayer, nLayer);
  const edgeEls = [];
  for (const e of data.edges) {
    const a = byId.get(e.from), b = byId.get(e.to); if (!a || !b) continue;
    const grp = s('g');
    let els;
    if (e.type === 'spouse' || e.type === 'former_spouse') {
      const left = a.x <= b.x ? a : b, right = left === a ? b : a;
      const near = Math.abs(a.y - b.y) < H;
      const pts = near ? [left.x + W, left.y + H / 2, right.x, right.y + H / 2] : [a.x + W / 2, a.y + H / 2, b.x + W / 2, b.y + H / 2];
      els = e.type === 'spouse' ? [-3, 3].map((o) => s('line', { x1: pts[0], y1: pts[1] + o, x2: pts[2], y2: pts[3] + o, stroke: P.burgundy, 'stroke-width': 1.5 }))
        : [s('line', { x1: pts[0], y1: pts[1], x2: pts[2], y2: pts[3], stroke: P.burgundy, 'stroke-width': 1.5, 'stroke-dasharray': '3 5' }), s('text', { x: (pts[0] + pts[2]) / 2, y: (pts[1] + pts[3]) / 2 - 4, 'text-anchor': 'middle', fill: P.burgundy, 'font-size': 13 }, '✕')];
      edgeEls.push({ e, els, spouse: true });
    } else {
      els = [s('path', { d: edgePath(a, b, W, H, horizontal), fill: 'none', stroke: e.type === 'guardian' ? P.forest : P.ink, 'stroke-width': 1.6, 'stroke-dasharray': e.type === 'adoptive_parent' ? '8 4' : e.type === 'guardian' ? '2 4' : null })];
      edgeEls.push({ e, els });
    }
    els.forEach((x) => grp.append(x));
    grp.append(s('title', {}, `${a.title} — ${e.type.replace('_', ' ')} → ${b.title}`));
    eLayer.append(grp);
  }
  const nodeEls = new Map();
  for (const n of data.nodes) {
    const isRoot = n.id === rootId, sel = n.id === selected;
    const color = n.dynasties.length ? dynastyColor(n.dynasties[0].id) : null;
    const name = (n.isDeceased ? '✝ ' : '') + n.title;
    const gEl = s('g', { transform: `translate(${n.x} ${n.y})`, tabindex: handlers ? 0 : null, role: handlers ? 'button' : null, style: handlers ? 'cursor:grab' : null,
      'aria-label': handlers ? `${n.title}${n.isDeceased ? ', deceased' : ''}${n.birth ? `, born ${n.birth}` : ''}. Enter opens, arrow keys move.` : null },
    s('rect', { width: W, height: H, rx: 8, fill: P.surface, stroke: sel ? P.focus : P.gold, 'stroke-width': isRoot || sel ? 3.5 : 1.8, 'stroke-dasharray': n.isDeceased ? '6 3' : null }),
    color && s('rect', { x: 0, y: 0, width: 7, height: H, rx: 3, fill: color }),
    s('text', { x: 16, y: 24, 'font-size': 14, 'font-weight': 700, fill: P.ink }, name.length > 21 ? name.slice(0, 20) + '…' : name),
    s('text', { x: 16, y: 43, 'font-size': 11, fill: P.soft }, [n.birth && `b. ${n.birth}`, n.dynasties.map((d) => d.name).join(', ')].filter(Boolean).join(' · ').slice(0, 30)),
    s('title', {}, `${n.title}${n.isDeceased ? ' (deceased)' : ''}${n.dynasties.length ? ` — ${n.dynasties.map((d) => d.name).join(', ')}` : ''}`));
    if (handlers) handlers(gEl, n);
    nLayer.append(gEl); nodeEls.set(n.id, gEl);
  }
  return { nodeEls, edgeEls, byId };
}

registerView({
  kind: 'family-trees', title: 'Family Trees', icon: '🌳', singleton: true, fill: true,
  async mount(el, tab, app) {
    const st = { layouts: [], layout: null, data: null, selected: null };
    const canvas = createCanvas();
    canvas.svg.setAttribute('aria-label', 'Family tree');
    const layoutSel = h('select', { 'aria-label': 'Saved layout', onchange: () => { st.layout = st.layouts.find((l) => l.id === layoutSel.value); syncControls(); load(); } });
    const typeSel = h('select', { 'aria-label': 'Layout type', onchange: () => patchLayout({ type: typeSel.value }) }, TYPES.map(([v, l]) => h('option', { value: v }, l)));
    const depth = h('input', { type: 'number', min: 1, max: 12, value: 3, 'aria-label': 'Generations', style: { width: '64px' }, onchange: () => patchLayout({ settings: { ...(st.layout.settings || {}), depth: Number(depth.value) || 3 } }) });
    const dynSel = h('select', { 'aria-label': 'Dynasty filter', onchange: () => patchLayout({ settings: { ...(st.layout.settings || {}), dynastyId: dynSel.value || null } }) }, h('option', { value: '' }, 'All dynasties'));
    const rootPicker = entryPicker({ app, types: ['character'], placeholder: 'Root character (blank = everyone)…', onSelect: (it) => patchLayout({ rootId: it?.id || null }) });
    const info = h('span', { class: 'muted', role: 'status' });
    const hiddenBtn = h('button', { class: 'btn hidden', onclick: (e) => app.menu(e.currentTarget, (st.data?.hidden || []).map((x) => ({ label: `Show ${x.title}`, onClick: async () => { await app.api.put(`/family/layouts/${st.layout.id}/positions`, { show: [x.id] }); load(); } }))) }, 'Hidden…');
    const toolbar = h('div', { class: 'toolbar', style: { padding: '10px 14px 0', marginBottom: '6px' } },
      layoutSel, h('button', { class: 'btn', onclick: newLayout }, 'New'), h('button', { class: 'btn', onclick: renameLayout }, 'Rename'), h('button', { class: 'btn danger', onclick: deleteLayout }, 'Delete'),
      typeSel, h('label', { class: 'row muted' }, 'Generations', depth), dynSel, h('div', { style: { width: '260px' } }, rootPicker), hiddenBtn,
      h('button', { class: 'btn', title: 'Discard manual positions and arrange automatically', onclick: autoArrange }, 'Auto-arrange'),
      h('button', { class: 'btn icon', 'aria-label': 'Zoom in', onclick: () => canvas.zoom(1.25) }, '＋'), h('button', { class: 'btn icon', 'aria-label': 'Zoom out', onclick: () => canvas.zoom(0.8) }, '－'), h('button', { class: 'btn', onclick: fit }, 'Fit'),
      h('button', { class: 'btn', onclick: () => exportTree('svg') }, 'Export SVG'), h('button', { class: 'btn', onclick: () => exportTree('png') }, 'Export PNG'), info);
    const legend = h('div', { class: 'muted row wrap', style: { padding: '4px 14px', gap: '14px' } });
    const wrap = h('div', { class: 'canvas-wrap' }, canvas.svg);
    el.append(toolbar, wrap, legend);

    const pending = new Map();
    const savePositions = debounce(async () => {
      const positions = [...pending].map(([characterId, p]) => ({ characterId, x: p.x, y: p.y })); pending.clear();
      if (!positions.length || !st.layout) return;
      try { await app.api.put(`/family/layouts/${st.layout.id}/positions`, { positions }); } catch (e) { app.toast(`Could not save positions: ${e.message}`, 'error'); }
    }, 700);

    async function loadLayouts(selectId) {
      st.layouts = (await app.api.get('/family/layouts')).items;
      if (!st.layouts.length) { const id = (await app.api.post('/family/layouts', { name: 'Main tree', type: 'vertical', settings: { depth: 3 } })).id; st.layouts = (await app.api.get('/family/layouts')).items; selectId = id; }
      st.layout = st.layouts.find((l) => l.id === selectId) || st.layouts.find((l) => l.id === st.layout?.id) || st.layouts[0];
      clear(layoutSel).append(...st.layouts.map((l) => h('option', { value: l.id, selected: l.id === st.layout.id }, l.name)));
      syncControls();
    }
    function syncControls() {
      const l = st.layout; typeSel.value = l.type; depth.value = l.settings?.depth || 3; rootPicker.setValue(l.root?.exists ? l.root : null); dynSel.value = l.settings?.dynastyId || '';
    }
    async function patchLayout(patch) { await app.api.patch(`/family/layouts/${st.layout.id}`, patch); await loadLayouts(st.layout.id); await load(); }
    async function newLayout() {
      let name = '';
      if (!await editDialog(app, { title: 'New layout', submitLabel: 'Create', fields: [{ name: 'name', label: 'Layout name', required: true }], onSubmit: async (v) => { name = v.name; } })) return;
      const id = (await app.api.post('/family/layouts', { name, type: 'vertical', rootId: st.layout?.rootId || null, settings: { depth: 3 } })).id;
      await loadLayouts(id); await load();
    }
    async function renameLayout() { await editDialog(app, { title: 'Rename layout', fields: [{ name: 'name', label: 'Layout name', value: st.layout.name, required: true }], onSubmit: async (v) => { await app.api.patch(`/family/layouts/${st.layout.id}`, { name: v.name }); } }) && await loadLayouts(st.layout.id); }
    async function deleteLayout() {
      if (st.layouts.length < 2) return app.toast('Keep at least one layout', 'info');
      if (!await app.confirm({ title: 'Delete layout', message: `Delete the layout “${st.layout.name}”? Only its saved arrangement is removed; no characters or relationships change.`, confirmLabel: 'Delete layout', danger: true })) return;
      await app.api.del(`/family/layouts/${st.layout.id}`); await loadLayouts(); await load();
    }
    async function autoArrange() { await app.api.put(`/family/layouts/${st.layout.id}/positions`, { reset: true }); await load(); }

    let rendered = null;
    async function load() {
      info.textContent = 'Loading…';
      try { st.data = await app.api.get(`/family/layouts/${st.layout.id}/tree`); } catch (e) { info.textContent = e.message; return; }
      render(); fit();
    }
    function render() {
      const d = st.data, P = palette();
      rendered = drawTree(canvas.g, d, P, { rootId: d.root, selected: st.selected, handlers: wireNode });
      hiddenBtn.classList.toggle('hidden', !d.hidden?.length);
      info.textContent = d.nodes.length ? `${d.nodes.length} people${d.truncated ? ` (showing first ${d.nodes.length} of ${d.total} — narrow with a root or dynasty)` : ''}` : '';
      const dyns = new Map(); d.nodes.forEach((n) => n.dynasties.forEach((x) => dyns.set(x.id, x.name)));
      clear(legend).append(h('span', {}, '✝ dashed outline = deceased'), h('span', {}, '═ spouse · ┄ former spouse · — parent · ╌ adoptive'), ...[...dyns].map(([id, n]) => h('span', { class: 'row', style: { gap: '4px' } }, h('span', { style: { width: '12px', height: '12px', background: dynastyColor(id), display: 'inline-block', borderRadius: '3px' } }), n)));
      if (!d.nodes.length) clear(canvas.g).append(s('text', { x: 40, y: 60, fill: P.soft, 'font-size': 16 }, st.layout.rootId ? 'No family recorded for this character yet.' : 'No family relationships yet. Add parents, children or spouses from a character’s inspector.'));
    }
    function wireNode(gEl, n) {
      let drag = null, moved = false;
      gEl.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); drag = { x: ev.clientX, y: ev.clientY, nx: n.x, ny: n.y }; moved = false; gEl.setPointerCapture(ev.pointerId); gEl.style.cursor = 'grabbing'; });
      gEl.addEventListener('pointermove', (ev) => { if (!drag) return; const k = canvas.t.k, dx = (ev.clientX - drag.x) / k, dy = (ev.clientY - drag.y) / k; if (Math.abs(dx) + Math.abs(dy) > 3) moved = true; if (moved) { n.x = drag.nx + dx; n.y = drag.ny + dy; reposition(); } });
      gEl.addEventListener('pointerup', () => { gEl.style.cursor = 'grab'; if (drag && moved) { n.manual = true; pending.set(n.id, { x: n.x, y: n.y }); savePositions(); } else if (drag) { st.selected = n.id; } drag = null; });
      gEl.addEventListener('dblclick', () => app.openEntry(n.id));
      gEl.addEventListener('contextmenu', (ev) => { ev.preventDefault(); app.menu(null, [
        { label: 'Open entry', onClick: () => app.openEntry(n.id) }, { label: 'Make this the root', onClick: () => patchLayout({ rootId: n.id }) },
        { label: 'Hide from this layout', onClick: async () => { await app.api.put(`/family/layouts/${st.layout.id}/positions`, { hide: [n.id] }); load(); } }], { x: ev.clientX, y: ev.clientY }); });
      gEl.addEventListener('keydown', (ev) => {
        const step = ev.shiftKey ? 40 : 10, mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
        if (ev.key === 'Enter') app.openEntry(n.id);
        else if (mv) { ev.preventDefault(); n.x += mv[0]; n.y += mv[1]; n.manual = true; pending.set(n.id, { x: n.x, y: n.y }); reposition(); savePositions(); }
      });
    }
    function reposition() { const d = st.data; for (const n of d.nodes) rendered.nodeEls.get(n.id)?.setAttribute('transform', `translate(${n.x} ${n.y})`); const sel = st.selected; drawEdgesOnly(); void sel; }
    function drawEdgesOnly() { // cheap: redraw everything but keep node elements' focus by only replacing the edge layer
      const d = st.data, P = palette(), tmp = s('g'); const r = drawTree(tmp, d, P, { rootId: d.root });
      const edgeLayer = canvas.g.firstChild, newLayer = tmp.firstChild; canvas.g.replaceChild(newLayer, edgeLayer); void r;
    }
    function bounds() { const ns = st.data?.nodes || []; if (!ns.length) return null; const W = st.data.nodeW, H = st.data.nodeH; return { x0: Math.min(...ns.map((n) => n.x)) - 30, y0: Math.min(...ns.map((n) => n.y)) - 30, x1: Math.max(...ns.map((n) => n.x + W)) + 30, y1: Math.max(...ns.map((n) => n.y + H)) + 30 }; }
    function fit() { const b = bounds(); if (!b) return canvas.fit(0, 0); canvas.fit(b.x1 - b.x0, b.y1 - b.y0); canvas.t.x -= b.x0 * canvas.t.k; canvas.t.y -= b.y0 * canvas.t.k; canvas.g.setAttribute('transform', `translate(${canvas.t.x} ${canvas.t.y}) scale(${canvas.t.k})`); }
    async function exportTree(kind) {
      const b = bounds(); if (!b) return app.toast('Nothing to export yet', 'info');
      const P = palette(), w = Math.ceil(b.x1 - b.x0), hgt = Math.ceil(b.y1 - b.y0);
      const inner = s('g', { transform: `translate(${-b.x0} ${-b.y0})` }); drawTree(inner, st.data, P, { rootId: st.data.root });
      const svg = s('svg', { xmlns: 'http://www.w3.org/2000/svg', width: w, height: hgt, viewBox: `0 0 ${w} ${hgt}`, 'font-family': 'Segoe UI, Arial, sans-serif' }, s('rect', { width: w, height: hgt, fill: P.bg }), inner);
      const base = `family-tree-${st.layout.name.replace(/[^\w-]+/g, '-')}`;
      try {
        if (kind === 'svg') download(`${base}.svg`, new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
        else download(`${base}.png`, await svgToPng(svg, w, hgt, 2));
      } catch (e) { app.toast(e.message, 'error'); }
    }

    const dynasties = (await app.api.get('/dynasties')).items;
    dynasties.forEach((d) => dynSel.append(h('option', { value: d.id }, d.name)));
    await loadLayouts();
    const wantRoot = tab.params.root, wantDyn = tab.params.dynastyId;
    if (wantRoot || wantDyn) await applyParams(tab.params); else await load();
    async function applyParams(p) {
      const patch = {}; if (p.root) patch.rootId = p.root;
      if (p.dynastyId !== undefined) patch.settings = { ...(st.layout.settings || {}), dynastyId: p.dynastyId || null };
      await app.api.patch(`/family/layouts/${st.layout.id}`, patch); await loadLayouts(st.layout.id); await load();
    }
    const refresh = () => { if (st.layout) load(); };
    app.bus.addEventListener('family:changed', refresh);
    return { onParams: applyParams, onShow: () => { refresh(); }, unmount() { app.bus.removeEventListener('family:changed', refresh); savePositions.flush?.(); } };
  },
});
