import { h, clear, debounce, snippetHtml } from '../lib/dom.js';
import { modal } from '../lib/dialogs.js';
import { commands, keysFor } from '../registry.js';

/** Ctrl+K command palette: commands plus live entry search. Prefix ">" = commands only. */
export function openPalette(app) {
  const input = h('input', { type: 'text', placeholder: 'Type a command, or search entries…   (> for commands only)', 'aria-label': 'Command palette', autocomplete: 'off' });
  const list = h('div', { class: 'results', role: 'listbox' });
  let rows = [], hl = 0, token = 0;
  const m = modal({ content: h('div', {}, input, list), className: 'palette' });
  const draw = () => {
    clear(list);
    if (!rows.length) list.append(h('div', { class: 'muted', style: { padding: '10px' } }, 'No matches'));
    rows.forEach((r, i) => list.append(h('div', { class: `item ${i === hl ? 'hl' : ''}`, role: 'option', onmousedown: (e) => { e.preventDefault(); run(r); } },
      h('span', { class: 'typeicon' }, r.icon || '⌘'), h('span', { class: 'grow' }, h('div', {}, r.title), r.sub && h('div', { class: 'muted', innerHTML: r.subHtml ? snippetHtml(r.sub) : undefined }, r.subHtml ? null : r.sub)), r.keys && h('span', { class: 'kbd' }, r.keys))));
    list.querySelector('.hl')?.scrollIntoView({ block: 'nearest' });
  };
  const run = (r) => { m.close(); setTimeout(r.run, 0); };
  const refresh = async () => {
    const raw = input.value.trim(), cmdOnly = raw.startsWith('>'), q = raw.replace(/^>\s*/, '').toLowerCase(), my = ++token;
    const cmds = [...commands.values()].filter((c) => c.when?.(app) !== false && (!q || `${c.title} ${(c.keywords || []).join(' ')}`.toLowerCase().includes(q)))
      .map((c) => ({ title: c.title, keys: keysFor(c, app.settings)[0], run: () => c.run(app) }));
    rows = cmds.slice(0, cmdOnly || !q ? 30 : 6); hl = 0; draw();
    if (!cmdOnly && q.length >= 1) {
      try {
        const res = await app.api.get(`/search${app.api.qs({ q: raw, limit: 8 })}`);
        if (my !== token) return;
        rows = [...res.items.map((it) => ({ icon: app.typeInfo(it.type).icon, title: it.title, sub: it.snippet || app.typeInfo(it.type).label, subHtml: !!it.snippet, run: () => app.openEntry(it.id) })), ...rows];
        draw();
      } catch { /* keep commands */ }
    }
  };
  input.addEventListener('input', debounce(refresh, 120));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); hl = Math.min(hl + 1, rows.length - 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); hl = Math.max(hl - 1, 0); draw(); }
    else if (e.key === 'Enter' && rows[hl]) { e.preventDefault(); run(rows[hl]); }
  });
  refresh();
}
