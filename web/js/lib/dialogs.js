import { h, clear } from './dom.js';

let toastHost;
export function toast(message, type = 'info', { action, onAction, ms } = {}) {
  if (!toastHost) { toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastHost); }
  const t = h('div', { class: `toast ${type}` }, h('span', {}, message), action && h('button', { onclick: () => { onAction?.(); t.remove(); } }, action));
  toastHost.append(t);
  const life = ms ?? (type === 'error' ? 9000 : 3500);
  if (life > 0) setTimeout(() => t.remove(), life);
  return t;
}

/** Modal dialog. Returns { close, el, content }. Esc and backdrop-click close it (unless `persistent`). */
export function modal({ title, content, footer, wide = false, onClose, persistent = false, className = '' }) {
  const prevFocus = document.activeElement;
  const overlay = h('div', { class: 'overlay', role: 'presentation' });
  const dlg = h('div', { class: `dialog ${wide ? 'wide' : ''} ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Dialog' },
    title && h('header', {}, h('h2', {}, title)),
    h('div', { class: 'content' }, content),
    footer && h('footer', {}, footer));
  overlay.append(dlg);
  const close = (result) => {
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    prevFocus?.focus?.();
    onClose?.(result);
  };
  const onKey = (e) => { if (e.key === 'Escape' && !persistent) { e.stopPropagation(); close(undefined); } };
  document.addEventListener('keydown', onKey, true);
  if (!persistent) overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(undefined); });
  document.body.append(overlay);
  setTimeout(() => (dlg.querySelector('[autofocus], input, select, textarea, button') || dlg).focus(), 0);
  return { close, el: dlg, content: dlg.querySelector('.content') };
}

export function confirmDialog({ title = 'Are you sure?', message, confirmLabel = 'Confirm', danger = false, details }) {
  return new Promise((resolve) => {
    const m = modal({
      title, content: h('div', { class: 'stack' }, h('p', { style: { margin: 0 } }, message), details),
      footer: [h('button', { class: 'btn', onclick: () => m.close(false) }, 'Cancel'), h('button', { class: `btn ${danger ? 'danger solid' : 'primary'}`, autofocus: true, onclick: () => m.close(true) }, confirmLabel)],
      onClose: (r) => resolve(!!r),
    });
  });
}

/** Generic form dialog. fields: [{name,label,type:'text'|'textarea'|'select'|'number'|'checkbox',value,options:[{value,label}],placeholder,required,hint}] */
export function formDialog({ title, fields, submitLabel = 'Save', description, wide = false, validate }) {
  return new Promise((resolve) => {
    const inputs = {};
    const err = h('div', { class: 'banner error hidden', role: 'alert' });
    const form = h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); submit(); } },
      description && h('p', { class: 'muted', style: { margin: 0 } }, description),
      fields.map((f) => {
        let input;
        if (f.type === 'textarea') input = h('textarea', { rows: f.rows || 4, placeholder: f.placeholder || '' }, f.value ?? '');
        else if (f.type === 'select') input = h('select', {}, (f.options || []).map((o) => h('option', { value: o.value, selected: String(o.value) === String(f.value ?? '') }, o.label)));
        else if (f.type === 'checkbox') { input = h('input', { type: 'checkbox', checked: !!f.value }); }
        else input = h('input', { type: f.type || 'text', value: f.value ?? '', placeholder: f.placeholder || '', ...(f.type === 'number' ? { step: f.step || 'any' } : {}) });
        inputs[f.name] = input;
        if (f.type === 'checkbox') return h('label', { class: 'row' }, input, h('span', {}, f.label));
        return h('label', { class: 'field' }, h('span', {}, f.label + (f.required ? ' *' : '')), input, f.hint && h('span', { class: 'hint muted' }, f.hint));
      }),
      err, h('button', { type: 'submit', class: 'hidden' }));
    const get = () => Object.fromEntries(fields.map((f) => { const i = inputs[f.name]; return [f.name, f.type === 'checkbox' ? i.checked : f.type === 'number' ? (i.value === '' ? null : Number(i.value)) : i.value]; }));
    const submit = () => {
      const values = get();
      for (const f of fields) if (f.required && (values[f.name] == null || String(values[f.name]).trim() === '')) { err.textContent = `${f.label} is required`; err.classList.remove('hidden'); inputs[f.name].focus(); return; }
      const problem = validate?.(values);
      if (problem) { err.textContent = problem; err.classList.remove('hidden'); return; }
      m.close(values);
    };
    const m = modal({
      title, wide, content: form,
      footer: [h('button', { class: 'btn', type: 'button', onclick: () => m.close(null) }, 'Cancel'), h('button', { class: 'btn primary', type: 'button', onclick: submit }, submitLabel)],
      onClose: (r) => resolve(r ?? null),
    });
    const first = form.querySelector('input:not([type=checkbox]), textarea, select'); first?.focus();
  });
}
export const promptDialog = ({ title, label, value = '', submitLabel = 'OK', placeholder }) =>
  formDialog({ title, submitLabel, fields: [{ name: 'v', label, value, required: true, placeholder }] }).then((r) => (r ? r.v.trim() : null));

/** Context / dropdown menu anchored to an element or point. items: [{label,icon,onClick,danger,disabled}|'-'] */
export function menu(anchor, items, { x, y } = {}) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const m = h('div', { class: 'menu', role: 'menu' }, items.map((it) => it === '-' ? h('hr') : h('button', { role: 'menuitem', disabled: it.disabled, class: it.danger ? 'danger' : '', style: it.danger ? { color: 'var(--danger)' } : {}, onclick: () => { close(); it.onClick?.(); } }, it.icon && h('span', { class: 'typeicon' }, it.icon), it.label)));
  const r = anchor?.getBoundingClientRect?.() || { left: x, bottom: y, top: y };
  document.body.append(m);
  const left = Math.min(x ?? r.left, window.innerWidth - m.offsetWidth - 8);
  const top = Math.min(y ?? r.bottom + 2, window.innerHeight - m.offsetHeight - 8);
  Object.assign(m.style, { left: `${Math.max(4, left)}px`, top: `${Math.max(4, top)}px` });
  const btns = [...m.querySelectorAll('button')];
  btns[0]?.focus();
  const close = () => { m.remove(); document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', key, true); };
  const outside = (e) => { if (!m.contains(e.target)) close(); };
  const key = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const i = btns.indexOf(document.activeElement); btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length]?.focus(); }
  };
  setTimeout(() => { document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', key, true); }, 0);
  return close;
}

export const emptyState = (icon, title, sub, ...actions) => h('div', { class: 'empty' }, h('div', { class: 'big' }, icon), h('h3', {}, title), sub && h('p', {}, sub), h('div', { class: 'row', style: { justifyContent: 'center' } }, actions));
