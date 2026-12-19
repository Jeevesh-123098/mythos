import { h, clear } from '../../lib/dom.js';
import { entryPicker } from '../../lib/pickers.js';
import { dateEditor } from '../../lib/dateEditor.js';

/** Clickable link to an entry (opens it in a tab). */
export const entryLink = (app, s) => (s ? h('a', { href: '#', class: 'ilink', title: 'Open entry', onclick: (e) => { e.preventDefault(); app.openEntry(s.id); } }, `${s.icon || ''} ${s.title}`.trim()) : h('span', { class: 'muted' }, '—'));

export const hueOf = (id) => { let x = 0; for (const c of String(id)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x % 360; };
export const dynastyColor = (id) => `hsl(${hueOf(id)} 45% 42%)`;

/**
 * Form dialog supporting entry pickers and fictional-date editors.
 * fields: { name, label, type:'text'|'textarea'|'select'|'checkbox'|'entry'|'date', value, options:[{value,label}], entryTypes, required, hint, exclude }
 * entry value in/out: summary {id,title} in, id out. date value in: saved date object, out: input object or null.
 * onSubmit(values) may throw; the message is shown in the dialog. Resolves true when saved, false when cancelled.
 */
export async function editDialog(app, { title, description, fields, submitLabel = 'Save', onSubmit, wide = false }) {
  const getters = {};
  const err = h('div', { class: 'banner error hidden', role: 'alert' });
  const form = h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); submit(); } }, description && h('p', { class: 'muted', style: { margin: 0 } }, description));
  for (const f of fields) {
    if (f.type === 'date') {
      const ed = await dateEditor({ app, value: f.value || null, label: f.label });
      getters[f.name] = { get: () => ed.getValue(), problem: () => ed.problem(), label: f.label };
      form.append(ed.el);
    } else if (f.type === 'entry') {
      const p = entryPicker({ app, types: f.entryTypes, exclude: f.exclude, value: f.value || null, placeholder: f.placeholder || 'Search entries…' });
      getters[f.name] = { get: () => p.getValue(), label: f.label, required: f.required };
      form.append(h('label', { class: 'field' }, h('span', {}, f.label + (f.required ? ' *' : '')), p, f.hint && h('span', { class: 'hint muted' }, f.hint)));
    } else {
      let input;
      if (f.type === 'textarea') input = h('textarea', { rows: 3 }, f.value ?? '');
      else if (f.type === 'select') input = h('select', {}, (f.options || []).map((o) => h('option', { value: o.value, selected: String(o.value) === String(f.value ?? '') }, o.label)));
      else if (f.type === 'checkbox') input = h('input', { type: 'checkbox', checked: !!f.value });
      else input = h('input', { type: 'text', value: f.value ?? '' });
      getters[f.name] = { get: () => (f.type === 'checkbox' ? input.checked : input.value), label: f.label, required: f.required };
      form.append(f.type === 'checkbox' ? h('label', { class: 'row' }, input, h('span', {}, f.label)) : h('label', { class: 'field' }, h('span', {}, f.label + (f.required ? ' *' : '')), input, f.hint && h('span', { class: 'hint muted' }, f.hint)));
    }
  }
  form.append(err, h('button', { type: 'submit', class: 'hidden' }));
  return new Promise((resolve) => {
    const m = app.modal({ title, wide, content: form, onClose: (r) => resolve(!!r),
      footer: [h('button', { class: 'btn', type: 'button', onclick: () => m.close(false) }, 'Cancel'), h('button', { class: 'btn primary', type: 'button', onclick: () => submit() }, submitLabel)] });
    const show = (msg) => { err.textContent = msg; err.classList.remove('hidden'); };
    let busy = false;
    async function submit() {
      if (busy) return;
      const values = {};
      for (const [k, g] of Object.entries(getters)) {
        const prob = g.problem?.(); if (prob) return show(`${g.label}: ${prob}`);
        values[k] = g.get();
        if (g.required && (values[k] == null || String(values[k]).trim() === '')) return show(`${g.label} is required`);
      }
      busy = true;
      try { await onSubmit(values); m.close(true); } catch (e) { show(e.message || 'Could not save'); busy = false; }
    }
  });
}

export function showWarnings(app, warnings) { for (const w of warnings || []) app.toast(`⚠ ${typeof w === 'string' ? w : w.message}`, 'info', { ms: 8000 }); }

/** Small helper for a titled section with an action button. */
export const sectionHead = (title, ...actions) => h('div', { class: 'row spread', style: { marginBottom: '4px' } }, h('strong', {}, title), h('div', { class: 'row' }, actions));
export const note = (t) => h('div', { class: 'muted' }, t);
export { h, clear };
