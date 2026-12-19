import { h, clear } from '../lib/dom.js';
import { registerView, registerInspectorSection } from '../registry.js';
import { editDialog, entryLink, sectionHead, note, dynastyColor } from './parts/genealogyUi.js';
import { emptyState } from '../lib/dialogs.js';

const eid = (entry) => (entry.entry || entry);
const MEMBERSHIP = [['birth', 'By birth'], ['marriage', 'By marriage'], ['adoption', 'By adoption'], ['honorary', 'Honorary'], ['other', 'Other']];
const mLabel = (t) => MEMBERSHIP.find(([v]) => v === t)?.[1] || t;

// ------------------------------------------------------------------ inspector: Dynasties & titles (characters)
registerInspectorSection({
  id: 'dynasties', order: 35, appliesTo: (entry) => eid(entry).type === 'character',
  render(entry, app) {
    const e = eid(entry), box = h('div', { class: 'insp-section' });
    async function load() {
      clear(box);
      box.append(sectionHead('Dynasties & titles', h('button', { class: 'btn', onclick: () => joinDynasty(app, e, load) }, '＋ Join dynasty')));
      try {
        const [{ items: dyn }, { items: recs }] = await Promise.all([app.api.get(`/characters/${e.id}/dynasties`), app.api.get(`/characters/${e.id}/succession`)]);
        if (!dyn.length && !recs.length) { box.append(note('Not part of a dynasty and holds no titles.')); return; }
        dyn.forEach((d) => box.append(h('div', { class: 'row' }, h('span', { style: { width: '10px', height: '10px', borderRadius: '3px', background: dynastyColor(d.dynastyId), display: 'inline-block' } }),
          h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); app.openTab('dynasties', { id: d.dynastyId }, { title: 'Dynasties' }); } }, d.name), h('span', { class: 'badge' }, mLabel(d.membershipType)))));
        recs.forEach((r) => box.append(h('div', { class: 'muted' }, `👑 ${r.title || 'Title'} — ${r.role}${r.startDate ? `, from ${r.startDate.display}` : ''}${r.endDate ? ` to ${r.endDate.display}` : ''}`)));
      } catch (err) { box.append(h('div', { class: 'banner error' }, err.message)); }
    }
    load();
    return box;
  },
});

async function joinDynasty(app, e, done) {
  const { items } = await app.api.get('/dynasties');
  if (!items.length) return app.toast('Create a dynasty first (Dynasties in the sidebar).', 'info');
  await editDialog(app, {
    title: `Add ${e.title} to a dynasty`, submitLabel: 'Add',
    fields: [{ name: 'dynastyId', label: 'Dynasty', type: 'select', options: items.map((d) => ({ value: d.id, label: d.name })) }, { name: 'membershipType', label: 'Membership', type: 'select', options: MEMBERSHIP.map(([value, label]) => ({ value, label })) },
      { name: 'startDate', label: 'Joined (optional)', type: 'date' }, { name: 'endDate', label: 'Left (optional)', type: 'date' }],
    onSubmit: async (v) => { await app.api.post(`/dynasties/${v.dynastyId}/members`, { characterId: e.id, membershipType: v.membershipType, startDate: v.startDate, endDate: v.endDate }); app.emit('dynasty:changed', {}); done(); },
  });
}

// ------------------------------------------------------------------ workspace
registerView({
  kind: 'dynasties', title: 'Dynasties', icon: '🛡️', singleton: true,
  async mount(el, tab, app) {
    const st = { list: [], id: tab.params.id || null, detail: null };
    const side = h('div', { style: { width: '250px', flex: 'none' } });
    const main = h('div', { class: 'grow', style: { minWidth: 0 } });
    el.append(h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '20px' } }, side, main));

    async function loadList() {
      st.list = (await app.api.get('/dynasties')).items;
      if (st.id && !st.list.some((d) => d.id === st.id)) st.id = null;
      if (!st.id && st.list.length) st.id = st.list[0].id;
      clear(side).append(h('div', { class: 'row spread', style: { marginBottom: '8px' } }, h('h2', {}, 'Dynasties'), h('button', { class: 'btn primary', onclick: createDynasty }, '＋ New')),
        st.list.length ? h('div', { role: 'list' }, st.list.map((d) => h('button', { role: 'listitem', class: `nav-item ${d.id === st.id ? 'active' : ''}`, onclick: () => { st.id = d.id; loadList().then(loadDetail); } },
          h('span', { style: { width: '12px', height: '12px', borderRadius: '3px', background: dynastyColor(d.id), display: 'inline-block' }, 'aria-hidden': 'true' }), h('span', {}, d.name), h('span', { class: 'count' }, d.memberCount)))) : note('No dynasties yet.'));
    }
    async function createDynasty() {
      let newId = null;
      const ok = await editDialog(app, { title: 'New dynasty', submitLabel: 'Create', wide: true, fields: dynastyFields(null), onSubmit: async (v) => { newId = (await app.api.post('/dynasties', toBody(v))).id; } });
      if (ok) { st.id = newId; await loadList(); await loadDetail(); }
    }
    const dynastyFields = (d) => [
      { name: 'name', label: 'Name', value: d?.name, required: true }, { name: 'description', label: 'Description', type: 'textarea', value: d?.description },
      { name: 'founder', label: 'Founder', type: 'entry', entryTypes: ['character'], value: d?.founder?.exists ? d.founder : null },
      { name: 'originDate', label: 'Origin date (optional)', type: 'date', value: d?.originDate },
      { name: 'history', label: 'History entry (optional)', type: 'entry', value: d?.history?.exists ? d.history : null, hint: 'An entry that tells this dynasty’s story.' },
    ];
    const toBody = (v) => ({ name: v.name, description: v.description, founderId: v.founder, originDate: v.originDate, historyEntryId: v.history });

    async function loadDetail() {
      clear(main);
      if (!st.id) { main.append(emptyState('🛡️', 'No dynasties yet', 'Create a dynasty to track its members, rulers and family tree.', h('button', { class: 'btn primary', onclick: createDynasty }, 'Create dynasty'))); return; }
      const d = st.detail = await app.api.get(`/dynasties/${st.id}`);
      const color = dynastyColor(d.id);
      const coat = d.coatOfArmsAssetId ? h('img', { src: app.api.assetUrl(d.coatOfArmsAssetId), alt: `${d.name} coat of arms`, style: { width: '84px', height: '84px', objectFit: 'contain', borderRadius: '8px', border: `2px solid ${color}`, background: 'var(--surface-raised)' } }) : null;
      const fileInput = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: async () => { const f = fileInput.files[0]; if (!f) return; try { const a = await app.api.upload(f); await app.api.patch(`/dynasties/${d.id}`, { coatOfArmsAssetId: a.id }); loadDetail(); } catch (e) { app.toast(e.message, 'error'); } } });
      main.append(
        h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '16px' } }, coat, h('div', { class: 'grow' },
          h('h1', { style: { borderBottom: `4px solid ${color}`, display: 'inline-block' } }, d.name),
          h('div', { class: 'muted' }, [d.founder?.exists && 'Founded by ', d.originDate && `· origin ${d.originDate.display}`].filter(Boolean)), d.founder?.exists && entryLink(app, d.founder),
          d.history?.exists && h('div', {}, h('span', { class: 'muted' }, 'History: '), entryLink(app, d.history)), d.description && h('p', {}, d.description)),
        h('div', { class: 'stack' }, h('button', { class: 'btn', onclick: () => editDynasty(d) }, 'Edit'), h('button', { class: 'btn', onclick: () => fileInput.click() }, d.coatOfArmsAssetId ? 'Change crest' : 'Add crest'),
          h('button', { class: 'btn', onclick: () => app.openTab('family-trees', { dynastyId: d.id }, { title: 'Family Trees' }) }, '🌳 Family tree'), h('button', { class: 'btn danger', onclick: () => removeDynasty(d) }, 'Delete'), fileInput)),
        h('hr', { class: 'ornament' }),
        h('div', { class: 'row spread' }, h('h3', {}, `Members (${d.members.length})`), h('button', { class: 'btn primary', onclick: () => memberDialog(d, null) }, '＋ Add member')),
        d.members.length ? h('table', { class: 'data' }, h('thead', {}, h('tr', {}, ['Character', 'Membership', 'From', 'Until', 'Notes', ''].map((x) => h('th', { scope: 'col' }, x)))),
          h('tbody', {}, d.members.map((m) => h('tr', {}, h('td', {}, entryLink(app, m.character), m.character.isDeceased && h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'deceased')), h('td', {}, mLabel(m.membershipType)), h('td', {}, m.startDate?.display || ''), h('td', {}, m.endDate?.display || ''), h('td', {}, m.notes),
            h('td', {}, h('button', { class: 'btn ghost', onclick: () => memberDialog(d, m) }, 'Edit'), h('button', { class: 'btn ghost', 'aria-label': `Remove ${m.character.title} from dynasty`, onclick: () => removeMember(d, m) }, '✕')))))) : note('No members yet. Add characters to build this dynasty.'),
        h('h3', { style: { marginTop: '20px' } }, 'Rulers & titles'),
        d.rulers.length ? h('ul', {}, d.rulers.map((r) => h('li', {}, r.character ? entryLink(app, r.character) : 'Interregnum', ` — ${r.title || 'title'} (${r.role})`, r.startDate ? `, ${r.startDate.display}` : '', r.endDate ? ` – ${r.endDate.display}` : ''))) : note('No succession records link to this dynasty. Add them in Succession.'));
    }
    async function editDynasty(d) { await editDialog(app, { title: `Edit ${d.name}`, wide: true, fields: dynastyFields(d), onSubmit: async (v) => { await app.api.patch(`/dynasties/${d.id}`, toBody(v)); } }) && (await loadList(), await loadDetail()); }
    async function removeDynasty(d) {
      if (!await app.confirm({ title: 'Delete dynasty', message: `Delete “${d.name}”? Its ${d.members.length} member(s) are kept as characters; only the dynasty and its membership records are removed.`, confirmLabel: 'Delete dynasty', danger: true })) return;
      await app.api.del(`/dynasties/${d.id}`); st.id = null; app.emit('dynasty:changed', {}); await loadList(); await loadDetail();
    }
    async function memberDialog(d, m) {
      const ok = await editDialog(app, {
        title: m ? `Edit ${m.character.title}` : `Add member to ${d.name}`, submitLabel: m ? 'Save' : 'Add member', wide: true,
        fields: [m ? { name: 'x', label: 'Character', type: 'select', options: [{ value: '', label: m.character.title }] } : { name: 'character', label: 'Character', type: 'entry', entryTypes: ['character'], required: true },
          { name: 'membershipType', label: 'Membership', type: 'select', value: m?.membershipType || 'birth', options: MEMBERSHIP.map(([value, label]) => ({ value, label })) },
          { name: 'startDate', label: 'Member from (optional)', type: 'date', value: m?.startDate }, { name: 'endDate', label: 'Member until (optional)', type: 'date', value: m?.endDate }, { name: 'notes', label: 'Notes', type: 'textarea', value: m?.notes }],
        onSubmit: async (v) => {
          if (m) await app.api.patch(`/dynasties/${d.id}/members/${m.characterId}/${m.membershipType}`, { membershipType: v.membershipType, startDate: v.startDate, endDate: v.endDate, notes: v.notes });
          else await app.api.post(`/dynasties/${d.id}/members`, { characterId: v.character, membershipType: v.membershipType, startDate: v.startDate, endDate: v.endDate, notes: v.notes });
        },
      });
      if (ok) { app.emit('dynasty:changed', {}); await loadList(); await loadDetail(); }
    }
    async function removeMember(d, m) {
      if (!await app.confirm({ title: 'Remove member', message: `Remove ${m.character.title} from ${d.name}? The character is kept.`, confirmLabel: 'Remove', danger: true })) return;
      await app.api.del(`/dynasties/${d.id}/members/${m.characterId}/${m.membershipType}`); app.emit('dynasty:changed', {}); await loadList(); await loadDetail();
    }

    await loadList(); await loadDetail();
    return { onParams(p) { if (p.id) { st.id = p.id; loadList().then(loadDetail); } } };
  },
});
