import { flatten, allowsType } from '../lib/categories.js';
import { h, clear, relTime, debounce } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { emptyState, menu, formDialog, confirmDialog, toast } from '../lib/dialogs.js';

/** Entry browser (UI-04): list / grid / table, filters, sorting, bulk actions, incremental loading. */
export default registerView({
  kind: 'entries', title: 'All Entries', icon: '📚',
  async mount(el, tab, app) {
    const p = tab.params || {};
    const mode0 = (() => { try { return localStorage.getItem('mythos:listmode') || 'list'; } catch { return 'list'; } })();
    const st = { mode: mode0, q: '', sort: p.sort || 'title', order: p.order || 'asc', type: p.type || '', categoryId: '', folderId: '', tagId: '', status: 'active', items: [], total: 0, selected: new Set() };
    const [cats, folders, tags] = await Promise.all([app.api.get('/categories'), app.api.get('/folders'), app.api.get('/tags')]);
    const sel = (label, key, opts) => h('select', { 'aria-label': label, onchange: (e) => { st[key] = e.target.value; reload(); } }, h('option', { value: '' }, `${label}: any`), opts.map((o) => h('option', { value: o.v, selected: String(st[key]) === String(o.v) }, o.l)));
    const typeOpts = app.types.filter((t) => !p.group || t.group === p.group).map((t) => ({ v: t.key, l: t.plural }));
    const search = h('input', { type: 'search', placeholder: 'Filter by title…', 'aria-label': 'Filter by title', style: { maxWidth: '220px' }, oninput: debounce((e) => { st.q = e.target.value; reload(); }, 200) });
    const modeBtns = ['list', 'grid', 'table'].map((m) => h('button', { class: `btn icon ${st.mode === m ? 'active' : ''}`, title: `${m} view`, 'aria-label': `${m} view`, onclick: () => { st.mode = m; try { localStorage.setItem('mythos:listmode', m); } catch { /* ignore */ } modeBtns.forEach((b, i) => b.classList.toggle('active', ['list', 'grid', 'table'][i] === m)); render(); } }, { list: '☰', grid: '▦', table: '▤' }[m]));
    const bulk = h('div', { class: 'row hidden' });
    const body = h('div'), more = h('div', { class: 'row', style: { justifyContent: 'center', margin: '12px' } });
    el.append(h('div', { class: 'row spread' }, h('h2', {}, tab.title), h('button', { class: 'btn primary', onclick: () => p.type === 'note' ? app.quickCapture() : app.newEntry({ type: p.type, categoryId: st.categoryId || undefined, folderId: st.folderId || undefined }) }, '＋ New entry')),
      h('div', { class: 'toolbar', style: { marginTop: '10px' } }, search,
        p.type || typeOpts.length < 2 ? null : sel('Type', 'type', typeOpts),
        sel('Category', 'categoryId', [{ v: 'none', l: '(uncategorized)' }, ...flatten(cats.items).map((c) => ({ v: c.id, l: `${'\u00a0\u00a0'.repeat(c.depth)}${c.name}` }))]),
        sel('Folder', 'folderId', [{ v: 'none', l: '(no folder)' }, ...folders.items.map((c) => ({ v: c.id, l: c.name }))]),
        sel('Tag', 'tagId', tags.items.map((t) => ({ v: t.id, l: t.name }))),
        h('select', { 'aria-label': 'Sort', onchange: (e) => { [st.sort, st.order] = e.target.value.split(':'); reload(); } },
          [['title:asc', 'Title A→Z'], ['title:desc', 'Title Z→A'], ['updated:desc', 'Recently modified'], ['created:desc', 'Recently created'], ['type:asc', 'Type']].map(([v, l]) => h('option', { value: v, selected: v === `${st.sort}:${st.order}` }, l))),
        h('select', { 'aria-label': 'Status', onchange: (e) => { st.status = e.target.value; reload(); } }, [['active', 'Active'], ['archived', 'Archived'], ['all', 'All']].map(([v, l]) => h('option', { value: v }, l))),
        h('span', { class: 'grow' }), ...modeBtns), bulk, body, more);

    const query = (offset) => app.api.qs({ ...(p.group ? { group: p.group } : {}), ...(p.favorite ? { favorite: p.favorite } : {}), type: st.type, categoryId: st.categoryId, folderId: st.folderId, tagId: st.tagId, q: st.q, sort: st.sort, order: st.order, status: st.status, limit: 100, offset });
    const collapsed = new Set(); let treeInfo = null;
    // Species list is shown as a tree (subspecies nested under their parent) unless a search is active.
    async function buildTree() {
      treeInfo = null;
      if (st.q || st.mode !== 'list' || !st.items.some((e) => e.type === 'species')) return;
      const { items } = await app.api.get('/species/tree'); const byId = new Map(st.items.map((e) => [e.id, e])); const known = new Set(items.map((n) => n.id));
      const kids = new Map(); for (const n of items) { const pid = n.parentId && known.has(n.parentId) ? n.parentId : null; if (!kids.has(pid)) kids.set(pid, []); kids.get(pid).push(n); }
      const parentOf = new Map(items.map((n) => [n.id, n.parentId]));
      const out = [], walk = (id, depth) => { const sub = (kids.get(id) || []).filter((c) => byId.has(c.id)).sort((a, b) => a.title.localeCompare(b.title)); for (const c of sub) { out.push({ e: byId.get(c.id), depth, hasKids: (kids.get(c.id) || []).some((k) => byId.has(k.id)) }); if (!collapsed.has(c.id)) walk(c.id, depth + 1); } };
      for (const e of st.items) {
        if (e.type !== 'species') { out.push({ e, depth: 0, hasKids: false }); continue; }
        if (parentOf.get(e.id) && byId.has(parentOf.get(e.id))) continue; // emitted under its parent
        out.push({ e, depth: 0, hasKids: (kids.get(e.id) || []).some((k) => byId.has(k.id)) }); if (!collapsed.has(e.id)) walk(e.id, 1);
      }
      treeInfo = out;
    }
    async function reload() { st.selected.clear(); const r = await app.api.get(`/entries${query(0)}`); st.items = r.items; st.total = r.total; try { await buildTree(); } catch { treeInfo = null; } render(); }
    async function loadMore() { const r = await app.api.get(`/entries${query(st.items.length)}`); st.items.push(...r.items); render(); }
    const open = (e, ev) => app.openEntry(e.id, { newTab: ev?.ctrlKey || ev?.metaKey });
    const rowMenu = (e, ev) => { ev.preventDefault(); menu(null, [
      { label: 'Open', onClick: () => open(e) }, { label: 'Open in new tab', onClick: () => open(e, { ctrlKey: true }) },
      { label: e.isFavorite ? 'Remove from favorites' : 'Add to favorites', onClick: async () => { await app.api.post(`/entries/${e.id}/favorite`, { value: !e.isFavorite }); reload(); } },
      { label: 'Duplicate', onClick: async () => { await app.api.post(`/entries/${e.id}/duplicate`); app.emit('entry:created', {}); reload(); } },
      { label: e.status === 'archived' ? 'Unarchive' : 'Archive', onClick: async () => { await app.api.patch(`/entries/${e.id}`, { status: e.status === 'archived' ? 'active' : 'archived' }); reload(); } },
      '-', { label: 'Delete…', danger: true, onClick: () => del([e]) }], { x: ev.clientX, y: ev.clientY }); };
    async function del(list) {
      const impact = list.length === 1 ? await app.api.get(`/entries/${list[0].id}/impact`) : null;
      const bits = impact ? Object.entries({ 'incoming links': impact.backlinks, relationships: impact.relationships, 'family links': impact.familyRelationships, 'dynasty memberships': impact.dynastyMemberships, 'succession records': impact.successionRecords, 'event participations': impact.eventParticipations, 'map markers': impact.mapMarkers }).filter(([, n]) => n) : [];
      const ok = await confirmDialog({ title: `Delete ${list.length === 1 ? `“${list[0].title}”` : `${list.length} entries`}?`, danger: true, confirmLabel: 'Delete', message: 'This cannot be undone. Consider archiving instead.',
        details: bits.length ? h('div', { class: 'banner' }, `Also removes: ${bits.map(([k, n]) => `${n} ${k}`).join(', ')}.`) : null });
      if (!ok) return;
      for (const e of list) { await app.api.del(`/entries/${e.id}`); app.emit('entry:deleted', { id: e.id }); }
      toast(`${list.length} deleted`, 'ok'); reload();
    }
    function renderBulk() {
      clear(bulk); bulk.classList.toggle('hidden', !st.selected.size); if (!st.selected.size) return;
      const ids = () => [...st.selected], chosen = () => st.items.filter((e) => st.selected.has(e.id));
      bulk.append(h('strong', {}, `${st.selected.size} selected`),
        h('button', { class: 'btn', onclick: async () => { const v = await formDialog({ title: 'Add tags', fields: [{ name: 't', label: 'Tags (comma separated)', required: true }] }); if (v) { await app.api.post('/entries/bulk', { ids: ids(), addTags: v.t.split(',').map((s) => s.trim()).filter(Boolean) }); reload(); } } }, '🏷 Add tags'),
        h('button', { class: 'btn', onclick: async () => { const v = await formDialog({ title: 'Move', fields: [{ name: 'c', label: 'Category (only those that fit every selected type)', type: 'select', options: [{ value: '', label: '(none)' }, ...flatten(cats.items).filter((c) => chosen().every((e) => allowsType(c, app.typeInfo(e.type)))).map((c) => ({ value: c.id, label: `${'\u00a0\u00a0'.repeat(c.depth)}${c.name}` }))] }, { name: 'f', label: 'Folder', type: 'select', options: [{ value: '', label: '(none)' }, ...folders.items.map((c) => ({ value: c.id, label: c.name }))] }] }); if (v) { await app.api.post('/entries/bulk', { ids: ids(), categoryId: v.c, folderId: v.f }); reload(); } } }, '🗂 Move…'),
        h('button', { class: 'btn', onclick: async () => { await app.api.post('/entries/bulk', { ids: ids(), status: 'archived' }); reload(); } }, 'Archive'),
        h('button', { class: 'btn danger', onclick: () => del(chosen()) }, 'Delete…'), h('button', { class: 'btn ghost', onclick: () => { st.selected.clear(); render(); } }, 'Clear'));
    }
    const check = (e) => h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: st.selected.has(e.id), 'aria-label': `Select ${e.title}`, onclick: (ev) => ev.stopPropagation(), onchange: (ev) => { ev.target.checked ? st.selected.add(e.id) : st.selected.delete(e.id); renderBulk(); } });
    const chips = (e) => e.tags.slice(0, 4).map((t) => h('span', { class: 'chip' }, t.name));
    function render() {
      clear(body); clear(more); renderBulk();
      if (!st.items.length) { body.append(emptyState('📭', st.q || st.categoryId || st.folderId || st.tagId ? 'No matching entries' : 'Nothing here yet', 'Create an entry or adjust the filters.', h('button', { class: 'btn primary', onclick: () => app.newEntry({ type: st.type || p.type }) }, 'New entry'))); return; }
      if (st.mode === 'grid') body.append(h('div', { class: 'entry-grid' }, st.items.map((e) => h('div', { class: 'card clickable entry-card', tabIndex: 0, role: 'button', onclick: (ev) => open(e, ev), oncontextmenu: (ev) => rowMenu(e, ev), onkeydown: (ev) => { if (ev.key === 'Enter') open(e); } },
        h('div', { class: 'cover', style: e.coverAssetId ? { backgroundImage: `url(${app.api.assetUrl(e.coverAssetId)})` } : {} }, !e.coverAssetId && e.icon),
        h('div', { class: 'meta' }, h('div', { class: 'row spread' }, h('strong', {}, (e.isFavorite ? '⭐ ' : '') + e.title), check(e)), h('div', { class: 'muted' }, e.typeLabel, e.categoryName ? ` · ${e.categoryName}` : ''))))));
      else if (st.mode === 'table') body.append(h('table', { class: 'data' }, h('thead', {}, h('tr', {}, h('th', {}), ['Title', 'Type', 'Category', 'Folder', 'Tags', 'Modified'].map((c) => h('th', {}, c)))),
        h('tbody', {}, st.items.map((e) => h('tr', { class: st.selected.has(e.id) ? 'sel' : '', style: { cursor: 'pointer' }, onclick: (ev) => open(e, ev), oncontextmenu: (ev) => rowMenu(e, ev) },
          h('td', {}, check(e)), h('td', {}, `${e.isFavorite ? '⭐ ' : ''}${e.title}`, e.status === 'archived' && h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'archived')), h('td', {}, `${e.icon} ${e.typeLabel}`), h('td', {}, e.categoryName || ''), h('td', {}, e.folderName || ''), h('td', {}, chips(e)), h('td', {}, relTime(e.updatedAt)))))));
      else body.append(h('div', { class: 'entry-list' }, (treeInfo || st.items.map((e) => ({ e, depth: 0 }))).map(({ e, depth, hasKids }) => h('div', { class: 'item', style: depth ? { paddingLeft: `${12 + depth * 22}px` } : {}, tabIndex: 0, role: 'button', onclick: (ev) => open(e, ev), oncontextmenu: (ev) => rowMenu(e, ev), onkeydown: (ev) => { if (ev.key === 'Enter') open(e); } },
        check(e), treeInfo && h('button', { class: 'btn icon ghost', style: { visibility: hasKids ? 'visible' : 'hidden' }, 'aria-label': collapsed.has(e.id) ? 'Expand' : 'Collapse', onclick: (ev) => { ev.stopPropagation(); collapsed.has(e.id) ? collapsed.delete(e.id) : collapsed.add(e.id); reload(); } }, collapsed.has(e.id) ? '▸' : '▾'), h('span', { class: 'typeicon' }, e.icon), h('div', { class: 'grow' }, h('strong', {}, `${e.isFavorite ? '⭐ ' : ''}${e.title}`), e.subtitle && h('span', { class: 'muted' }, ` — ${e.subtitle}`)),
        h('span', { class: 'row' }, chips(e)), h('span', { class: 'muted' }, e.categoryName || ''), h('span', { class: 'muted', style: { minWidth: '80px', textAlign: 'right' } }, relTime(e.updatedAt))))));
      more.append(h('span', { class: 'muted' }, `Showing ${st.items.length} of ${st.total}`)); if (st.items.length < st.total) more.append(h('button', { class: 'btn', onclick: loadMore }, 'Load more'));
    }
    const refresh = () => { if (!el.classList.contains('hidden')) reload(); };
    for (const ev of ['entry:created', 'entry:deleted', 'species:changed']) app.bus.addEventListener(ev, refresh);
    await reload();
    return { onShow: reload };
  },
});
