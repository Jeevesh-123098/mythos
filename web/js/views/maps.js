import { h, clear, esc } from '../lib/dom.js';
import { modal, formDialog, confirmDialog, toast, emptyState } from '../lib/dialogs.js';
import { entryPicker } from '../lib/pickers.js';
import { registerView, registerInspectorSection } from '../registry.js';
import { mapViewer } from './parts/mapViewer.js';

const MAP_TYPES = [['world', 'World'], ['continent', 'Continent'], ['kingdom', 'Kingdom'], ['province', 'Province'], ['city', 'City'], ['building', 'Building'], ['interior', 'Interior']];
const MARKER_TYPES = [['place', 'Place'], ['city', 'City / town'], ['fortress', 'Fortress'], ['landmark', 'Landmark'], ['battle', 'Battle site'], ['route', 'Route point'], ['other', 'Other']];
const ICONS = ['📍', '🏰', '🏙️', '🏘️', '⛰️', '🌲', '⚓', '⚔️', '🏛️', '⛪', '🕳️', '💎', '🐉', '🚩'];

function imageSize(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => { resolve({ width: im.naturalWidth, height: im.naturalHeight }); URL.revokeObjectURL(url); };
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file could not be read as an image')); };
    im.src = url;
  });
}
function chooseImage() {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    input.addEventListener('change', () => resolve(input.files[0] || null));
    input.addEventListener('cancel', () => resolve(null));
    document.body.append(input); input.click(); setTimeout(() => input.remove(), 60000);
  });
}

registerView({
  kind: 'maps', title: 'Maps', icon: '🗺️', singleton: true, fill: true,
  async mount(el, tab, app) {
    const LS = `mythos:lastMap:${app.world.id}`;
    let maps = [], current = null, viewer = null, popover = null, placing = false;

    const mapSelect = h('select', { 'aria-label': 'Choose map', style: { maxWidth: '260px' }, onchange: () => load(mapSelect.value) });
    const btn = (label, onclick, extra = {}) => h('button', { class: 'btn', type: 'button', onclick, ...extra }, label);
    const placeBtn = btn('📍 Add marker', () => setPlacing(!placing), { title: 'Click, then click on the map to place a marker' });
    const toolbar = h('div', { class: 'toolbar', style: { padding: '10px 14px', margin: 0, borderBottom: '1px solid var(--border)' } },
      mapSelect, btn('＋ New map…', newMap), placeBtn,
      btn('−', () => viewer?.zoomOut(), { class: 'btn icon', 'aria-label': 'Zoom out', title: 'Zoom out (-)' }), btn('＋', () => viewer?.zoomIn(), { class: 'btn icon', 'aria-label': 'Zoom in', title: 'Zoom in (+)' }), btn('Fit', () => viewer?.fit(), { title: 'Fit to window (0)' }),
      h('span', { class: 'grow' }), btn('Edit map…', editMap), btn('Replace image…', replaceImage), btn('Delete map', deleteMap, { class: 'btn danger' }));
    const stageHost = h('div', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', position: 'relative' } });
    const side = h('aside', { style: { width: '270px', borderLeft: '1px solid var(--border)', overflow: 'auto', padding: '12px', background: 'var(--surface)' }, 'aria-label': 'Markers' });
    el.append(toolbar, h('div', { style: { flex: 1, minHeight: 0, display: 'flex' } }, stageHost, side));

    function setPlacing(on) {
      placing = on; placeBtn.classList.toggle('active', on); viewer?.setPlaceMode(on);
      placeBtn.textContent = on ? '📍 Click the map…' : '📍 Add marker';
    }
    const closePopover = () => { popover?.remove(); popover = null; viewer?.select(null); };
    const onDocDown = (e) => { if (popover && !popover.contains(e.target) && !e.target.closest('.map-marker')) closePopover(); };
    document.addEventListener('mousedown', onDocDown);
    const onKey = (e) => { if (e.key === 'Escape') { if (popover) closePopover(); else if (placing) setPlacing(false); } };
    document.addEventListener('keydown', onKey);

    async function loadList(selectId) {
      maps = (await app.api.get('/maps')).items;
      clear(mapSelect).append(...maps.map((m) => h('option', { value: m.id, selected: m.id === selectId }, m.name)));
      if (!maps.length) { current = null; renderEmpty(); return; }
      let id = selectId && maps.some((m) => m.id === selectId) ? selectId : null;
      if (!id) { try { id = localStorage.getItem(LS); } catch { /* ignore */ } }
      if (!id || !maps.some((m) => m.id === id)) id = maps[0].id;
      mapSelect.value = id;
      await load(id);
    }
    function renderEmpty() {
      viewer?.destroy(); viewer = null; clear(stageHost); clear(side);
      stageHost.append(emptyState('🗺️', 'No maps yet', 'Upload an image of your world, a region, a city or a dungeon, then pin the places and people that matter.', h('button', { class: 'btn primary', onclick: newMap }, 'Upload a map')));
    }
    async function load(id) {
      closePopover(); setPlacing(false);
      try { current = await app.api.get(`/maps/${id}`); } catch (e) { toast(e.message, 'error'); return; }
      try { localStorage.setItem(LS, id); } catch { /* ignore */ }
      viewer?.destroy(); clear(stageHost);
      viewer = mapViewer({
        imageUrl: app.api.assetUrl(current.assetId), width: current.width, height: current.height, alt: current.name,
        onPlace: (x, y) => { setPlacing(false); markerDialog({ x, y }); },
        onMarkerClick: (m, elm) => openPopover(m, elm),
        onMarkerMove: async (m, x, y) => { try { await app.api.patch(`/maps/${current.id}/markers/${m.id}`, { x, y }); } catch (e) { toast(e.message, 'error'); load(current.id); } },
      });
      stageHost.append(viewer.el);
      renderMarkers();
    }
    function renderMarkers() {
      viewer.setMarkers(current.markers);
      clear(side).append(
        h('h3', {}, current.name), h('div', { class: 'muted' }, `${MAP_TYPES.find((t) => t[0] === current.mapType)?.[1] || current.mapType} · ${current.width}×${current.height}px`),
        current.description && h('p', {}, current.description), h('hr', { class: 'ornament' }),
        h('h4', { style: { margin: '0 0 6px' } }, `Markers (${current.markers.length})`),
        current.markers.length ? h('div', { class: 'stack', style: { gap: '4px' } }, current.markers.map((m) => h('button', { class: 'nav-item', type: 'button', style: { padding: '4px 6px' }, onclick: () => { viewer.centerOn(m); setTimeout(() => { const e = viewer.markerEl(m.id); if (e) openPopover(m, e); }, 30); } }, h('span', { class: 'typeicon' }, m.icon), h('span', { class: 'grow' }, m.name), m.entries.length ? h('span', { class: 'count' }, `🔗${m.entries.length}`) : null)))
          : h('p', { class: 'muted' }, 'No markers yet. Choose “Add marker”, then click the map. Drag a marker to move it.'));
    }

    function openPopover(m, markerEl) {
      closePopover(); viewer.select(m.id);
      const r = viewer.markerEl(m.id)?.getBoundingClientRect() || markerEl.getBoundingClientRect();
      popover = h('div', { class: 'card', role: 'dialog', 'aria-label': m.name, style: { position: 'fixed', zIndex: 120, width: '280px', left: `${Math.min(r.right + 8, window.innerWidth - 300)}px`, top: `${Math.max(8, Math.min(r.top, window.innerHeight - 260))}px`, boxShadow: 'var(--shadow)' } },
        h('div', { class: 'row spread' }, h('h3', {}, `${m.icon} ${m.name}`), h('button', { class: 'btn ghost icon', 'aria-label': 'Close', onclick: closePopover }, '✕')),
        h('div', { class: 'muted' }, MARKER_TYPES.find((t) => t[0] === m.type)?.[1] || m.type),
        m.description && h('p', { style: { margin: '6px 0' } }, m.description),
        m.entries.length ? h('div', { class: 'stack', style: { gap: '4px', margin: '8px 0' } }, m.entries.map((e) => h('div', { class: 'row' }, h('span', { class: 'typeicon' }, e.icon), h('span', { class: 'grow' }, e.title, e.role && h('span', { class: 'muted' }, ` · ${e.role}`)), e.exists ? h('button', { class: 'btn', onclick: () => app.openEntry(e.id) }, 'Open entry') : h('span', { class: 'badge warn' }, 'missing')))) : h('p', { class: 'muted' }, 'Not linked to any entry.'),
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { closePopover(); markerDialog({ marker: m }); } }, 'Edit'), h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog({ title: 'Delete marker', message: `Delete the marker “${m.name}”? The entries it links to are not affected.`, confirmLabel: 'Delete marker', danger: true })) { closePopover(); try { await app.api.del(`/maps/${current.id}/markers/${m.id}`); await load(current.id); } catch (e) { toast(e.message, 'error'); } } } }, 'Delete')));
      document.body.append(popover);
    }

    function markerDialog({ marker = null, x, y }) {
      const name = h('input', { type: 'text', value: marker?.name || '', placeholder: 'e.g. Silverhold', autofocus: true });
      const type = h('select', {}, MARKER_TYPES.map(([v, l]) => h('option', { value: v, selected: (marker?.type || 'place') === v }, l)));
      let icon = marker?.icon || '📍';
      const iconRow = h('div', { class: 'row wrap', role: 'radiogroup', 'aria-label': 'Icon' });
      const drawIcons = () => { clear(iconRow).append(...ICONS.map((i) => h('button', { type: 'button', class: `btn icon ${i === icon ? 'active' : ''}`, role: 'radio', 'aria-checked': i === icon, onclick: () => { icon = i; drawIcons(); } }, i))); };
      drawIcons();
      const desc = h('textarea', { rows: 3, placeholder: 'Optional notes shown when the marker is opened' }, marker?.description || '');
      let linked = (marker?.entries || []).filter((e) => e.exists).map((e) => ({ id: e.id, title: e.title, icon: e.icon, role: e.role || '' }));
      const linkedBox = h('div', { class: 'stack', style: { gap: '4px' } });
      const drawLinked = () => { clear(linkedBox).append(...linked.map((l, i) => h('div', { class: 'row' }, h('span', { class: 'typeicon' }, l.icon), h('span', { class: 'grow' }, l.title), h('input', { type: 'text', value: l.role, placeholder: 'role (optional)', style: { width: '120px' }, oninput: (e) => { l.role = e.target.value; } }), h('button', { class: 'btn ghost icon', type: 'button', 'aria-label': `Unlink ${l.title}`, onclick: () => { linked.splice(i, 1); drawLinked(); } }, '✕')))); };
      drawLinked();
      const picker = entryPicker({ app, placeholder: 'Link an entry (character, location…)', onSelect: (it) => { if (it && !linked.some((l) => l.id === it.id)) { linked.push({ id: it.id, title: it.title, icon: it.icon, role: '' }); drawLinked(); } picker.setValue(null); } });
      const err = h('div', { class: 'banner error hidden', role: 'alert' });
      const save = async () => {
        if (!name.value.trim()) { err.textContent = 'A marker name is required'; err.classList.remove('hidden'); name.focus(); return; }
        const body = { name: name.value.trim(), markerType: type.value, icon, description: desc.value, entries: linked.map((l) => ({ entryId: l.id, role: l.role })) };
        try {
          if (marker) await app.api.patch(`/maps/${current.id}/markers/${marker.id}`, body); else await app.api.post(`/maps/${current.id}/markers`, { ...body, x, y });
          m.close(); await load(current.id);
        } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
      };
      const m = modal({ title: marker ? 'Edit marker' : 'New marker', content: h('div', { class: 'stack', onkeydown: (e) => { if (e.key === 'Enter' && e.target === name) { e.preventDefault(); save(); } } },
        h('label', { class: 'field' }, h('span', {}, 'Name *'), name), h('label', { class: 'field' }, h('span', {}, 'Type'), type), h('div', {}, h('div', { class: 'muted' }, 'Icon'), iconRow),
        h('label', { class: 'field' }, h('span', {}, 'Description'), desc), h('div', {}, h('div', { class: 'muted' }, 'Linked entries'), linkedBox, picker), err),
        footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save marker')] });
    }

    async function newMap() {
      const file = await chooseImage(); if (!file) return;
      let dims; try { dims = await imageSize(file); } catch (e) { toast(e.message, 'error'); return; }
      const v = await formDialog({ title: 'New map', submitLabel: 'Create map', fields: [
        { name: 'name', label: 'Map name', value: file.name.replace(/\.[^.]+$/, ''), required: true },
        { name: 'mapType', label: 'Type', type: 'select', value: 'world', options: MAP_TYPES.map(([value, label]) => ({ value, label })) },
        { name: 'description', label: 'Description', type: 'textarea', rows: 3 }] });
      if (!v) return;
      try {
        const asset = await app.api.upload(file);
        const { id } = await app.api.post('/maps', { ...v, assetId: asset.id, width: dims.width, height: dims.height });
        toast('Map created', 'ok'); await loadList(id);
      } catch (e) { toast(e.message, 'error'); }
    }
    async function editMap() {
      if (!current) return;
      const v = await formDialog({ title: 'Edit map', fields: [
        { name: 'name', label: 'Map name', value: current.name, required: true },
        { name: 'mapType', label: 'Type', type: 'select', value: current.mapType, options: MAP_TYPES.map(([value, label]) => ({ value, label })) },
        { name: 'description', label: 'Description', type: 'textarea', value: current.description, rows: 3 }] });
      if (!v) return;
      try { await app.api.patch(`/maps/${current.id}`, v); await loadList(current.id); } catch (e) { toast(e.message, 'error'); }
    }
    async function replaceImage() {
      if (!current) return;
      const file = await chooseImage(); if (!file) return;
      try {
        const dims = await imageSize(file);
        if (!(await confirmDialog({ title: 'Replace map image', message: `Use “${file.name}” (${dims.width}×${dims.height}) as the image for “${current.name}”? Markers keep their relative positions.`, confirmLabel: 'Replace image' }))) return;
        const asset = await app.api.upload(file);
        await app.api.patch(`/maps/${current.id}`, { assetId: asset.id, width: dims.width, height: dims.height });
        await loadList(current.id);
      } catch (e) { toast(e.message, 'error'); }
    }
    async function deleteMap() {
      if (!current) return;
      if (!(await confirmDialog({ title: 'Delete map', message: `Delete the map “${current.name}” and its ${current.markers.length} marker(s)? The image stays in your asset library; linked entries are not affected.`, confirmLabel: 'Delete map', danger: true }))) return;
      try { await app.api.del(`/maps/${current.id}`); toast('Map deleted'); await loadList(); } catch (e) { toast(e.message, 'error'); }
    }

    await loadList(tab.params?.mapId);
    return {
      onParams(p) { if (p?.mapId && p.mapId !== current?.id) { mapSelect.value = p.mapId; load(p.mapId).then(() => { if (p.markerId) { const m = current?.markers.find((x) => x.id === p.markerId); if (m) { viewer.centerOn(m); setTimeout(() => { const e = viewer.markerEl(m.id); if (e) openPopover(m, e); }, 30); } } }); } },
      onShow() { viewer?.fit?.(); },
      unmount() { closePopover(); viewer?.destroy(); document.removeEventListener('mousedown', onDocDown); document.removeEventListener('keydown', onKey); },
    };
  },
});

// Entry editor inspector: where does this entry appear on a map?
registerInspectorSection({
  id: 'maps', order: 80, appliesTo: () => true,
  async render(entry, app) {
    let items;
    try { items = (await app.api.get(`/entries/${entry.id}/maps`)).items; } catch { return null; }
    if (!items.length) return null;
    return h('div', { class: 'insp-section' }, h('h4', {}, 'Appears on maps'),
      h('div', { class: 'stack', style: { gap: '4px' } }, items.map((i) => h('button', { class: 'btn', type: 'button', style: { justifyContent: 'flex-start' }, onclick: () => app.openTab('maps', { mapId: i.mapId, markerId: i.markerId }, { title: 'Maps' }) }, `🗺️ ${i.mapName} — ${i.markerName}`))));
  },
});
