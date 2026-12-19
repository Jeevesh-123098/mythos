import { h, clear } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { flatten, appliesLabel } from '../lib/categories.js';
import { modal } from '../lib/dialogs.js';
import { formDialog, confirmDialog, promptDialog, toast, menu } from '../lib/dialogs.js';

/** Categories, folders, tags and custom entry types (UI-08). */
export default registerView({
  kind: 'organize', title: 'Categories & Folders', icon: '🗂️', singleton: true,
  async mount(el, tab, app) {
    let section = 'categories';
    const nav = h('div', { class: 'row', role: 'tablist' });
    const body = h('div');
    el.append(h('h2', {}, 'Organize'), h('p', { class: 'muted' }, 'Categories describe what an entry is about, and each one only accepts the entry types it applies to (a character can’t be filed under Geography). Subcategories narrow things down. Folders are your own filing structure. Tags are free labels. Deleting any of them never deletes entries.'), nav, h('hr', { class: 'ornament' }), body);

    const tree = flatten;

    async function drawTree(path, label) {
      const { items } = await app.api.get(`/${path}`);
      clear(body).append(h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: () => add(null) }, `＋ New ${label}`)));
      if (!items.length) body.append(h('p', { class: 'muted' }, `No ${path} yet.`));
      const list = h('div', { class: 'entry-list' });
      for (const n of tree(items)) list.append(h('div', { class: 'item', style: { paddingLeft: `${8 + n.depth * 22}px` } },
        h('span', { 'aria-hidden': 'true' }, n.depth ? '└' : '▣'),
        h('a', { href: '#', class: 'grow', onclick: (e) => { e.preventDefault(); app.openTab('entries', { [path === 'categories' ? 'categoryId' : 'folderId']: n.id }, { title: n.name }); } }, n.name),
        path === 'categories' && h('span', { class: 'muted', style: { fontSize: '12px' }, title: n.appliesTo.length ? 'Set on this category' : (n.effectiveApplies.length ? 'Inherited from the parent category' : '') }, `for ${appliesLabel(n, app.types)}${!n.appliesTo.length && n.effectiveApplies.length ? ' (inherited)' : ''}`),
        h('span', { class: 'badge' }, path === 'categories' && n.totalCount !== n.count ? `${n.count} here · ${n.totalCount} incl. sub` : `${n.count} entries`),
        path === 'categories' && h('button', { class: 'btn ghost', onclick: () => editApplies(n) }, 'Applies to…'),
        h('button', { class: 'btn ghost', onclick: () => add(n.id) }, '＋ Sub'),
        h('button', { class: 'btn ghost', onclick: async () => { const v = await promptDialog({ title: `Rename ${label}`, label: 'Name', value: n.name }); if (v) { await app.api.patch(`/${path}/${n.id}`, { name: v }); draw(); } } }, 'Rename'),
        h('button', { class: 'btn ghost', onclick: (e) => menu(e.currentTarget, [{ label: '(top level)', onClick: () => move(n, null) }, ...items.filter((o) => o.id !== n.id).map((o) => ({ label: o.name, onClick: () => move(n, o.id) }))]) }, 'Move…'),
        h('button', { class: 'btn ghost', style: { color: 'var(--danger)' }, onclick: async () => { if (await confirmDialog({ title: `Delete ${label}?`, danger: true, confirmLabel: 'Delete', message: `“${n.name}” is removed. Its ${n.count} entries stay in your world and become unassigned; sub-${path} move up one level.` })) { await app.api.del(`/${path}/${n.id}`); draw(); } } }, 'Delete')));
      body.append(list);
      function editApplies(n) {
        const groups = [['characters', 'Characters'], ['places', 'Places'], ['organizations', 'Organizations'], ['events', 'Events'], ['other', 'Other']];
        const start = n.appliesTo.length ? n.appliesTo : n.effectiveApplies; // an unset subcategory shows what it inherits
        const on = new Set(app.types.filter((t) => !start.length || start.includes(t.key) || start.includes(`@${t.group}`)).map((t) => t.key));
        const boxes = app.types.map((t) => h('label', { class: 'row', style: { margin: '2px 0' } }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: on.has(t.key), onchange: (e) => { if (e.target.checked) on.add(t.key); else on.delete(t.key); } }), `${t.icon} ${t.label}`));
        const m = modal({ title: `“${n.name}” applies to…`, content: h('div', { class: 'stack' },
          h('p', { class: 'muted', style: { margin: 0 } }, 'Entries can only be filed in this category (and its subcategories) if their type is ticked. A subcategory starts with its parent’s types. Entries already filed here are not moved.'),
          ...boxes), footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
            // collapse a whole navigation group into its "@group" token so new custom types in that group fit automatically
            const list = new Set(on);
            for (const [g] of groups) { const ts = app.types.filter((t) => t.group === g); if (ts.length && ts.every((t) => list.has(t.key) || list.has(`@${g}`))) { ts.forEach((t) => list.delete(t.key)); list.add(`@${g}`); } }
            const all = app.types.every((t) => list.has(t.key) || list.has(`@${t.group}`));
            try { await app.api.patch(`/categories/${n.id}`, { appliesTo: all ? (n.parentId ? [...new Set(app.types.map((t) => `@${t.group}`))] : []) : [...list] }); m.close(); draw(); } catch (e) { toast(e.message, 'error'); } } }, 'Save')] });
      }
      async function add(parentId) { const v = await promptDialog({ title: `New ${label}`, label: 'Name' }); if (v) { await app.api.post(`/${path}`, { name: v, parentId }); draw(); } }
      async function move(n, parentId) { try { await app.api.patch(`/${path}/${n.id}`, { parentId }); draw(); } catch (e) { toast(e.message, 'error'); } }
    }

    async function drawTags() {
      const { items } = await app.api.get('/tags');
      clear(body).append(h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: async () => { const v = await promptDialog({ title: 'New tag', label: 'Name' }); if (v) { try { await app.api.post('/tags', { name: v }); draw(); } catch (e) { toast(e.message, 'error'); } } } }, '＋ New tag')));
      if (!items.length) body.append(h('p', { class: 'muted' }, 'No tags yet. Add tags from an entry’s inspector.'));
      body.append(h('div', { class: 'entry-list' }, items.map((t) => h('div', { class: 'item' },
        h('input', { type: 'color', value: t.color || '#a77b3b', 'aria-label': `Color for ${t.name}`, style: { width: '34px', padding: 0, minHeight: '26px' }, onchange: (e) => app.api.patch(`/tags/${t.id}`, { color: e.target.value }) }),
        h('a', { href: '#', class: 'grow', onclick: (e) => { e.preventDefault(); app.openTab('entries', { tagId: t.id }, { title: `#${t.name}` }); } }, t.name), h('span', { class: 'badge' }, `${t.count} entries`),
        h('button', { class: 'btn ghost', onclick: async () => { const v = await promptDialog({ title: 'Rename tag', label: 'Name', value: t.name }); if (v) { try { await app.api.patch(`/tags/${t.id}`, { name: v }); draw(); } catch (e) { toast(e.message, 'error'); } } } }, 'Rename'),
        h('button', { class: 'btn ghost', onclick: (e) => menu(e.currentTarget, items.filter((o) => o.id !== t.id).map((o) => ({ label: `Merge into “${o.name}”`, onClick: async () => { if (await confirmDialog({ title: 'Merge tags?', message: `All entries tagged “${t.name}” will be tagged “${o.name}” instead.`, confirmLabel: 'Merge' })) { await app.api.post(`/tags/${t.id}/merge`, { intoId: o.id }); draw(); } } }))) }, 'Merge…'),
        h('button', { class: 'btn ghost', style: { color: 'var(--danger)' }, onclick: async () => { if (await confirmDialog({ title: 'Delete tag?', danger: true, confirmLabel: 'Delete', message: `“${t.name}” is removed from ${t.count} entries.` })) { await app.api.del(`/tags/${t.id}`); draw(); } } }, 'Delete')))));
    }

    async function drawTypes() {
      const { items } = await app.api.get('/entry-types');
      clear(body).append(h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: async () => {
        const v = await formDialog({ title: 'New entry type', fields: [{ name: 'label', label: 'Name (singular)', required: true, placeholder: 'e.g. Spell' }, { name: 'plural', label: 'Plural', placeholder: 'Spells' }, { name: 'icon', label: 'Icon (an emoji)', value: '📜' }, { name: 'group', label: 'Show under', type: 'select', value: 'other', options: ['characters', 'places', 'organizations', 'events', 'other'].map((g) => ({ value: g, label: g })) }] });
        if (v) { await app.api.post('/entry-types', v); await app.reloadTypes(); draw(); }
      } }, '＋ New entry type')), h('div', { class: 'entry-list' }, items.map((t) => h('div', { class: 'item' }, h('span', { class: 'typeicon' }, t.icon), h('strong', { class: 'grow' }, t.label, t.builtIn && h('span', { class: 'badge', style: { marginLeft: '8px' } }, 'built in')), h('span', { class: 'badge' }, `${t.count} entries`),
        h('button', { class: 'btn ghost', onclick: async () => { const v = await formDialog({ title: 'Edit entry type', fields: [{ name: 'label', label: 'Name', value: t.label, required: true }, { name: 'plural', label: 'Plural', value: t.plural }, { name: 'icon', label: 'Icon', value: t.icon }] }); if (v) { await app.api.patch(`/entry-types/${t.key}`, v); await app.reloadTypes(); draw(); } } }, 'Edit'),
        !t.builtIn && h('button', { class: 'btn ghost', style: { color: 'var(--danger)' }, onclick: async () => { try { await app.api.del(`/entry-types/${t.key}`); await app.reloadTypes(); draw(); } catch (e) { toast(e.message, 'error'); } } }, 'Delete')))));
    }

    function draw() {
      clear(nav).append(...[['categories', 'Categories'], ['folders', 'Folders'], ['tags', 'Tags'], ['types', 'Entry types']].map(([k, l]) => h('button', { class: `btn ${section === k ? 'active' : ''}`, role: 'tab', 'aria-selected': section === k, onclick: () => { section = k; draw(); } }, l)));
      return section === 'categories' ? drawTree('categories', 'category') : section === 'folders' ? drawTree('folders', 'folder') : section === 'tags' ? drawTags() : drawTypes();
    }
    await draw();
    return { onShow: draw };
  },
});
