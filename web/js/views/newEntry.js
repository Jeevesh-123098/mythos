import { h, clear } from '../lib/dom.js';
import { modal, toast } from '../lib/dialogs.js';
import { categoryOptions } from '../lib/categories.js';

/** New Entry dialog (UI-06): only a title and a type are required; everything else is optional. */
export async function openNewEntryDialog(app, { type, title = '', pickTemplate = false, categoryId, folderId, onCreated } = {}) {
  const [templates, cats, folders] = await Promise.all([app.api.get('/templates'), app.api.get('/categories'), app.api.get('/folders')]);
  const pickable = app.types.filter((t) => t.key !== 'note');
  let chosenType = type && type !== 'note' ? type : pickable[0]?.key;
  const titleIn = h('input', { type: 'text', value: title, placeholder: 'Name of the character, place, event…', 'aria-label': 'Title', autofocus: true, maxLength: 300 });
  const typeBox = h('div', { class: 'row wrap', role: 'radiogroup', 'aria-label': 'Entry type' });
  const tplSel = h('select', { 'aria-label': 'Template' });
  const catSel = h('select', { 'aria-label': 'Category' });
  let wantCat = categoryId || '';
  const renderCats = () => { const keep = catSel.value || wantCat; clear(catSel).append(...categoryOptions(cats.items, app.typeInfo(chosenType), null)); catSel.value = [...catSel.options].some((o) => o.value === keep) ? keep : ''; };
  const folSel = h('select', { 'aria-label': 'Folder' }, h('option', { value: '' }, '(none)'), folders.items.map((c) => h('option', { value: c.id, selected: c.id === folderId }, c.name)));
  const tagsIn = h('input', { type: 'text', placeholder: 'comma, separated, tags', 'aria-label': 'Tags' });
  const err = h('div', { class: 'banner error hidden', role: 'alert' });
  const renderTypes = () => {
    clear(typeBox).append(...pickable.map((t) => h('button', { type: 'button', role: 'radio', 'aria-checked': t.key === chosenType, class: `btn ${t.key === chosenType ? 'active' : ''}`, onclick: () => { chosenType = t.key; renderTypes(); renderTemplates(); renderCats(); } }, h('span', { 'aria-hidden': 'true' }, t.icon), t.label)));
  };
  const renderTemplates = () => {
    const list = templates.items.filter((t) => t.entryType === chosenType);
    clear(tplSel).append(h('option', { value: '' }, 'Blank entry'), ...list.map((t) => h('option', { value: t.id }, t.name + (t.isBuiltIn ? '' : ' (custom)'))));
    if (!pickTemplate && list[0]) tplSel.value = list[0].id; // sensible default: the built-in template for the type
  };
  renderTypes(); renderTemplates(); renderCats();
  const more = h('details', { open: pickTemplate }, h('summary', {}, 'Template, category, folder and tags'),
    h('div', { class: 'stack', style: { marginTop: '8px' } },
      h('label', { class: 'field' }, h('span', {}, 'Template'), tplSel),
      h('div', { class: 'row' }, h('label', { class: 'field grow' }, h('span', {}, 'Category (fits the chosen type)'), catSel), h('label', { class: 'field grow' }, h('span', {}, 'Folder'), folSel)),
      h('label', { class: 'field' }, h('span', {}, 'Tags'), tagsIn)));
  let busy = false;
  async function create() {
    if (busy) return;
    if (!titleIn.value.trim()) { err.textContent = 'Please enter a title.'; err.classList.remove('hidden'); titleIn.focus(); return; }
    busy = true;
    try {
      const r = await app.api.post('/entries', { title: titleIn.value.trim(), entryType: chosenType, templateId: tplSel.value || null, categoryId: catSel.value || null, folderId: folSel.value || null, tags: tagsIn.value.split(',').map((s) => s.trim()).filter(Boolean) });
      m.close(); app.emit('entry:created', { id: r.id });
      if (onCreated) onCreated(r.id); else app.openEntry(r.id);
    } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); busy = false; }
  }
  const m = modal({ title: 'New entry', wide: true,
    content: h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); create(); } }, h('label', { class: 'field' }, h('span', {}, 'Title'), titleIn), typeBox, more, err, h('button', { type: 'submit', class: 'hidden' })),
    footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: create }, 'Create entry')] });
  titleIn.focus();
  return m;
}
