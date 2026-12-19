import { h, clear } from '../../lib/dom.js';
import { registerInspectorSection } from '../../registry.js';
import { entryPicker } from '../../lib/pickers.js';
import { formDialog, toast } from '../../lib/dialogs.js';

const sect = (title, ...kids) => h('section', { class: 'insp-section' }, h('h4', {}, title), ...kids);
const link = (app, it, extra) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openEntry(it.id); } }, `${it.icon || ''} ${it.title}`, extra);
const refresh = (app, id) => { app.emit('entry:updated', { id }); };

/* ---- species entry: Subspecies + Members; also Parent species / inherited traits when it has a parent ---- */
registerInspectorSection({
  id: 'species-tree', order: 20, appliesTo: (e) => e.type === 'species',
  async render(entry, app) {
    const id = entry.id, wrap = h('div');
    async function draw() {
      const [subs, chain, members] = await Promise.all([app.api.get(`/species/${id}/subspecies`), app.api.get(`/species/${id}/parent-chain`), app.api.get(`/species/${id}/members?deep=1`)]);
      clear(wrap);
      // parent species + inherited traits
      const parentBox = h('div');
      if (chain.items.length) {
        const parent = chain.items.at(-1);
        parentBox.append(sect('Parent species',
          h('div', {}, chain.items.map((a, i) => [i ? ' › ' : '', link(app, a)])),
          h('div', { class: 'row', style: { marginTop: '6px' } }, h('button', { class: 'btn', onclick: async () => { await app.api.del(`/species/${parent.id}/subspecies/${id}`); draw(); app.emit('species:changed', {}); } }, 'Detach from parent'))));
        const inh = h('div', { class: 'stack', style: { gap: '8px' } }, h('span', { class: 'muted' }, 'Loading…'));
        parentBox.append(sect('Inherited traits', h('details', {}, h('summary', {}, `From ${chain.items.map((a) => a.title).join(' › ')}`), inh)));
        Promise.all([...chain.items].reverse().map((a) => app.api.get(`/entries/${a.id}`))).then((ds) => {
          clear(inh).append(...ds.map((d) => h('div', {}, h('strong', {}, `from ${d.entry.title}`),
            d.fields.filter((f) => f.value != null && f.value !== '' && !(Array.isArray(f.value) && !f.value.length)).map((f) => h('div', { class: 'muted' }, `${f.name}: ${typeof f.value === 'object' ? (f.value.display || JSON.stringify(f.value)) : f.value}`)),
            d.document.markdown && h('div', { class: 'muted', style: { whiteSpace: 'pre-wrap', marginTop: '4px' } }, d.document.markdown.replace(/\[\[([^\]|]*)\|[^\]]*\]\]/g, '$1').slice(0, 600) + (d.document.markdown.length > 600 ? '…' : '')))));
        }).catch(() => clear(inh).append('Could not load.'));
      }
      wrap.append(parentBox);
      // subspecies
      const picker = entryPicker({ app, types: ['species'], exclude: id, placeholder: 'Attach an existing species…', onSelect: async (it) => { if (!it) return; try { await app.api.post(`/species/${id}/subspecies`, { entryId: it.id }); draw(); app.emit('species:changed', {}); } catch (e) { toast(e.message, 'error'); } } });
      wrap.append(sect(`Subspecies (${subs.items.length})`,
        subs.items.length ? h('div', { class: 'stack', style: { gap: '2px', marginBottom: '6px' } }, subs.items.map((s) => h('div', { class: 'row' }, h('span', { class: 'grow' }, link(app, s)), h('button', { class: 'btn icon ghost', title: 'Detach', 'aria-label': `Detach ${s.title}`, onclick: async () => { await app.api.del(`/species/${id}/subspecies/${s.id}`); draw(); app.emit('species:changed', {}); } }, '✕')))) : h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'No subspecies yet.'),
        h('button', { class: 'btn', onclick: async () => { const v = await formDialog({ title: `New subspecies of ${entry.title}`, submitLabel: 'Create', fields: [{ name: 'title', label: 'Name', required: true }] }); if (!v) return; const r = await app.api.post(`/species/${id}/subspecies/new`, { title: v.title }); app.emit('entry:created', { id: r.id }); app.emit('species:changed', {}); app.openEntry(r.id, { newTab: true }); draw(); } }, '＋ New subspecies…'),
        h('div', { style: { marginTop: '6px' } }, picker)));
      // members
      const byS = new Map(); for (const m of members.items) { if (!byS.has(m.speciesTitle)) byS.set(m.speciesTitle, []); byS.get(m.speciesTitle).push(m); }
      const addPicker = entryPicker({ app, types: ['character'], placeholder: 'Add a character…', onSelect: async (it) => { if (!it) return; await app.api.post(`/entries/${it.id}/species`, { speciesEntryId: id }); draw(); } });
      wrap.append(sect(`Members (${members.items.length})`,
        members.items.length ? h('div', { class: 'stack', style: { gap: '4px', marginBottom: '6px' } }, [...byS].map(([sp, ms]) => h('div', {}, subs.items.length || sp !== entry.title ? h('div', { class: 'muted' }, `${sp} (${ms.length})`) : null, ms.map((m) => h('div', {}, link(app, m)))))) : h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'No characters of this species yet. Includes members of subspecies.'), addPicker));
    }
    await draw();
    return wrap;
  },
});

/* ---- characters: one or more species (hybrids) ---- */
registerInspectorSection({
  id: 'character-species', order: 19, appliesTo: (e) => e.type === 'character',
  async render(entry, app) {
    const id = entry.id, list = h('div', { class: 'stack', style: { gap: '4px', marginBottom: '6px' } }), wrap = sect('Species', list);
    function draw(items) {
      clear(list).append(...(items.length ? items.map((sp) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openEntry(sp.id); } }, `${sp.icon || ''} ${sp.path}`)),
        h('button', { class: 'btn icon ghost', title: 'Remove this species', 'aria-label': `Remove ${sp.title}`, onclick: async () => { const r = await app.api.del(`/entries/${id}/species/${sp.id}`); draw(r.items); app.emit('species:changed', {}); } }, '✕'))) : [h('div', { class: 'muted' }, 'None chosen yet.')]),
        ...(items.length > 1 ? [h('div', { class: 'muted' }, 'Hybrid: mixed heritage.')] : []));
    }
    draw((await app.api.get(`/entries/${id}/species`)).items);
    wrap.append(entryPicker({ app, types: ['species'], value: null, placeholder: 'Add a species or subspecies…', onSelect: async (it) => { if (!it) return; try { const r = await app.api.post(`/entries/${id}/species`, { speciesEntryId: it.id }); draw(r.items); app.emit('species:changed', {}); } catch (e) { toast(e.message, 'error'); } } }));
    return wrap;
  },
});
