import { h, clear } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { entryPicker } from '../lib/pickers.js';
import { emptyState } from '../lib/dialogs.js';
import { editDialog, entryLink, note, dynastyColor } from './parts/genealogyUi.js';

const ROLES = [['ruler', 'Ruler'], ['co-ruler', 'Co-ruler'], ['regent', 'Regent'], ['claimant', 'Claimant'], ['interregnum', 'Interregnum (vacant)']];
const TYPES = ['created', 'hereditary', 'election', 'conquest', 'appointment', 'usurpation', 'regency', 'other'];
const STATUSES = ['established', 'disputed', 'claimed', 'contested'];
const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);

registerView({
  kind: 'succession', title: 'Succession', icon: '👑', singleton: true,
  async mount(el, tab, app) {
    const st = { titles: [], id: null, data: null };
    const side = h('div', { style: { width: '250px', flex: 'none' } });
    const main = h('div', { class: 'grow', style: { minWidth: 0 } });
    el.append(h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '20px' } }, side, main));

    async function loadTitles() {
      st.titles = (await app.api.get('/titles')).items;
      if (st.id && !st.titles.some((t) => t.id === st.id)) st.id = null;
      if (!st.id && st.titles.length) st.id = st.titles[0].id;
      clear(side).append(h('div', { class: 'row spread', style: { marginBottom: '8px' } }, h('h2', {}, 'Titles'), h('button', { class: 'btn primary', onclick: () => titleDialog(null) }, '＋ New')),
        ...(st.titles.length ? st.titles.map((t) => h('button', { class: `nav-item ${t.id === st.id ? 'active' : ''}`, onclick: () => { st.id = t.id; loadTitles().then(loadMain); } }, h('span', { 'aria-hidden': 'true' }, '👑'), h('span', {}, t.name), h('span', { class: 'count' }, t.recordCount))) : [note('No titles yet.')]));
    }
    async function titleDialog(t) {
      let id = t?.id;
      const ok = await editDialog(app, { title: t ? 'Edit title' : 'New royal title', submitLabel: t ? 'Save' : 'Create', fields: [
        { name: 'name', label: 'Title (e.g. King of Vale)', value: t?.name, required: true }, { name: 'realm', label: 'Realm (optional)', type: 'entry', value: t?.realm?.exists ? t.realm : null, hint: 'A kingdom, location or organization this title rules.' }, { name: 'description', label: 'Description', type: 'textarea', value: t?.description }],
      onSubmit: async (v) => { const body = { name: v.name, realmEntryId: v.realm, description: v.description }; if (t) await app.api.patch(`/titles/${t.id}`, body); else id = (await app.api.post('/titles', body)).id; } });
      if (ok) { st.id = id; await loadTitles(); await loadMain(); }
    }
    async function deleteTitle(title) {
      const n = st.data.records.length;
      if (!await app.confirm({ title: 'Delete title', message: `Delete “${title.name}”${n ? ` and its ${n} succession record(s)` : ''}? Characters are kept.`, confirmLabel: 'Delete title', danger: true })) return;
      await app.api.del(`/titles/${title.id}${n ? '?force=1' : ''}`); st.id = null; await loadTitles(); await loadMain();
    }

    let mainSeq = 0;
    async function loadMain() {
      const my = ++mainSeq;
      if (!st.id) { clear(main); main.append(emptyState('👑', 'No titles yet', 'Create a royal title, then record who held it and when.', h('button', { class: 'btn primary', onclick: () => titleDialog(null) }, 'Create a title'))); return; }
      const d = await app.api.get(`/titles/${st.id}/succession`);
      const dynasties = (await app.api.get('/dynasties')).items;
      if (my !== mainSeq) return; // a newer refresh is already running
      st.data = d; clear(main);
      const recById = new Map(d.records.map((r) => [r.id, r]));
      // proportional bars when dates share a calendar
      const cal = d.records.find((r) => r.startDate?.sortKey != null)?.startDate.calendarId;
      const dated = d.records.filter((r) => r.startDate?.sortKey != null && r.startDate.calendarId === cal);
      const lo = Math.min(...dated.map((r) => r.startDate.sortKey)), hi = Math.max(...dated.map((r) => (r.endDate?.range?.end ?? r.startDate.range.end)));
      const bar = (r) => {
        if (!dated.includes(r) || !(hi > lo)) return h('td', {}, '');
        const s0 = r.startDate.sortKey, e0 = r.endDate?.range?.end ?? hi;
        return h('td', { style: { width: '22%' } }, h('div', { style: { position: 'relative', height: '12px', background: 'var(--paper2)', borderRadius: '6px' }, role: 'img', 'aria-label': `${r.startDate.display} to ${r.endDate?.display || 'ongoing'}` },
          h('div', { style: { position: 'absolute', left: `${((s0 - lo) / (hi - lo)) * 100}%`, width: `${Math.max(1.5, ((e0 - s0) / (hi - lo)) * 100)}%`, top: 0, bottom: 0, borderRadius: '6px', background: r.dynastyId ? dynastyColor(r.dynastyId) : 'var(--gold)', opacity: r.role === 'ruler' ? 1 : 0.55, border: r.endDate ? 'none' : '1px dashed var(--ink)' } })));
      };
      const warn = d.warnings.length ? h('div', { class: 'banner', role: 'region', 'aria-label': 'Succession warnings', style: { flexDirection: 'column', alignItems: 'flex-start' } },
        h('strong', {}, `${d.warnings.length} note${d.warnings.length > 1 ? 's' : ''} about this line`), h('ul', { style: { margin: '4px 0 0', paddingLeft: '20px' } }, d.warnings.map((w) => h('li', {}, w.level === 'warning' ? '⚠ ' : 'ℹ ', w.message)))) : null;
      const linkFrom = (r) => d.links.filter((l) => l.fromId === r.id);
      main.append(
        h('div', { class: 'row spread' }, h('div', {}, h('h1', {}, d.title.name), d.title.realm?.exists && h('div', { class: 'muted' }, 'Realm: ', entryLink(app, d.title.realm)), d.title.description && h('p', {}, d.title.description)),
          h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => titleDialog(st.titles.find((t) => t.id === st.id)) }, 'Edit title'), h('button', { class: 'btn danger', onclick: () => deleteTitle(d.title) }, 'Delete'), h('button', { class: 'btn primary', onclick: () => recordDialog(null) }, '＋ Add ruler'))),
        warn,
        d.records.length ? h('table', { class: 'data', style: { marginTop: '12px' } }, h('caption', { class: 'sr-only' }, `Rulers of ${d.title.name} in order`),
          h('thead', {}, h('tr', {}, ['#', 'Holder', 'Role', 'Reign', 'Timeline', 'How', 'House', ''].map((x) => h('th', { scope: 'col' }, x)))),
          h('tbody', {}, d.records.map((r, i) => h('tr', {}, h('td', {}, i + 1),
            h('td', {}, r.character ? entryLink(app, r.character) : h('em', {}, 'Vacant (interregnum)'), r.status !== 'established' && h('span', { class: 'badge warn', style: { marginLeft: '6px' } }, r.status), linkFrom(r).map((l) => h('div', { class: 'muted' }, `→ succeeded by ${recById.get(l.toId)?.character?.title || 'interregnum'} `, h('button', { class: 'btn ghost', 'aria-label': 'Remove succession link', onclick: async () => { await app.api.del(`/succession/links/${l.fromId}/${l.toId}`); loadMain(); } }, '✕')))),
            h('td', {}, ROLES.find(([v]) => v === r.role)?.[1]), h('td', {}, r.startDate ? r.startDate.display : h('span', { class: 'badge warn' }, 'date unknown'), r.endDate ? ` – ${r.endDate.display}` : r.startDate ? ' – ongoing / unknown' : ''), bar(r),
            h('td', {}, cap(r.type)), h('td', {}, r.dynastyName ? h('span', { style: { borderLeft: `6px solid ${dynastyColor(r.dynastyId)}`, paddingLeft: '6px' } }, r.dynastyName) : ''),
            h('td', {}, h('button', { class: 'btn ghost', onclick: () => recordDialog(r) }, 'Edit'), h('button', { class: 'btn ghost', title: 'Link to the next holder', onclick: () => linkDialog(r) }, '→'), h('button', { class: 'btn ghost', 'aria-label': 'Delete record', onclick: () => removeRecord(r) }, '✕')))))) : note('No rulers recorded for this title yet.'),
        lineSection(d));
    }

    function lineSection(d) {
      const holder = [...d.records].reverse().find((r) => r.character && !r.endDate && ['ruler', 'co-ruler'].includes(r.role)) || [...d.records].reverse().find((r) => r.character && r.role === 'ruler');
      const out = h('div', {}), picker = entryPicker({ app, types: ['character'], value: holder?.character || null, placeholder: 'Character whose heirs to list…' });
      async function show() {
        const id = picker.getValue(); clear(out);
        if (!id) return out.append(note('Choose a character.'));
        const r = await app.api.get(`/succession/line${app.api.qs({ characterId: id, limit: 20 })}`);
        out.append(r.items.length ? h('ol', {}, r.items.map((x) => h('li', {}, entryLink(app, x), x.birth ? h('span', { class: 'muted' }, ` · born ${x.birth}`) : h('span', { class: 'muted' }, ' · birth unknown')))) : note(`No descendants recorded for ${r.holder.title}. Add children in the Family section of their entry.`));
      }
      const box = h('div', { style: { marginTop: '24px' } }, h('h3', {}, 'Line of succession'), note('Primogeniture from the family tree: children in birth order (earliest first), then their descendants. A child’s birth date is the start date of the biological-parent link.'),
        h('div', { class: 'row', style: { margin: '8px 0' } }, h('div', { style: { width: '300px' } }, picker), h('button', { class: 'btn', onclick: show }, 'Show heirs')), out);
      if (holder) show();
      return box;
    }

    async function recordDialog(r) {
      const dynasties = (await app.api.get('/dynasties')).items;
      const ok = await editDialog(app, { title: r ? 'Edit record' : `Add ruler of ${st.data.title.name}`, submitLabel: r ? 'Save' : 'Add', wide: true,
        description: 'Leave dates blank if unknown; Mythos will flag overlaps and gaps but never blocks you from saving.',
        fields: [
          { name: 'character', label: 'Holder (not needed for an interregnum)', type: 'entry', entryTypes: ['character'], value: r?.character || null },
          { name: 'role', label: 'Role', type: 'select', value: r?.role || 'ruler', options: ROLES.map(([value, label]) => ({ value, label })) },
          { name: 'type', label: 'How they took the title', type: 'select', value: r?.type || 'hereditary', options: TYPES.map((v) => ({ value: v, label: v === 'created' ? 'Title created / established (first holder)' : cap(v) })) },
          { name: 'status', label: 'Status', type: 'select', value: r?.status || 'established', options: STATUSES.map((v) => ({ value: v, label: cap(v) })) },
          { name: 'dynastyId', label: 'Dynasty', type: 'select', value: r?.dynastyId || '', options: [{ value: '', label: '(none)' }, ...dynasties.map((x) => ({ value: x.id, label: x.name }))] },
          { name: 'startDate', label: 'Reign began (optional)', type: 'date', value: r?.startDate }, { name: 'endDate', label: 'Reign ended (optional)', type: 'date', value: r?.endDate },
          { name: 'notes', label: 'Notes', type: 'textarea', value: r?.notes }],
        onSubmit: async (v) => {
          const body = { titleId: st.id, characterId: v.character, role: v.role, type: v.type, status: v.status, dynastyId: v.dynastyId || null, startDate: v.startDate, endDate: v.endDate, notes: v.notes };
          if (r) await app.api.patch(`/succession/${r.id}`, body); else await app.api.post('/succession', body);
        } });
      if (ok) { app.emit('dynasty:changed', {}); await loadTitles(); await loadMain(); }
    }
    async function linkDialog(r) {
      const others = st.data.records.filter((x) => x.id !== r.id);
      if (!others.length) return app.toast('Add another record to link to.', 'info');
      const ok = await editDialog(app, { title: `Who succeeded ${r.character?.title || 'the interregnum'}?`, submitLabel: 'Link', fields: [
        { name: 'to', label: 'Next holder', type: 'select', options: others.map((x) => ({ value: x.id, label: `${x.character?.title || 'Interregnum'}${x.startDate ? ` (${x.startDate.display})` : ''}` })) },
        { name: 'notes', label: 'Notes', type: 'textarea' }], onSubmit: async (v) => { await app.api.post('/succession/links', { fromId: r.id, toId: v.to, notes: v.notes }); } });
      if (ok) loadMain();
    }
    async function removeRecord(r) {
      if (!await app.confirm({ title: 'Delete record', message: `Delete this record for ${r.character?.title || 'the interregnum'}? The character is kept.`, confirmLabel: 'Delete', danger: true })) return;
      await app.api.del(`/succession/${r.id}`); await loadTitles(); await loadMain();
    }
    const refresh = () => { loadTitles().then(loadMain); };
    app.bus.addEventListener('dynasty:changed', refresh);
    await loadTitles(); await loadMain();
    return { onShow: refresh, unmount() { app.bus.removeEventListener('dynasty:changed', refresh); } };
  },
});
