import { h, clear, fmtDateTime } from '../../lib/dom.js';
import { mdToHtml } from '../../lib/md.js';
import { modal, confirmDialog, promptDialog, toast } from '../../lib/dialogs.js';
import { registerCommand } from '../../registry.js';

/** Line diff (LCS). Returns [{t:'same'|'add'|'del', s}] */
export function lineDiff(a, b) {
  const A = a.split('\n'), B = b.split('\n'), n = A.length, m = B.length;
  if (n * m > 4e6) return [...A.map((s) => ({ t: 'del', s })), ...B.map((s) => ({ t: 'add', s }))];
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n && j < m) { if (A[i] === B[j]) { out.push({ t: 'same', s: A[i] }); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: 'del', s: A[i++] }); else out.push({ t: 'add', s: B[j++] }); }
  while (i < n) out.push({ t: 'del', s: A[i++] }); while (j < m) out.push({ t: 'add', s: B[j++] });
  return out;
}
const SRC = { autosave: 'Auto', manual: 'Saved', ai: 'AI', restore: 'Safety copy' };

/** Version history dialog for an entry or a story chapter. */
export async function openHistoryDialog({ app, ownerType, ownerId, title, getCurrent, onRestored }) {
  const listEl = h('div', { class: 'stack', style: { gap: '2px', overflow: 'auto', maxHeight: '60vh', minWidth: '240px' } });
  const view = h('div', { style: { flex: 1, minWidth: 0, overflow: 'auto', maxHeight: '60vh', padding: '0 4px' } }, h('div', { class: 'muted' }, 'Pick a version on the left.'));
  const modeBar = h('div', { class: 'row', style: { marginBottom: '8px' } });
  let items = [], sel = null, mode = 'changes', full = null;
  const body = h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '14px' } }, listEl, h('div', { style: { flex: 1, minWidth: 0 } }, modeBar, view));
  const m = modal({ title: `Version history — ${title}`, content: body, wide: true, footer: h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: async () => { const v = await promptDialog({ title: 'Save a named snapshot', label: 'Name', value: 'Snapshot', submitLabel: 'Save' }); if (v == null) return; await app.api.post(`/versions/${ownerType}/${ownerId}`, { label: v }); await load(); } }, 'Save current as snapshot'),
    h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => m.close?.() }, 'Close')) });
  async function currentMd() { return (await app.api.get(ownerType === 'entry' ? `/entries/${ownerId}` : `/chapters/${ownerId}`)).document.markdown; }
  async function load() {
    items = (await app.api.get(`/versions/${ownerType}/${ownerId}`)).items;
    clear(listEl).append(...(items.length ? items.map((v) => h('button', { class: `btn ${sel?.id === v.id ? 'active' : ''}`, style: { textAlign: 'left', display: 'block' }, onclick: () => pick(v) },
      h('div', {}, fmtDateTime(v.createdAt)), h('div', { class: 'muted' }, `${SRC[v.source] || v.source}${v.label ? ` · ${v.label}` : ''} · ${v.wordCount} words`))) : [h('div', { class: 'muted' }, 'No earlier versions yet. They are saved as you write.')]));
  }
  async function pick(v) { sel = v; full = await app.api.get(`/versions/item/${v.id}`); await load(); draw(); }
  async function draw() {
    if (!full) return;
    const cur = await currentMd();
    clear(modeBar).append(...[['changes', 'Changes since this version'], ['text', 'This version']].map(([k, l]) => h('button', { class: `btn ${mode === k ? 'active' : ''}`, onclick: () => { mode = k; draw(); } }, l)),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn primary', onclick: restore }, 'Restore this version'), h('button', { class: 'btn danger', onclick: remove }, 'Delete'));
    clear(view);
    if (mode === 'text') view.append(h('div', { class: 'preview', innerHTML: mdToHtml(full.markdown, { worldId: app.world.id, links: new Map(), editable: false }) }));
    else {
      const d = lineDiff(full.markdown, cur);
      if (d.every((x) => x.t === 'same')) view.append(h('div', { class: 'muted' }, 'This version is identical to the current text.'));
      else view.append(h('div', { class: 'muted', style: { marginBottom: '6px' } }, 'Red = in this version but not now · Green = added since'), h('pre', { style: { whiteSpace: 'pre-wrap', fontFamily: 'inherit', margin: 0 } }, d.map((x) => h('div', { style: { background: x.t === 'add' ? 'rgba(60,160,60,.18)' : x.t === 'del' ? 'rgba(200,60,60,.18)' : 'none', textDecoration: x.t === 'del' ? 'line-through' : 'none', padding: '0 4px' } }, x.s || ' '))));
    }
  }
  async function restore() {
    if (!(await confirmDialog({ title: 'Restore this version?', message: 'Your current text is saved as a safety copy first, so you can come back to it.', confirmLabel: 'Restore' }))) return;
    try { await getCurrent?.flush?.(); const r = await app.api.post(`/versions/item/${sel.id}/restore`); toast('Version restored', 'ok'); m.close?.(); await onRestored?.(r); } catch (e) { toast(e.message, 'error'); }
  }
  async function remove() { if (!(await confirmDialog({ title: 'Delete this version?', danger: true, confirmLabel: 'Delete', message: 'It cannot be recovered.' }))) return; await app.api.del(`/versions/item/${sel.id}`); sel = null; full = null; clear(view); clear(modeBar); await load(); }
  await load(); if (items[0]) pick(items[0]);
}
