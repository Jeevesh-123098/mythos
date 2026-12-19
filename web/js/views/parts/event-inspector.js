import { h, clear } from '../../lib/dom.js';
import { entryPicker } from '../../lib/pickers.js';
import { dateEditor } from '../../lib/dateEditor.js';
import { registerInspectorSection } from '../../registry.js';

const EVENT_TYPES = ['battle', 'war', 'treaty', 'coronation', 'birth', 'death', 'founding', 'disaster', 'discovery', 'ritual', 'other'];
const idOf = (entry) => (entry.entry || entry).id;
const typeOf = (entry) => (entry.entry || entry).type;

/** Inspector section for entries of type 'event': structured date, participants and locations. */
registerInspectorSection({
  id: 'event-details', order: 20,
  appliesTo: (entry) => typeOf(entry) === 'event',
  async render(entry, app) {
    const id = idOf(entry);
    let ev = await app.api.get(`/events/by-entry/${id}`);
    const box = h('div', { class: 'insp-section' });
    let start, end, participants = [], locations = [];
    const err = h('div', { class: 'banner error hidden', role: 'alert' });

    async function build() {
      participants = ev.participants.map((p) => ({ ...p })); locations = ev.locations.map((l) => ({ ...l }));
      start = await dateEditor({ app, value: ev.startDate, label: 'Starts' });
      end = await dateEditor({ app, value: ev.endDate, label: 'Ends (optional)' });
      const type = h('select', { 'aria-label': 'Event type' }, EVENT_TYPES.map((t) => h('option', { value: t, selected: t === ev.eventType }, t[0].toUpperCase() + t.slice(1))));
      const desc = h('input', { type: 'text', value: ev.dateDescription, placeholder: 'Date in words (optional), e.g. "the winter after the plague"', 'aria-label': 'Date description' });
      const pList = h('div', { class: 'stack', style: { gap: '4px' } }), lList = h('div', { class: 'stack', style: { gap: '4px' } });
      const renderLists = () => {
        clear(pList).append(...participants.map((p, i) => h('div', { class: 'row' }, h('span', { class: 'typeicon' }, p.icon), h('span', { class: 'grow' }, p.title),
          h('input', { type: 'text', value: p.role || '', placeholder: 'role', 'aria-label': `Role of ${p.title}`, style: { width: '90px' }, oninput: (e) => { p.role = e.target.value; } }),
          h('button', { class: 'btn icon ghost', 'aria-label': `Remove ${p.title}`, onclick: () => { participants.splice(i, 1); renderLists(); } }, '✕'))));
        clear(lList).append(...locations.map((l, i) => h('div', { class: 'row' }, h('span', { class: 'typeicon' }, l.icon), h('span', { class: 'grow' }, l.title),
          h('button', { class: 'btn icon ghost', 'aria-label': `Remove ${l.title}`, onclick: () => { locations.splice(i, 1); renderLists(); } }, '✕'))));
      };
      renderLists();
      const addP = entryPicker({ app, exclude: id, placeholder: 'Add participant…', onSelect: (it) => { if (it) { participants.push({ entryId: it.id, title: it.title, icon: it.icon, role: '' }); renderLists(); addP.setValue(null); } } });
      const addL = entryPicker({ app, types: ['location', 'kingdom'], placeholder: 'Add location…', onSelect: (it) => { if (it) { locations.push({ entryId: it.id, title: it.title, icon: it.icon, notes: '' }); renderLists(); addL.setValue(null); } } });
      const save = h('button', { class: 'btn primary', onclick: async () => {
        err.classList.add('hidden');
        const problem = start.problem() || end.problem();
        if (problem) { err.textContent = problem; err.classList.remove('hidden'); return; }
        save.disabled = true;
        try {
          ev = await app.api.put(`/events/by-entry/${id}`, { eventType: type.value, dateDescription: desc.value, startDate: start.getValue(), endDate: end.getValue(), participants: participants.map((p) => ({ entryId: p.entryId, role: p.role })), locations: locations.map((l) => ({ entryId: l.entryId, notes: l.notes })) });
          app.toast('Event saved', 'ok'); app.emit('entry:updated', { id }); await build();
        } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); } finally { save.disabled = false; }
      } }, 'Save event details');
      clear(box).append(h('h4', {}, 'Event details'), h('div', { class: 'stack' },
        h('label', { class: 'field' }, h('span', {}, 'Type'), type), start.el, end.el, desc,
        h('div', {}, h('strong', {}, 'Participants'), pList, addP), h('div', {}, h('strong', {}, 'Locations'), lList, addL), err, save));
    }
    await build();
    return box;
  },
});

/** On characters, places, organisations… show the events they appear in. */
registerInspectorSection({
  id: 'event-appearances', order: 60,
  appliesTo: (entry) => typeOf(entry) !== 'event',
  async render(entry, app) {
    const { items } = await app.api.get(`/events/appearances/${idOf(entry)}`);
    if (!items.length) return null;
    return h('div', { class: 'insp-section' }, h('h4', {}, `Appears in events (${items.length})`),
      h('ul', { style: { margin: 0, paddingLeft: '18px' } }, items.map((it) => h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openEntry(it.entryId); } }, it.title), h('div', { class: 'muted' }, [it.date, it.role].filter(Boolean).join(' · '))))));
  },
});
