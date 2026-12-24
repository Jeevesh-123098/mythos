import { h, clear } from '../lib/dom.js';
import { toast, confirmDialog } from '../lib/dialogs.js';
import { registerView } from '../registry.js';

const LABELS = {
  'parent-younger': 'Parent not older than child', 'many-parents': 'Many biological parents', 'event-before-birth': 'Takes part before being born',
  'rule-before-birth': 'Rules before being born', 'dead-ruler': 'Deceased but still ruling', 'two-rulers': 'Two current rulers',
  'founder-after-origin': 'Founder born after the dynasty', 'founder-not-member': 'Founder not a member', 'duplicate-title': 'Duplicate names',
  'similar-title': 'Very similar names', 'category-mismatch': 'Category doesn’t fit the type', 'empty-entries': 'Empty entries', 'unlinked-mention': 'Mentioned but not linked',
};

export default registerView({
  kind: 'consistency', title: 'Consistency Check', icon: '🔍', singleton: true,
  async mount(el, tab, app) {
    const S = { data: null, showIgnored: false, loading: false, filter: 'all' };
    const list = h('div', { class: 'stack' });
    const summary = h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap' }, 'aria-live': 'polite' });
    const ignoredToggle = h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, onchange: (e) => { S.showIgnored = e.target.checked; run(); } });
    el.append(h('div', { class: 'view-pad', style: { maxWidth: '980px' } },
      h('h2', { style: { marginTop: 0 } }, 'Consistency Check'),
      h('p', { class: 'muted', style: { marginTop: 0 } }, 'Looks through your world for things that don’t add up: impossible dates, duplicate names, notes that mention an entry without linking it. It only reports — it never changes anything on its own, and every finding can be ignored. Nothing is sent anywhere.'),
      h('div', { class: 'row', style: { gap: '10px', flexWrap: 'wrap' } }, h('button', { class: 'btn primary', onclick: run }, 'Run check'),
        h('label', { class: 'row', style: { gap: '6px' } }, ignoredToggle, 'Show ignored'),
        h('button', { class: 'btn ghost', onclick: async () => { if (!(await confirmDialog({ title: 'Stop ignoring everything?', message: 'All ignored findings will show up again.', confirmLabel: 'Restore all' }))) return; await app.api.post('/consistency/ignore-all', {}); run(); } }, 'Restore all ignored')),
      summary, list));

    async function run() {
      S.loading = true; clear(list).append(h('p', { class: 'muted' }, 'Checking…'));
      try { S.data = await app.api.get(`/consistency${S.showIgnored ? '?ignored=1' : ''}`); } catch (e) { toast(e.message, 'error'); S.loading = false; return; }
      S.loading = false; draw();
    }
    const chip = (e) => h('button', { class: 'btn ghost issue-chip', onclick: () => app.openEntry(e.id) }, `${e.icon || ''} ${e.title}`);

    function draw() {
      const d = S.data; clear(summary); clear(list);
      const { warning, info, ignored } = d.counts;
      summary.append(...[h('span', { class: 'badge' }, `${warning} to check`), h('span', { class: 'badge' }, `${info} suggestion${info === 1 ? '' : 's'}`), ignored ? h('span', { class: 'badge' }, `${ignored} ignored`) : null,
        h('span', { class: 'muted' }, `Checked ${new Date(d.checkedAt).toLocaleTimeString()}`)].filter(Boolean));
      if (!d.items.length) { list.append(h('div', { class: 'banner ok' }, 'Nothing found. Your world looks consistent.')); return; }
      const groups = new Map();
      for (const i of d.items) { const k = `${i.severity}|${i.check}`; (groups.get(k) ?? groups.set(k, []).get(k)).push(i); }
      for (const [k, items] of groups) {
        const [sev, check] = k.split('|');
        list.append(h('h3', { style: { margin: '10px 0 0' } }, `${sev === 'warning' ? '⚠️' : '💡'} ${LABELS[check] || check}`, h('span', { class: 'muted', style: { fontWeight: 400, fontSize: '13px' } }, ` (${items.length})`)));
        for (const i of items) {
          const row = h('div', { class: `issue${i.ignored ? ' off' : ''}` },
            h('div', { class: 'grow stack', style: { gap: '4px' } }, h('div', {}, i.message), h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '4px' } }, ...i.entries.map(chip))),
            h('div', { class: 'row', style: { gap: '4px', alignSelf: 'flex-start' } },
              ...(i.fix ? [h('button', { class: 'btn', onclick: async () => { try { await app.api.post('/consistency/fix', i.fix); toast('Fixed'); run(); } catch (e) { toast(e.message, 'error'); } } }, i.fix.label)] : []),
              h('button', { class: 'btn ghost', onclick: async () => { await app.api.post('/consistency/ignore', { key: i.key, ignore: !i.ignored }); run(); } }, i.ignored ? 'Stop ignoring' : 'Ignore')));
          list.append(row);
        }
      }
    }
    run();
  },
});
