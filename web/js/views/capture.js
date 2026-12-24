import { h, clear } from '../lib/dom.js';
import { modal, toast } from '../lib/dialogs.js';
import { categoryOptions } from '../lib/categories.js';

/** Title for a capture with no title typed: the first line of the text, tidied; otherwise a timestamp. */
export function autoTitle(text) {
  const first = String(text || '').split(/\r?\n/).map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1').trim()).find(Boolean);
  if (first) return first.length > 80 ? `${first.slice(0, 77).trimEnd()}…` : first;
  return `Quick note ${new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
}

/** Quick capture: jot something down without choosing a type. It lands in the Inbox as a plain "Quick note". */
export function openCapture(app) {
  if (document.querySelector('.capture-dialog')) { document.querySelector('.capture-dialog textarea')?.focus(); return null; }
  const text = h('textarea', { rows: 8, placeholder: 'Write anything: an idea, a name, a scrap of lore…', 'aria-label': 'Note text', style: { width: '100%', resize: 'vertical' } });
  const title = h('input', { type: 'text', placeholder: 'Title (optional, the first line is used if left empty)', 'aria-label': 'Title', maxLength: 300 });
  let busy = false;
  async function save(openAfter) {
    if (busy) return;
    if (!text.value.trim() && !title.value.trim()) { toast('Write something first.', 'error'); text.focus(); return; }
    busy = true;
    try {
      const t = title.value.trim() || autoTitle(text.value);
      const r = await app.api.post('/entries', { title: t, entryType: 'note', markdown: text.value.replace(/\s+$/, '') });
      m.close(); app.emit('entry:created', { id: r.id });
      if (openAfter) app.openEntry(r.id); else toast('Saved to Inbox.');
    } catch (e) { toast(e.message, 'error'); busy = false; }
  }
  const m = modal({ title: '📝 Quick note', className: 'capture-dialog',
    content: h('div', { class: 'stack', onkeydown: (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(e.shiftKey); } } },
      h('p', { class: 'muted', style: { margin: 0 } }, 'Saved as a plain note in your Inbox. You can turn it into a character, place or any other entry later.'),
      title, text, h('div', { class: 'muted' }, 'Ctrl+Enter saves · Ctrl+Shift+Enter saves and opens it')),
    footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn', onclick: () => save(true) }, 'Save & open'), h('button', { class: 'btn primary', onclick: () => save(false) }, 'Save to Inbox')] });
  text.focus();
  return m;
}

/** "Turn into an entry": pick a real type (and optionally a template and category) for a quick note. Text and tags are kept. */
export async function openTurnIntoEntry(app, entryId, onDone) {
  const [templates, cats] = await Promise.all([app.api.get('/templates'), app.api.get('/categories')]);
  const types = app.types.filter((t) => t.key !== 'note');
  let chosen = types[0]?.key;
  const typeBox = h('div', { class: 'row wrap', role: 'radiogroup', 'aria-label': 'Entry type' });
  const tplSel = h('select', { 'aria-label': 'Template' });
  const catSel = h('select', { 'aria-label': 'Category' });
  const draw = () => {
    clear(typeBox).append(...types.map((t) => h('button', { type: 'button', role: 'radio', 'aria-checked': t.key === chosen, class: `btn ${t.key === chosen ? 'active' : ''}`, onclick: () => { chosen = t.key; draw(); } }, h('span', { 'aria-hidden': 'true' }, t.icon), t.label)));
    clear(tplSel).append(h('option', { value: '' }, 'Keep my text only'), ...templates.items.filter((x) => x.entryType === chosen).map((x) => h('option', { value: x.id }, `Add the “${x.name}” fields and headings`)));
    clear(catSel).append(...categoryOptions(cats.items, app.typeInfo(chosen), null));
  };
  draw();
  const err = h('div', { class: 'banner error hidden', role: 'alert' });
  let busy = false;
  async function go() {
    if (busy) return; busy = true;
    try {
      const r = await app.api.post(`/entries/${entryId}/convert`, { entryType: chosen, templateId: tplSel.value || null, categoryId: catSel.value || null });
      m.close(); app.emit('entry:updated', { id: entryId });
      toast(`Now a ${app.typeInfo(chosen).label.toLowerCase()}.`); onDone?.(r);
    } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); busy = false; }
  }
  const m = modal({ title: 'Turn into an entry', wide: true,
    content: h('div', { class: 'stack' }, h('p', { class: 'muted', style: { margin: 0 } }, 'Choose what this note is. Its text, tags and links are kept.'), typeBox,
      h('label', { class: 'field' }, h('span', {}, 'Template'), tplSel), h('label', { class: 'field' }, h('span', {}, 'Category (optional)'), catSel), err),
    footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: go }, 'Turn into entry')] });
  return m;
}
