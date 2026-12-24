import { h, clear, debounce, fmtDateTime } from '../lib/dom.js';
import { registerView, inspectorSections } from '../registry.js';
import { createDocEditor } from '../lib/docEditor.js';
import { confirmDialog, formDialog, menu, toast } from '../lib/dialogs.js';
import { entryPicker } from '../lib/pickers.js';
import { flatten, categoryOptions } from '../lib/categories.js';
import { dateEditor } from '../lib/dateEditor.js';

/**
 * Entry editor (UI-05). Hybrid editing over ONE canonical Markdown body: Rich text, Markdown source, Preview.
 * Autosave is debounced and serialized; saves carry the document version so a stale tab can never overwrite newer text.
 * Unsaved text is mirrored to localStorage so a crash or closed window can be recovered.
 */
registerView({
  kind: 'entry', title: 'Entry', icon: '📜', fill: true,
  async mount(el, tab, app) {
    const id = tab.params.id;
    const draftKey = `mythos:draft:${app.world.id}:${id}`;
    let data = await app.api.get(`/entries/${id}`);
    const S = { metaDirty: false, destroyed: false };
    tab.title = data.entry.title;
    app.setTabTitle(tab, data.entry.title);
    app.api.post(`/entries/${id}/opened`).catch(() => {});

    const cover = h('div');
    const titleIn = h('input', { class: 'title-input', type: 'text', value: data.entry.title, maxLength: 300, 'aria-label': 'Title', placeholder: 'Untitled' });
    const subIn = h('input', { class: 'subtitle-input', type: 'text', value: data.entry.subtitle, maxLength: 500, 'aria-label': 'Subtitle', placeholder: 'Add a subtitle…' });
    const star = h('button', { class: 'btn icon', 'aria-label': 'Favorite', title: 'Favorite', onclick: async () => { const r = await app.api.post(`/entries/${id}/favorite`, { value: !data.entry.isFavorite }); data.entry.isFavorite = r.isFavorite; drawStar(); } });
    const drawStar = () => { star.textContent = data.entry.isFavorite ? '⭐' : '☆'; star.setAttribute('aria-pressed', data.entry.isFavorite); };

    // ---------- the shared document editor ----------
    const doc = createDocEditor({
      app, draftKey, markdown: data.document.markdown, version: data.document.version, excludeId: id,
      links: new Map(data.links.map((l) => [l.id, l])),
      saveDocument: (markdown, baseVersion) => app.api.put(`/entries/${id}/document`, { markdown, baseVersion }),
      loadRemote: async () => { const d = await app.api.get(`/entries/${id}`); data = d; titleIn.value = d.entry.title; subIn.value = d.entry.subtitle; S.metaDirty = false; drawHead(); drawInspector(); return { markdown: d.document.markdown, version: d.document.version, links: d.links }; },
      saveExtra: async () => {
        if (!S.metaDirty) return;
        const title = titleIn.value.trim(), subtitle = subIn.value;
        if (!title) throw new Error('A title is required.');
        if (title !== data.entry.title || subtitle !== data.entry.subtitle) {
          const r = await app.api.patch(`/entries/${id}`, { title, subtitle });
          data.entry = { ...data.entry, ...r.entry }; app.setTabTitle(tab, title); app.emit('entry:updated', { id, title });
        }
        S.metaDirty = false;
      },
      onDirty: (d) => app.setDirty(tab, d),
      onLinksChanged: () => drawInspectorSoon(),
      draftExtra: () => ({ title: titleIn.value, subtitle: subIn.value }),
      draftDiffers: (x) => !!x && (x.title !== data.entry.title || x.subtitle !== data.entry.subtitle),
      onDraftRestore: (x) => { if (x) { titleIn.value = x.title; subIn.value = x.subtitle; S.metaDirty = true; } },
    });
    const dirty = () => doc.isDirty() || S.metaDirty;
    const metaEdit = () => { S.metaDirty = true; doc.touch(); };
    titleIn.addEventListener('input', metaEdit); subIn.addEventListener('input', metaEdit);
    titleIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doc.focus(); } });
    for (const t of [titleIn, subIn]) t.addEventListener('blur', () => { if (app.settings.autosave && dirty()) doc.flush().catch(() => {}); });

    el.append(h('div', { class: 'editor-wrap' },
      h('div', { class: 'editor-head' }, cover, titleIn, subIn, h('div', { class: 'row spread', style: { marginTop: '8px' } }, doc.modeBar, h('div', { class: 'row' }, doc.words, star, h('button', { class: 'btn icon', 'aria-label': 'More actions', onclick: (e) => moreMenu(e.currentTarget) }, '⋯')))),
      doc.el));
    // The AI panel (and other tools) attach through this hook once available.
    app.emit('editor:ready', { kind: 'entry', id, editor: doc, el });

    // ---------- head: cover ----------
    function drawHead() {
      clear(cover);
      if (data.entry.coverAssetId) cover.append(h('img', { class: 'cover-img', src: app.api.assetUrl(data.entry.coverAssetId), alt: `Cover image for ${data.entry.title}` }));
      if (data.entry.type === 'note') cover.append(h('div', { class: 'banner note-banner', role: 'status' }, h('span', {}, '📝 This is a quick note with no type yet.'), h('button', { class: 'btn primary', onclick: async () => { try { await doc.flush(); } catch { return; } app.turnIntoEntry(id, async () => { await app.closeTab(tab.id, { force: true }); app.openEntry(id); app.refreshSidebar(); }); } }, 'Turn into an entry')));
      drawStar();
    }
    async function setCover() {
      const input = h('input', { type: 'file', accept: 'image/*', onchange: async () => { try { const a = await app.api.upload(input.files[0]); const r = await app.api.patch(`/entries/${id}`, { coverAssetId: a.id }); data.entry = r.entry; drawHead(); drawInspector(); } catch (e) { toast(e.message, 'error'); } } });
      input.click();
    }
    async function patch(body) { const r = await app.api.patch(`/entries/${id}`, body); data.entry = { ...data.entry, ...r.entry }; data.fields = r.fields; app.emit('entry:updated', { id, title: data.entry.title }); drawHead(); drawInspector(); return r; }

    // ---------- actions ----------
    async function duplicate() { const r = await app.api.post(`/entries/${id}/duplicate`); app.emit('entry:created', { id: r.id }); toast('Duplicated', 'ok'); app.openEntry(r.id); }
    async function remove() {
      const imp = await app.api.get(`/entries/${id}/impact`);
      const bits = Object.entries({ 'incoming links': imp.backlinks, relationships: imp.relationships, 'family links': imp.familyRelationships, 'dynasty memberships': imp.dynastyMemberships, 'succession records': imp.successionRecords, 'event participations': imp.eventParticipations, 'map markers': imp.mapMarkers }).filter(([, n]) => n);
      if (!(await confirmDialog({ title: `Delete “${data.entry.title}”?`, danger: true, confirmLabel: 'Delete entry', message: 'This permanently deletes the entry. You might prefer to archive it instead.', details: bits.length ? h('div', { class: 'banner' }, `This also removes: ${bits.map(([k, n]) => `${n} ${k}`).join(', ')}. Links in other entries will show as broken.`) : null }))) return;
      S.destroyed = true; doc.clearDraft(); await app.api.del(`/entries/${id}`); app.emit('entry:deleted', { id }); app.closeTab(tab.id, { force: true });
    }
    function moreMenu(anchor) {
      menu(anchor, [{ icon: '⧉', label: 'Duplicate  (Ctrl+D)', onClick: duplicate },
        { icon: '📐', label: 'Save as template…', onClick: async () => { const v = await formDialog({ title: 'Save as template', fields: [{ name: 'name', label: 'Template name', value: `${data.entry.title} template`, required: true }] }); if (v) { await app.api.post(`/templates/from-entry/${id}`, { name: v.name }); toast('Template saved', 'ok'); } } },
        { icon: '🕘', label: 'Version history…', onClick: async () => { await doc.flush().catch(() => {}); const m = await import('./parts/history.js'); m.openHistoryDialog({ app, ownerType: 'entry', ownerId: id, title: data.entry.title, onRestored: async (r) => { const d = await app.api.get(`/entries/${id}`); data = d; doc.setMarkdown(d.document.markdown, d.document.version); drawInspector(); } }); } },
        { icon: '🖼', label: data.entry.coverAssetId ? 'Replace cover image…' : 'Set cover image…', onClick: setCover },
        data.entry.coverAssetId && { icon: '✕', label: 'Remove cover image', onClick: () => patch({ coverAssetId: null }) },
        { icon: '📦', label: data.entry.status === 'archived' ? 'Unarchive' : 'Archive', onClick: () => patch({ status: data.entry.status === 'archived' ? 'active' : 'archived' }) },
        '-', { icon: '🗑', label: 'Delete…', danger: true, onClick: remove }].filter(Boolean));
    }

    // ---------- inspector ----------
    const inspector = h('div');
    app.setInspector(tab, inspector);
    const sect = (title, ...kids) => h('section', { class: 'insp-section' }, h('h4', {}, title), ...kids);
    const lbl = (text, input) => h('label', { class: 'field', style: { marginBottom: '6px' } }, h('span', {}, text), input);
    async function drawInspector() {
      const [cats, folders, allTags, backlinks] = await Promise.all([app.api.get('/categories'), app.api.get('/folders'), app.api.get('/tags'), app.api.get(`/entries/${id}/backlinks`)]);
      if (S.destroyed) return;
      const opts = (items, cur) => [h('option', { value: '' }, '(none)'), ...flatten(items).map((c) => h('option', { value: c.id, selected: c.id === cur }, `${'\u00a0\u00a0'.repeat(c.depth)}${c.depth ? '└ ' : ''}${c.name}`))];
      const typeInfo = app.typeInfo(data.entry.type);
      const wrap = h('div');
      wrap.append(sect('Details',
        lbl('Type', h('select', { onchange: async (e) => { if (await confirmDialog({ title: 'Change entry type?', message: 'The template link is removed; your text and field values are kept. If the current category doesn’t fit the new type, it is cleared.', confirmLabel: 'Change type' })) { await patch({ entryType: e.target.value }); app.refreshSidebar(); } else e.target.value = data.entry.type; } }, app.types.filter((t) => t.key !== 'note' || data.entry.type === 'note').map((t) => h('option', { value: t.key, selected: t.key === data.entry.type }, `${t.icon} ${t.label}`)))),
        lbl('Category', h('select', { 'aria-label': 'Category', onchange: async (e) => { try { await patch({ categoryId: e.target.value || null }); } catch (er) { toast(er.message, 'error'); drawInspectorSoon(); } } }, categoryOptions(cats.items, typeInfo, data.entry.categoryId))),
        lbl('Folder', h('select', { onchange: (e) => patch({ folderId: e.target.value || null }) }, opts(folders.items, data.entry.folderId))),
        data.entry.type === 'character' && h('label', { class: 'row', style: { marginBottom: '6px' } }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: data.entry.isDeceased, onchange: (e) => patch({ isDeceased: e.target.checked }) }), 'Deceased'),
        h('div', { class: 'muted' }, data.entry.templateName ? `Template: ${data.entry.templateName}` : 'No template'), h('div', { class: 'muted' }, `Created ${fmtDateTime(data.entry.createdAt)}`), h('div', { class: 'muted' }, `Modified ${fmtDateTime(data.entry.updatedAt)}`)));
      // tags
      const tagBox = h('div', { class: 'row wrap' });
      const setTags = async (names) => { const r = await app.api.put(`/entries/${id}/tags`, { tags: names }); data.tags = r.tags; drawTags(); };
      const dlId = `tags-${id}`;
      const tagIn = h('input', { type: 'text', list: dlId, placeholder: 'Add tag, press Enter', 'aria-label': 'Add tag', onkeydown: (e) => { if (e.key === 'Enter' && tagIn.value.trim()) { e.preventDefault(); setTags([...data.tags.map((t) => t.name), tagIn.value.trim()]); tagIn.value = ''; } } });
      const drawTags = () => { clear(tagBox).append(...data.tags.map((t) => h('span', { class: 'chip' }, t.name, h('button', { 'aria-label': `Remove tag ${t.name}`, onclick: () => setTags(data.tags.filter((x) => x.id !== t.id).map((x) => x.name)) }, '✕')))); };
      drawTags();
      wrap.append(sect('Tags', tagBox, h('datalist', { id: dlId }, allTags.items.map((t) => h('option', { value: t.name }))), h('div', { style: { marginTop: '6px' } }, tagIn)));
      // custom fields
      // Characters have a dedicated linked Species section (hybrids allowed); an old empty text field called "Species" is hidden to avoid a duplicate.
      const shown = data.fields.filter((f) => !(data.entry.type === 'character' && /^species$/i.test(f.name) && f.type === 'text' && (f.value == null || f.value === '')));
      if (shown.length) wrap.append(sect('Fields', ...shown.map((f) => fieldEditor(f))));
      // extra sections registered by other modules
      for (const s of inspectorSections) {
        if (!s.appliesTo(data.entry)) continue;
        const holder = h('div'); wrap.append(holder);
        Promise.resolve(s.render({ ...data.entry, entry: data.entry, ...data }, app)).then((n) => { if (n) holder.append(n); }).catch((e) => holder.append(h('div', { class: 'muted' }, `Could not load ${s.id}: ${e.message}`)));
      }
      wrap.append(sect('Links',
        h('div', { class: 'muted' }, `Links from this entry (${doc.links().size})`), h('div', { class: 'stack', style: { gap: '2px', marginBottom: '8px' } }, [...doc.links().values()].map((l) => h('a', { href: '#', class: l.exists ? '' : 'broken', onclick: (e) => { e.preventDefault(); l.exists ? app.openEntry(l.id) : toast('That entry no longer exists.', 'error'); } }, `${l.exists ? '' : '⚠ '}${l.title}`))),
        h('div', { class: 'muted' }, `Backlinks (${backlinks.items.length})`), h('div', { class: 'stack', style: { gap: '2px' } }, backlinks.items.length ? backlinks.items.map((b) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openEntry(b.id); } }, `${b.icon} ${b.title}`)) : h('span', { class: 'muted' }, 'Nothing links here yet.'))));
      clear(inspector).append(wrap);
    }
    const pendingFields = {};
    const flushFields = debounce(async () => { const values = { ...pendingFields }; for (const k of Object.keys(pendingFields)) delete pendingFields[k]; try { const r = await app.api.put(`/entries/${id}/fields`, { values }); data.fields = r.fields; } catch (e) { toast(e.message, 'error'); } }, 600);
    const setField = (fid, v) => { pendingFields[fid] = v; flushFields(); };
    function fieldEditor(f) {
      let input;
      switch (f.type) {
        case 'longtext': input = h('textarea', { rows: 3, oninput: (e) => setField(f.id, e.target.value) }, f.value ?? ''); break;
        case 'number': input = h('input', { type: 'number', step: 'any', value: f.value ?? '', oninput: (e) => setField(f.id, e.target.value === '' ? null : e.target.value) }); break;
        case 'url': input = h('input', { type: 'url', placeholder: 'https://', value: f.value ?? '', oninput: (e) => setField(f.id, e.target.value) }); break;
        case 'boolean': return h('label', { class: 'row', style: { marginBottom: '6px' } }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: !!f.value, onchange: (e) => setField(f.id, e.target.checked) }), f.name);
        case 'dropdown': input = h('select', { onchange: (e) => setField(f.id, e.target.value || null) }, h('option', { value: '' }, '(none)'), f.options.map((o) => h('option', { value: o, selected: o === f.value }, o))); break;
        case 'multiselect': { const cur = new Set(f.value || []); input = h('div', { class: 'stack', style: { gap: '2px' } }, f.options.map((o) => h('label', { class: 'row' }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: cur.has(o), onchange: (e) => { e.target.checked ? cur.add(o) : cur.delete(o); setField(f.id, [...cur]); } }), o))); break; }
        case 'entryref': {
          const holder = h('div'); input = holder;
          const make = (cur) => holder.append(entryPicker({ app, value: cur, placeholder: 'Find an entry…', exclude: id, onSelect: (it) => setField(f.id, it?.id ?? null) }));
          if (f.value) app.api.get(`/entries/resolve${app.api.qs({ ids: f.value })}`).then((r) => make(r.items[0]?.exists ? r.items[0] : null)); else make(null);
          break;
        }
        case 'imageref': {
          input = h('div', { class: 'stack' }, f.value && h('img', { src: app.api.assetUrl(f.value), alt: f.name, style: { maxWidth: '100%', borderRadius: '6px' } }),
            h('button', { class: 'btn', onclick: () => { const fi = h('input', { type: 'file', accept: 'image/*', onchange: async () => { const a = await app.api.upload(fi.files[0]); await app.api.put(`/entries/${id}/fields`, { values: { [f.id]: a.id } }); drawInspectorSoon(); } }); fi.click(); } }, f.value ? 'Replace image' : 'Choose image'),
            f.value && h('button', { class: 'btn ghost', onclick: async () => { await app.api.put(`/entries/${id}/fields`, { values: { [f.id]: null } }); drawInspectorSoon(); } }, 'Remove'));
          break;
        }
        case 'date': {
          const holder = h('div'); input = holder;
          dateEditor({ app, value: f.value, label: null }).then((ed) => {
            holder.append(ed.el);
            const save = debounce(async () => { const v = ed.getValue(); if (!v) return setField(f.id, null); if (ed.problem()) return; try { const r = await app.api.post('/calendars/format', v); setField(f.id, { ...v, display: r.display }); } catch { /* the editor shows the message */ } }, 500);
            ed.el.addEventListener('input', save); ed.el.addEventListener('change', save);
          }).catch(() => holder.append(h('span', { class: 'muted' }, 'Calendars unavailable')));
          break;
        }
        default: input = h('input', { type: 'text', value: f.value ?? '', oninput: (e) => setField(f.id, e.target.value) });
      }
      return h('label', { class: 'field', style: { marginBottom: '8px' } }, h('span', {}, f.name), input);
    }
    const drawInspectorSoon = debounce(async () => { if (S.destroyed) return; try { data = await app.api.get(`/entries/${id}`); } catch { return; } drawInspector(); }, 50);

    // ---------- bus ----------
    const onUpdated = (ev) => {
      const d = ev.detail || {};
      if (d.id === id || !d.id) return;
      if (d.title) doc.refreshLinkTitle(d.id, d.title);
    };
    const onDeleted = (ev) => {
      const d = ev.detail?.id; if (!d || d === id) return;
      doc.markLinkBroken(d);
    };
    app.bus.addEventListener('entry:updated', onUpdated); app.bus.addEventListener('entry:deleted', onDeleted);
    const onRelated = () => { if (!S.destroyed && el.isConnected && !el.classList.contains('hidden')) drawInspectorSoon(); };
    const relatedEvents = ['relationships:changed', 'family:changed', 'dynasty:changed', 'species:changed'];
    for (const ev of relatedEvents) app.bus.addEventListener(ev, onRelated);

    drawHead(); drawInspector();

    return {
      isDirty: dirty, duplicate,
      status: () => (S.metaDirty && doc.status() === 'saved' ? 'dirty' : doc.status()),
      async flush() { await doc.flush(); await flushFields.flush?.(); },
      undo: () => doc.undo(), redo: () => doc.redo(),
      onShow() { app.api.post(`/entries/${id}/opened`).catch(() => {}); },
      unmount() { S.destroyed = true; doc.destroy(); for (const ev of relatedEvents) app.bus.removeEventListener(ev, onRelated); app.bus.removeEventListener('entry:updated', onUpdated); app.bus.removeEventListener('entry:deleted', onDeleted); },
    };
  },
});
