import { h, debounce, clear } from './dom.js';

/**
 * Entry picker: a text input with a live dropdown of matching entries (by title).
 * opts: { app, types?:string[], exclude?, placeholder, onSelect(entrySummary), value?: {id,title} , allowClear }
 * Returns an element with .getValue() -> id|null and .setValue(summary|null).
 */
export function entryPicker({ app, types, exclude, placeholder = 'Search entries…', onSelect, value = null, allowClear = true }) {
  let current = value;
  const input = h('input', { type: 'text', placeholder, autocomplete: 'off', 'aria-label': placeholder, value: value?.title || '' });
  const list = h('div', { class: 'menu hidden', role: 'listbox', style: { position: 'absolute', left: 0, right: 0, top: '100%', zIndex: 60 } });
  const wrap = h('div', { style: { position: 'relative' }, class: 'entry-picker' }, input, list);
  let items = [], hl = 0;
  const render = () => {
    clear(list);
    if (!items.length) { list.append(h('div', { class: 'muted', style: { padding: '6px 10px' } }, input.value ? 'No matching entries' : 'Type to search')); return; }
    items.forEach((it, i) => list.append(h('button', { type: 'button', role: 'option', class: i === hl ? 'hl' : '', onmousedown: (e) => { e.preventDefault(); choose(it); } }, h('span', { class: 'typeicon' }, it.icon), h('span', { class: 'grow' }, it.title), h('span', { class: 'muted' }, it.typeLabel))));
  };
  const choose = (it) => { current = it; input.value = it.title; list.classList.add('hidden'); onSelect?.(it); };
  const search = debounce(async () => {
    try {
      const q = app.api.qs({ q: input.value, types: types?.join(','), exclude });
      items = (await app.api.get(`/entries/pick${q}`)).items; hl = 0; render();
    } catch { /* ignore transient errors */ }
  }, 150);
  input.addEventListener('input', () => { list.classList.remove('hidden'); if (!input.value && allowClear) { current = null; onSelect?.(null); } search(); });
  input.addEventListener('focus', () => { list.classList.remove('hidden'); search(); });
  input.addEventListener('blur', () => setTimeout(() => { list.classList.add('hidden'); input.value = current?.title || ''; }, 120));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); hl = Math.min(hl + 1, items.length - 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); hl = Math.max(hl - 1, 0); render(); }
    else if (e.key === 'Enter' && !list.classList.contains('hidden') && items[hl]) { e.preventDefault(); choose(items[hl]); }
    else if (e.key === 'Escape') list.classList.add('hidden');
  });
  wrap.getValue = () => current?.id ?? null;
  wrap.getSummary = () => current;
  wrap.setValue = (v) => { current = v; input.value = v?.title || ''; };
  wrap.focus = () => input.focus();
  return wrap;
}
