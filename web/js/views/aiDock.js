import { h } from '../lib/dom.js';
import { mountAiPanel } from '../lib/aiPanel.js';

/**
 * Docks the AI assistant into every entry editor. The editor view announces itself with the `editor:ready`
 * bus event; this adds an "AI" toggle to the editor head and a collapsible drawer on the right of the editor.
 * (The app object is reached through a dynamic import so this module does not form a static import cycle with main.js.)
 */
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

function attach(app, { kind, id, editor, el }) {
  if (kind !== 'entry') return;
  const drawer = h('aside', { class: 'ai-drawer hidden', 'aria-label': 'AI assistant' });
  let panel = null;
  const titleIn = el.querySelector('.title-input');
  const btn = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false', title: 'AI writing assistant', onclick: () => toggle() }, '✨ AI');
  const open = () => {
    if (!panel) { panel = mountAiPanel({ app, editor, ownerKind: 'entry', ownerId: id, title: () => titleIn?.value || '', onClose: () => toggle(false) }); drawer.append(panel.el); } else panel.refresh();
  };
  function toggle(force) {
    const on = force ?? drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !on); btn.setAttribute('aria-pressed', String(on)); btn.classList.toggle('active', on);
    lsSet('mythos:ai:open', on ? '1' : '0');
    if (on) open();
  }
  const star = el.querySelector('.editor-head [aria-label="Favorite"]');
  if (star) star.parentElement.insertBefore(btn, star); else el.querySelector('.editor-head')?.append(btn);
  el.classList.add('ai-host');
  el.append(drawer);
  if (lsGet('mythos:ai:open') === '1') toggle(true);
  const orig = editor.destroy;
  editor.destroy = () => { panel?.destroy(); orig.call(editor); };
}

import('../main.js').then(({ app }) => {
  app?.bus.addEventListener('editor:ready', (ev) => attach(app, ev.detail || {}));
}).catch((e) => console.error('AI dock could not start', e));
