import { h, clear, debounce } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { entryPicker } from '../lib/pickers.js';
import { dateEditor, loadCalendars } from '../lib/dateEditor.js';
import { emptyState } from '../lib/dialogs.js';
import { mountTimeline } from './parts/timeline.js';
import './parts/event-inspector.js'; // registers the event + "appears in events" inspector sections

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const dateText = (ev) => (ev.startDate ? `${ev.startDate.display}${ev.endDate ? ` – ${ev.endDate.display}` : ''}` : ev.dateDescription || '—');

registerView({
  kind: 'chronicles', title: 'Events & Chronicles', icon: '⚔️', singleton: true,
  async mount(el, tab, app) {
    const tabs = ['Events', 'Timeline', 'Chronicles', 'Periods'];
    let current = tab.params?.tab && tabs.includes(tab.params.tab) ? tab.params.tab : 'Events';
    let instance = null;
    const bar = h('div', { class: 'row', role: 'tablist', style: { marginBottom: '12px', borderBottom: '1px solid var(--border)' } });
    const body = h('div');
    el.append(h('h1', { style: { marginBottom: '10px' } }, 'Events & Chronicles'), bar, body);

    async function show(name) {
      current = name; instance?.unmount?.(); instance = null;
      clear(bar).append(...tabs.map((t) => h('button', { class: `btn ghost ${t === name ? 'active' : ''}`, role: 'tab', 'aria-selected': t === name, onclick: () => show(t) }, t)));
      clear(body);
      try {
        if (name === 'Events') await eventsTab();
        else if (name === 'Timeline') instance = await mountTimeline(body, app);
        else if (name === 'Chronicles') await chroniclesTab();
        else await periodsTab();
      } catch (e) { body.append(h('div', { class: 'banner error' }, e.message)); }
    }

    // ------------------------------------------------------------ events list
    async function eventsTab() {
      const f = { q: '', type: '' };
      const q = h('input', { type: 'search', placeholder: 'Filter by title…', 'aria-label': 'Filter events by title', style: { maxWidth: '260px' } });
      const type = h('select', { 'aria-label': 'Event type' }, h('option', { value: '' }, 'All types'));
      const list = h('div');
      body.append(h('div', { class: 'toolbar' }, q, type, h('button', { class: 'btn primary', onclick: () => app.newEntry({ type: 'event' }) }, '＋ New event')), list);
      async function load() {
        const r = await app.api.get(`/events${app.api.qs(f)}`);
        if (type.options.length === 1) for (const t of r.eventTypes) type.append(h('option', { value: t }, cap(t)));
        clear(list);
        if (r.mixedCalendars) list.append(h('div', { class: 'banner' }, 'ℹ️ These events use different calendars, so they are listed alphabetically; dates from different calendars are not comparable.'));
        if (!r.items.length) { list.append(emptyState('⚔️', 'No events yet', 'Create an event, then give it a date, participants and locations.', h('button', { class: 'btn primary', onclick: () => app.newEntry({ type: 'event' }) }, 'New event'))); return; }
        list.append(h('table', { class: 'data' }, h('thead', {}, h('tr', {}, ['Event', 'Date', 'Type', 'Participants', 'Locations'].map((c) => h('th', {}, c)))),
          h('tbody', {}, r.items.map((ev) => h('tr', { style: { cursor: 'pointer' }, tabIndex: 0, onclick: () => app.openEntry(ev.entryId), onkeydown: (e) => { if (e.key === 'Enter') app.openEntry(ev.entryId); } },
            h('td', {}, h('strong', {}, ev.title)), h('td', {}, dateText(ev), ev.startDate?.precision && ev.startDate.precision !== 'exact' ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, ev.startDate.precision) : null),
            h('td', {}, cap(ev.eventType)), h('td', {}, ev.participants.map((p) => p.title).join(', ')), h('td', {}, ev.locations.map((p) => p.title).join(', ')))))));
      }
      q.oninput = debounce(() => { f.q = q.value; load(); }, 200);
      type.onchange = () => { f.type = type.value; load(); };
      await load();
    }

    // ------------------------------------------------------------ chronicles
    async function chroniclesTab() {
      let chronicles = [], selId = tab.params?.chronicleId || null, ch = null;
      const side = h('div', { class: 'stack', style: { width: '230px', flex: 'none' } }), main = h('div', { class: 'grow stack' });
      body.append(h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '20px' } }, side, main));

      async function loadList() {
        chronicles = (await app.api.get('/chronicles')).items;
        if (!chronicles.some((c) => c.id === selId)) selId = chronicles[0]?.id || null;
        ch = selId ? await app.api.get(`/chronicles/${selId}`) : null;
        renderSide(); renderMain();
      }
      function renderSide() {
        clear(side).append(h('button', { class: 'btn primary', onclick: async () => {
          const v = await app.form({ title: 'New chronicle', submitLabel: 'Create', fields: [{ name: 'name', label: 'Name', required: true, placeholder: 'e.g. The War of the Two Crowns' }] });
          if (!v) return;
          try { selId = (await app.api.post('/chronicles', { name: v.name })).id; await loadList(); } catch (e) { app.toast(e.message, 'error'); }
        } }, '＋ New chronicle'),
        ...chronicles.map((c) => h('button', { class: `nav-item ${c.id === selId ? 'active' : ''}`, style: { border: '1px solid var(--border)', borderRadius: '6px' }, onclick: async () => { selId = c.id; ch = await app.api.get(`/chronicles/${c.id}`); renderSide(); renderMain(); } }, h('span', {}, c.name), h('span', { class: 'count' }, c.eventCount))));
      }
      const saveEvents = async () => {
        try { ch = await app.api.put(`/chronicles/${ch.id}/events`, { events: ch.events.map((e) => ({ entryId: e.entryId, narrativeNote: e.narrativeNote })) }); renderMain(); } catch (e) { app.toast(e.message, 'error'); }
      };
      const saveNote = debounce(async () => { try { await app.api.put(`/chronicles/${ch.id}/events`, { events: ch.events.map((e) => ({ entryId: e.entryId, narrativeNote: e.narrativeNote })) }); } catch (e) { app.toast(e.message, 'error'); } }, 700);
      const saveMeta = debounce(async (patch) => { try { await app.api.patch(`/chronicles/${ch.id}`, patch); if ('name' in patch) { chronicles.find((c) => c.id === ch.id).name = patch.name; renderSide(); } } catch (e) { app.toast(e.message, 'error'); } }, 600);

      function renderMain() {
        clear(main);
        if (!ch) { main.append(emptyState('📜', 'No chronicles yet', 'A chronicle is an ordered story told through events, with your own narrative notes between them.')); return; }
        let dragFrom = null;
        const moveEv = (i, d) => { const j = i + d; if (j < 0 || j >= ch.events.length) return; [ch.events[i], ch.events[j]] = [ch.events[j], ch.events[i]]; saveEvents(); };
        const adder = entryPicker({ app, types: ['event'], placeholder: 'Add an event to this chronicle…', onSelect: async (it) => { if (!it || ch.events.some((e) => e.entryId === it.id)) { adder.setValue(null); return; } ch.events.push({ entryId: it.id, narrativeNote: '' }); await saveEvents(); } });
        main.append(
          h('div', { class: 'row spread wrap' }, h('input', { type: 'text', value: ch.name, 'aria-label': 'Chronicle name', style: { font: '600 24px var(--font-display)', maxWidth: '520px' }, oninput: (e) => saveMeta({ name: e.target.value }) }),
            h('button', { class: 'btn danger', onclick: async () => { if (await app.confirm({ title: 'Delete chronicle?', message: `"${ch.name}" will be deleted. The events themselves are not affected.`, confirmLabel: 'Delete chronicle', danger: true })) { await app.api.del(`/chronicles/${ch.id}`); selId = null; await loadList(); } } }, 'Delete')),
          h('label', { class: 'field' }, h('span', {}, 'Narrative introduction'), h('textarea', { rows: 4, oninput: (e) => saveMeta({ narrative: e.target.value }) }, ch.narrative)),
          h('div', { class: 'row' }, h('div', { class: 'grow' }, adder), h('button', { class: 'btn', onclick: () => app.newEntry({ type: 'event' }) }, 'New event…')),
          ch.events.length ? h('ol', { class: 'stack', style: { listStyle: 'none', padding: 0, margin: 0 } }, ch.events.map((ev, i) => h('li', { class: 'card', draggable: true,
            ondragstart: () => { dragFrom = i; }, ondragover: (e) => e.preventDefault(),
            ondrop: (e) => { e.preventDefault(); if (dragFrom == null || dragFrom === i) return; const [m] = ch.events.splice(dragFrom, 1); ch.events.splice(i, 0, m); dragFrom = null; saveEvents(); } },
            h('div', { class: 'row spread' }, h('div', {}, h('span', { class: 'muted' }, `${i + 1}. `), h('a', { href: '#', style: { fontWeight: 600 }, onclick: (e) => { e.preventDefault(); app.openEntry(ev.entryId); } }, ev.title), h('span', { class: 'muted' }, `  ${dateText(ev)}`)),
              h('div', { class: 'row' }, h('button', { class: 'btn icon ghost', 'aria-label': `Move ${ev.title} up`, disabled: i === 0, onclick: () => moveEv(i, -1) }, '↑'), h('button', { class: 'btn icon ghost', 'aria-label': `Move ${ev.title} down`, disabled: i === ch.events.length - 1, onclick: () => moveEv(i, 1) }, '↓'),
                h('button', { class: 'btn icon ghost', 'aria-label': `Remove ${ev.title}`, onclick: () => { ch.events.splice(i, 1); saveEvents(); } }, '✕'))),
            h('textarea', { rows: 2, placeholder: 'Narrative note for this moment…', 'aria-label': `Note for ${ev.title}`, style: { marginTop: '6px' }, oninput: (e) => { ev.narrativeNote = e.target.value; saveNote(); } }, ev.narrativeNote))))
            : h('div', { class: 'muted' }, 'No events yet. Add some above, then drag to reorder.'));
      }
      await loadList();
    }

    // ------------------------------------------------------------ periods
    async function periodsTab() {
      const list = h('div', { class: 'stack' });
      body.append(h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: () => editPeriod(null) }, '＋ New period'), h('span', { class: 'muted' }, 'Periods (ages, reigns, eras of history) appear as bands on the timeline.')), list);
      async function load() {
        const { items } = await app.api.get('/periods');
        clear(list);
        if (!items.length) { list.append(emptyState('🕰️', 'No periods yet', 'Define ages or eras of your history, such as “The Age of Embers”.')); return; }
        for (const p of items) list.append(h('div', { class: 'card row spread' }, h('div', {}, h('strong', {}, p.name), h('div', { class: 'muted' }, p.startDate ? `${p.startDate.display}${p.endDate ? ` – ${p.endDate.display}` : ' – ongoing'}` : 'No dates yet'), p.description && h('div', {}, p.description)),
          h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => editPeriod(p) }, 'Edit'), h('button', { class: 'btn danger', onclick: async () => { if (await app.confirm({ title: 'Delete period?', message: `Delete "${p.name}"?`, confirmLabel: 'Delete', danger: true })) { await app.api.del(`/periods/${p.id}`); load(); } } }, 'Delete'))));
      }
      async function editPeriod(p) {
        const start = await dateEditor({ app, value: p?.startDate, label: 'Starts' }), end = await dateEditor({ app, value: p?.endDate, label: 'Ends (leave empty if ongoing)' });
        const name = h('input', { type: 'text', value: p?.name || '', 'aria-label': 'Period name' }), desc = h('textarea', { rows: 3 }, p?.description || '');
        const err = h('div', { class: 'banner error hidden', role: 'alert' });
        const m = app.modal({ title: p ? 'Edit period' : 'New period', content: h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', {}, 'Name'), name), start.el, end.el, h('label', { class: 'field' }, h('span', {}, 'Description'), desc), err),
          footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
            err.classList.add('hidden');
            const problem = start.problem() || end.problem();
            if (problem) { err.textContent = problem; err.classList.remove('hidden'); return; }
            const payload = { name: name.value, description: desc.value, startDate: start.getValue(), endDate: end.getValue() };
            try { if (p) await app.api.put(`/periods/${p.id}`, payload); else await app.api.post('/periods', payload); m.close(); load(); } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); }
          } }, 'Save')] });
      }
      await loadCalendars(app);
      await load();
    }

    await show(current);
    return { unmount() { instance?.unmount?.(); }, onShow() { instance?.onShow?.(); } };
  },
});
