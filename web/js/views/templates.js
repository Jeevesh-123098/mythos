import { h, clear } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { confirmDialog, toast, formDialog } from '../lib/dialogs.js';

const FIELD_TYPES = [['text', 'Short text'], ['longtext', 'Long text'], ['number', 'Number'], ['date', 'Fictional date'], ['boolean', 'Yes / no'], ['dropdown', 'Dropdown'], ['multiselect', 'Multi-select'], ['entryref', 'Entry reference'], ['imageref', 'Image'], ['url', 'Web link']];

/** Template manager (UI-07): sections that pre-fill the body, plus typed fields. Built-ins are duplicated, never edited. */
export default registerView({
  kind: 'templates', title: 'Templates', icon: '📐', singleton: true,
  async mount(el, tab, app) {
    let templates = [], current = null;
    const listEl = h('div', { class: 'stack', style: { minWidth: '250px', maxWidth: '280px' } }), edit = h('div', { class: 'grow' });
    el.append(h('div', { class: 'row spread' }, h('h2', {}, 'Templates'), h('button', { class: 'btn primary', onclick: newTemplate }, '＋ New template')),
      h('p', { class: 'muted' }, 'Templates give new entries a ready-made structure: headings in the body and typed fields in the inspector. Built-in templates can be duplicated and customized.'), h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '20px' } }, listEl, edit));

    async function load(selectId) {
      templates = (await app.api.get('/templates')).items;
      current = templates.find((t) => t.id === (selectId || current?.id)) || templates[0] || null;
      drawList(); drawEdit();
    }
    function drawList() {
      clear(listEl);
      for (const t of app.types) {
        const ts = templates.filter((x) => x.entryType === t.key); if (!ts.length) continue;
        listEl.append(h('div', { class: 'nav-sep', style: { padding: '8px 0 2px' } }, `${t.icon} ${t.plural}`), ...ts.map((x) => h('button', { class: `nav-item ${current?.id === x.id ? 'active' : ''}`, style: { padding: '5px 8px' }, onclick: () => { current = x; drawList(); drawEdit(); } }, x.name, x.isBuiltIn && h('span', { class: 'count' }, 'built in'))));
      }
    }
    async function newTemplate() {
      const v = await formDialog({ title: 'New template', fields: [{ name: 'name', label: 'Name', required: true }, { name: 'entryType', label: 'Entry type', type: 'select', options: app.types.map((t) => ({ value: t.key, label: t.label })) }] });
      if (!v) return;
      const r = await app.api.post('/templates', { name: v.name, entryType: v.entryType, definition: { sections: [{ heading: 'Overview' }], fields: [] } }); await load(r.id);
    }
    function drawEdit() {
      clear(edit);
      if (!current) { edit.append(h('p', { class: 'muted' }, 'No templates.')); return; }
      const t = current, ro = t.isBuiltIn, def = JSON.parse(JSON.stringify(t.definition));
      const name = h('input', { type: 'text', value: t.name, disabled: ro, 'aria-label': 'Template name' });
      const secBox = h('div', { class: 'stack', style: { gap: '6px' } }), fldBox = h('div', { class: 'stack', style: { gap: '6px' } });
      const mv = (arr, i, d) => { [arr[i], arr[i + d]] = [arr[i + d], arr[i]]; drawParts(); };
      function drawParts() {
        clear(secBox).append(...def.sections.map((s, i) => h('div', { class: 'row' }, h('input', { type: 'text', value: s.heading, disabled: ro, 'aria-label': 'Section heading', oninput: (e) => { s.heading = e.target.value; } }),
          !ro && [h('button', { class: 'btn icon', disabled: i === 0, 'aria-label': 'Move up', onclick: () => mv(def.sections, i, -1) }, '↑'), h('button', { class: 'btn icon', disabled: i === def.sections.length - 1, 'aria-label': 'Move down', onclick: () => mv(def.sections, i, 1) }, '↓'), h('button', { class: 'btn icon', 'aria-label': 'Remove section', onclick: () => { def.sections.splice(i, 1); drawParts(); } }, '✕')])));
        if (!ro) secBox.append(h('button', { class: 'btn', onclick: () => { def.sections.push({ heading: '' }); drawParts(); } }, '＋ Section'));
        clear(fldBox).append(...def.fields.map((f, i) => h('div', { class: 'card', style: { padding: '8px' } }, h('div', { class: 'row' },
          h('input', { type: 'text', value: f.name, disabled: ro, placeholder: 'Field name', 'aria-label': 'Field name', oninput: (e) => { f.name = e.target.value; } }),
          h('select', { disabled: ro, 'aria-label': 'Field type', onchange: (e) => { f.type = e.target.value; drawParts(); } }, FIELD_TYPES.map(([v, l]) => h('option', { value: v, selected: f.type === v }, l))),
          h('label', { class: 'row', title: 'Include this field’s text in search' }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, disabled: ro, checked: !!f.searchable, onchange: (e) => { f.searchable = e.target.checked; } }), 'Searchable'),
          !ro && [h('button', { class: 'btn icon', disabled: i === 0, 'aria-label': 'Move up', onclick: () => mv(def.fields, i, -1) }, '↑'), h('button', { class: 'btn icon', disabled: i === def.fields.length - 1, 'aria-label': 'Move down', onclick: () => mv(def.fields, i, 1) }, '↓'), h('button', { class: 'btn icon', 'aria-label': 'Remove field', onclick: () => { def.fields.splice(i, 1); drawParts(); } }, '✕')]),
          ['dropdown', 'multiselect'].includes(f.type) && h('label', { class: 'field', style: { marginTop: '6px' } }, h('span', {}, 'Options (one per line)'), h('textarea', { rows: 3, disabled: ro, oninput: (e) => { f.options = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean); } }, (f.options || []).join('\n'))))));
        if (!ro) fldBox.append(h('button', { class: 'btn', onclick: () => { def.fields.push({ name: '', type: 'text' }); drawParts(); } }, '＋ Field'));
      }
      drawParts();
      edit.append(h('div', { class: 'card stack' }, h('div', { class: 'row spread' }, h('h3', {}, `${app.typeInfo(t.entryType).icon} ${app.typeInfo(t.entryType).label} template`),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: async () => { const r = await app.api.post(`/templates/${t.id}/duplicate`, {}); toast('Duplicated — edit your copy', 'ok'); load(r.id); } }, 'Duplicate'),
          !ro && h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog({ title: 'Delete template?', danger: true, confirmLabel: 'Delete', message: 'Entries created from it keep all their content.' })) { await app.api.del(`/templates/${t.id}`); current = null; load(); } } }, 'Delete'),
          !ro && h('button', { class: 'btn primary', onclick: async () => { try { def.sections = def.sections.filter((s) => s.heading.trim()); def.fields = def.fields.filter((f) => f.name.trim()); await app.api.put(`/templates/${t.id}`, { name: name.value, definition: def }); toast('Template saved', 'ok'); load(t.id); } catch (e) { toast(e.message, 'error'); } } }, 'Save'))),
        ro && h('div', { class: 'banner' }, 'Built-in template (read-only). Use Duplicate to make an editable copy.'),
        h('label', { class: 'field' }, h('span', {}, 'Name'), name), h('h4', { style: { margin: '8px 0 0' } }, 'Body sections'), secBox, h('h4', { style: { margin: '8px 0 0' } }, 'Fields'), fldBox));
    }
    await load();
    return { onShow: () => load() };
  },
});
