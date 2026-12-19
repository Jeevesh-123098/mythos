import { flatten } from '../lib/categories.js';
import { h, clear, snippetHtml, debounce } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { emptyState } from '../lib/dialogs.js';

const histKey = 'mythos:searchhistory';
const history = () => { try { return JSON.parse(localStorage.getItem(histKey) || '[]'); } catch { return []; } };
const remember = (q) => { try { localStorage.setItem(histKey, JSON.stringify([q, ...history().filter((x) => x !== q)].slice(0, 12))); } catch { /* ignore */ } };

/** Search results (UI-18): ranked, filterable, with highlighted snippets. */
export default registerView({
  kind: 'search', title: 'Search',
  async mount(el, tab, app) {
    const [cats, folders, tags] = await Promise.all([app.api.get('/categories'), app.api.get('/folders'), app.api.get('/tags')]);
    const st = { q: tab.params.q || '', type: '', categoryId: '', folderId: '', tagId: '' };
    const input = h('input', { type: 'search', value: st.q, placeholder: 'Search titles, text, tags…  Use "quotes" for exact phrases', 'aria-label': 'Search query', oninput: debounce((e) => { st.q = e.target.value; run(); }, app.settings.searchDebounceMs || 200) });
    const sel = (label, key, opts) => h('select', { 'aria-label': label, onchange: (e) => { st[key] = e.target.value; run(); } }, h('option', { value: '' }, `${label}: any`), opts.map((o) => h('option', { value: o.v }, o.l)));
    const out = h('div'), hist = h('div', { class: 'row wrap' });
    el.append(h('h2', {}, 'Search'), h('div', { class: 'toolbar', style: { marginTop: '10px' } }, input,
      sel('Type', 'type', app.types.map((t) => ({ v: t.key, l: t.plural }))), sel('Category', 'categoryId', flatten(cats.items).map((c) => ({ v: c.id, l: `${'\u00a0\u00a0'.repeat(c.depth)}${c.name}` }))),
      sel('Folder', 'folderId', folders.items.map((c) => ({ v: c.id, l: c.name }))), sel('Tag', 'tagId', tags.items.map((c) => ({ v: c.id, l: c.name })))), hist, h('hr', { class: 'ornament' }), out);
    async function run() {
      clear(hist);
      if (!st.q.trim() && !st.type && !st.categoryId && !st.folderId && !st.tagId) {
        clear(out).append(emptyState('🔍', 'Search your archive', 'Find entries by title, body text, tags and searchable fields.'));
        hist.append(...history().map((q) => h('button', { class: 'chip', onclick: () => { input.value = q; st.q = q; run(); } }, '🕘 ' + q)));
        return;
      }
      const r = await app.api.get(`/search${app.api.qs({ ...st, limit: 100 })}`);
      if (st.q.trim()) remember(st.q.trim());
      app.setTabTitle(tab, st.q.trim() ? `Search: ${st.q.trim()}` : 'Search');
      clear(out).append(h('p', { class: 'muted' }, `${r.items.length} result${r.items.length === 1 ? '' : 's'} · ${r.tookMs} ms`),
        r.items.length ? h('div', { class: 'entry-list', role: 'list' }, r.items.map((it) => h('div', { class: 'item', role: 'listitem', tabIndex: 0, onclick: () => app.openEntry(it.id), onkeydown: (e) => { if (e.key === 'Enter') app.openEntry(it.id); } },
          h('span', { class: 'typeicon' }, app.typeInfo(it.type).icon), h('div', { class: 'grow' }, h('strong', {}, it.title), it.subtitle && h('span', { class: 'muted' }, ` — ${it.subtitle}`), it.snippet && h('div', { class: 'muted', innerHTML: snippetHtml(it.snippet) })), h('span', { class: 'badge' }, app.typeInfo(it.type).label))))
          : emptyState('🕯️', 'No matches', 'Try fewer words, or check the spelling. Words match by prefix.'));
    }
    await run();
    return { onParams: (p) => { st.q = p.q || ''; input.value = st.q; run(); } };
  },
});
