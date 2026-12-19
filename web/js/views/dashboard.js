import { h, clear, relTime } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { emptyState } from '../lib/dialogs.js';

const SECTIONS = [
  { id: 'actions', title: 'Quick actions' }, { id: 'stats', title: 'Your world at a glance' },
  { id: 'recent', title: 'Recently opened' }, { id: 'modified', title: 'Recently modified' }, { id: 'favorites', title: 'Favorites' },
];

export default registerView({
  kind: 'dashboard', title: 'Home', icon: '🏠', singleton: true,
  async mount(el, tab, app) {
    let customizing = false, data;
    const layout = () => {
      const saved = app.settings.dashboardLayout || [];
      const known = SECTIONS.map((s) => s.id);
      const order = [...saved.map((s) => s.id).filter((id) => known.includes(id)), ...known.filter((id) => !saved.some((s) => s.id === id))];
      return order.map((id) => ({ id, hidden: !!saved.find((s) => s.id === id)?.hidden }));
    };
    const entryCard = (e) => h('div', { class: 'card clickable entry-card', tabIndex: 0, role: 'button', onclick: () => app.openEntry(e.id), onkeydown: (ev) => { if (ev.key === 'Enter') app.openEntry(e.id); } },
      h('div', { class: 'cover', style: e.coverAssetId ? { backgroundImage: `url(${app.api.assetUrl(e.coverAssetId)})` } : {} }, !e.coverAssetId && app.typeInfo(e.type).icon),
      h('div', { class: 'meta' }, h('strong', {}, e.title), h('div', { class: 'muted' }, app.typeInfo(e.type).label, e.updatedAt ? ` · ${relTime(e.updatedAt)}` : '')));
    const grid = (items, empty) => items.length ? h('div', { class: 'entry-grid' }, items.map(entryCard)) : h('p', { class: 'muted' }, empty);
    const render = {
      actions: () => h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', onclick: () => app.newEntry() }, '＋ New entry'),
        ...['character', 'location', 'event'].filter((k) => app.types.some((t) => t.key === k)).map((k) => h('button', { class: 'btn', onclick: () => app.newEntry({ type: k }) }, `${app.typeInfo(k).icon} New ${app.typeInfo(k).label.toLowerCase()}`)),
        h('button', { class: 'btn', onclick: () => app.openPalette() }, '⌘ Command palette')),
      stats: () => h('div', { class: 'entry-grid' }, [
        h('div', { class: 'card clickable', tabIndex: 0, role: 'button', onclick: () => app.openTab('entries', {}, { title: 'All Entries' }) }, h('div', { class: 'display', style: { fontSize: '32px' } }, data.stats.total), 'entries'),
        ...data.stats.byType.filter((t) => t.count).map((t) => h('div', { class: 'card clickable', tabIndex: 0, role: 'button', onclick: () => app.openTab('entries', { type: t.type }, { title: t.plural }) }, h('div', { class: 'display', style: { fontSize: '26px' } }, `${t.icon} ${t.count}`), t.plural)),
        h('div', { class: 'card' }, h('div', { class: 'display', style: { fontSize: '26px' } }, data.stats.relationships), 'relationships'),
        h('div', { class: 'card' }, h('div', { class: 'display', style: { fontSize: '26px' } }, data.stats.assets), 'assets')]),
      recent: () => grid(data.recentlyOpened, 'Entries you open will appear here.'),
      modified: () => grid(data.recentlyModified, 'Nothing has been edited yet.'),
      favorites: () => grid(data.favorites, 'Star an entry to pin it here.'),
    };
    async function draw() {
      data = await app.api.get('/dashboard');
      clear(el);
      el.append(h('div', { class: 'row spread' }, h('div', {}, h('h1', {}, data.world.name), data.world.description && h('p', { class: 'muted', style: { margin: '4px 0 0' } }, data.world.description)),
        h('button', { class: 'btn', onclick: () => { customizing = !customizing; draw(); } }, customizing ? 'Done' : '⚙ Customize')), h('hr', { class: 'ornament' }));
      if (!data.stats.total) { el.append(emptyState('🪄', 'This world is a blank page', 'Create your first entry to start building your lore.', h('button', { class: 'btn primary', onclick: () => app.newEntry({ type: 'character' }) }, 'Create a character'), h('button', { class: 'btn', onclick: () => app.newEntry({ type: 'location' }) }, 'Create a location'))); }
      const lay = layout();
      lay.forEach((s, i) => {
        if (s.hidden && !customizing) return;
        const def = SECTIONS.find((x) => x.id === s.id);
        if (!customizing && ['recent', 'modified', 'favorites'].includes(s.id) && !{ recent: data.recentlyOpened, modified: data.recentlyModified, favorites: data.favorites }[s.id].length && !data.stats.total) return;
        el.append(h('section', { style: { marginBottom: '22px', opacity: s.hidden ? .5 : 1 } },
          h('div', { class: 'row spread' }, h('h3', {}, def.title), customizing && h('div', { class: 'row' },
            h('button', { class: 'btn icon', disabled: i === 0, 'aria-label': 'Move up', onclick: () => move(lay, i, -1) }, '↑'), h('button', { class: 'btn icon', disabled: i === lay.length - 1, 'aria-label': 'Move down', onclick: () => move(lay, i, 1) }, '↓'),
            h('button', { class: 'btn', onclick: () => { lay[i].hidden = !lay[i].hidden; app.saveSettings({ dashboardLayout: lay }).then(draw); } }, s.hidden ? 'Show' : 'Hide'))),
          render[s.id]()));
      });
    }
    async function move(lay, i, d) { [lay[i], lay[i + d]] = [lay[i + d], lay[i]]; await app.saveSettings({ dashboardLayout: lay }); draw(); }
    const refresh = () => { if (!el.classList.contains('hidden')) draw(); };
    for (const ev of ['entry:created', 'entry:deleted', 'entry:updated']) app.bus.addEventListener(ev, refresh);
    await draw();
    return { onShow: draw };
  },
});
