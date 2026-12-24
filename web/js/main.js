import { h, clear, debounce, snippetHtml } from './lib/dom.js';
import { api, worldApi } from './lib/api.js';
import { applyAppearance, THEMES } from './lib/appearance.js';
import { toast, modal, confirmDialog, formDialog, promptDialog, menu, emptyState } from './lib/dialogs.js';
import { views, commands, registerCommand, comboFromEvent, keysFor } from './registry.js';
import './views/index.js';
import { renderWelcome } from './views/welcome.js';
import { openPalette } from './views/palette.js';
import { openNewEntryDialog } from './views/newEntry.js';
import { openCapture, openTurnIntoEntry } from './views/capture.js';

const root = document.getElementById('root');
const bus = new EventTarget();
const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

const S = { settings: {}, world: null, wapi: null, types: [], tabs: [], activeId: null, shell: null, counts: {} };
let app;

// ------------------------------------------------------------------ settings & theme
function applySettings() {
  const s = S.settings, r = document.documentElement;
  applyAppearance(s, r);
  r.dataset.density = s.density || 'comfortable';
  r.style.setProperty('--fs', `${s.fontSize || 15}px`);
  r.style.setProperty('--sidebar-w', `${s.sidebarWidth || 230}px`);
  r.style.setProperty('--inspector-w', `${s.inspectorWidth || 280}px`);
  const body = document.querySelector('.body');
  if (body) { body.classList.toggle('no-sidebar', !s.showSidebar); body.classList.toggle('no-inspector', !s.showInspector); }
}
async function saveSettings(patch) { S.settings = await api.put('/api/settings', patch); applySettings(); emit('settings:changed', S.settings); return S.settings; }

// ------------------------------------------------------------------ app facade handed to every view
function makeApp() {
  return {
    get api() { return S.wapi; },
    get world() { return S.world; },
    get settings() { return S.settings; },
    get types() { return S.types; },
    bus, emit,
    typeInfo: (key) => S.types.find((t) => t.key === key) || { key, label: key, plural: key, icon: '📜', group: 'other' },
    reloadTypes: async () => { S.types = (await S.wapi.get('/entry-types')).items; renderSidebar(); return S.types; },
    saveSettings, toast, confirm: confirmDialog, form: formDialog, prompt: promptDialog, menu, modal,
    openTab, closeTab: (id) => closeTab(id), activateTab,
    openEntry: (id, opts = {}) => openTab('entry', { id }, { newTab: opts.newTab }),
    newEntry: (opts) => openNewEntryDialog(app, opts),
    quickCapture: () => openCapture(app),
    turnIntoEntry: (id, done) => openTurnIntoEntry(app, id, done),
    setTabTitle: (tab, title) => { tab.title = title; renderTabs(); persistTabs(); },
    setDirty: (tab, dirty) => { tab.dirty = dirty; renderTabs(); },
    setInspector: (tab, node) => { clear(tab.inspEl); if (node) tab.inspEl.append(node); },
    refreshSidebar: () => renderSidebar(),
    switchWorld: () => leaveWorld(),
    openPalette: (mode) => openPalette(app, mode),
    tabs: () => S.tabs, activeTab: () => S.tabs.find((t) => t.id === S.activeId),
    registerCommand,
    runCommand: (id) => commands.get(id)?.run(app),
  };
}

// ------------------------------------------------------------------ tabs
const tabKey = (kind, params) => (views.get(kind)?.singleton ? kind : `${kind}:${JSON.stringify(params || {}, Object.keys(params || {}).sort())}`);
let seq = 0;

export function openTab(kind, params = {}, { title, newTab = false, activate = true, pinned = false } = {}) {
  const def = views.get(kind);
  if (!def) { toast(`This workspace ("${kind}") is not available`, 'error'); return null; }
  const key = tabKey(kind, params);
  let tab = !newTab && S.tabs.find((t) => t.key === key);
  if (tab) { if (params && !views.get(kind)?.singleton) tab.params = params; if (def.singleton && Object.keys(params).length) { tab.params = params; tab.instance?.onParams?.(params); } if (activate) activateTab(tab.id); return tab; }
  tab = { id: `t${++seq}`, key: newTab ? `${key}#${seq}` : key, kind, params, title: title || def.title || kind, pinned, dirty: false, viewEl: h('div', { class: 'view' }), inspEl: h('div', { class: 'insp-pane hidden' }), mounted: false, instance: null };
  tab.viewEl.classList.add('hidden');
  S.shell.views.append(tab.viewEl); S.shell.inspector.append(tab.inspEl);
  S.tabs.push(tab);
  if (activate) activateTab(tab.id); else renderTabs();
  persistTabs();
  return tab;
}

async function mountTab(tab) {
  if (tab.mounted) return;
  tab.mounted = true;
  const def = views.get(tab.kind);
  tab.viewEl.classList.toggle('fill', !!def.fill);
  try { tab.instance = (await def.mount(tab.viewEl, tab, app)) || {}; }
  catch (e) { console.error(e); clear(tab.viewEl).append(h('div', { class: 'banner error' }, `Could not open this view: ${e.message}`)); tab.instance = {}; }
  updateSaveStatus();
}

export async function activateTab(id) {
  const tab = S.tabs.find((t) => t.id === id);
  if (!tab) return;
  S.activeId = id;
  for (const t of S.tabs) { const on = t.id === id; t.viewEl.classList.toggle('hidden', !on); t.inspEl.classList.toggle('hidden', !on); }
  renderTabs(); renderSidebar();
  syncInspectorVisibility();
  await mountTab(tab);
  tab.instance?.onShow?.();
  syncInspectorVisibility();
  updateSaveStatus();
  persistTabs();
}

export async function closeTab(id, { force = false } = {}) {
  const tab = S.tabs.find((t) => t.id === id);
  if (!tab) return true;
  if (!force && tab.instance) {
    if (tab.instance.flush) { try { await tab.instance.flush(); } catch { /* fall through to dirty check */ } }
    if (tab.instance.isDirty?.() && !(await confirmDialog({ title: 'Unsaved changes', message: `"${tab.title}" has changes that could not be saved. Close it and lose them?`, confirmLabel: 'Discard changes', danger: true }))) return false;
  }
  tab.instance?.unmount?.();
  tab.viewEl.remove(); tab.inspEl.remove();
  const i = S.tabs.indexOf(tab);
  S.tabs.splice(i, 1);
  if (S.activeId === id) {
    const next = S.tabs[Math.min(i, S.tabs.length - 1)];
    if (next) await activateTab(next.id); else { S.activeId = null; openTab(S.settings.startupPage === 'all-entries' ? 'entries' : 'dashboard', {}); }
  } else renderTabs();
  persistTabs();
  return true;
}

const persistTabs = debounce(() => {
  if (!S.world) return;
  const value = { tabs: S.tabs.map((t) => ({ kind: t.kind, params: t.params, title: t.title, pinned: t.pinned })), active: S.tabs.findIndex((t) => t.id === S.activeId) };
  S.wapi?.put('/ui-state/tabs', { value }).catch(() => {});
}, 400);

function renderTabs() {
  const bar = S.shell?.tabs;
  if (!bar) return;
  clear(bar);
  const ordered = [...S.tabs.filter((t) => t.pinned), ...S.tabs.filter((t) => !t.pinned)];
  S.tabs = ordered;
  for (const t of ordered) {
    const el = h('div', {
      class: `tab ${t.id === S.activeId ? 'active' : ''}`, role: 'tab', 'aria-selected': t.id === S.activeId, tabIndex: 0, draggable: true, title: t.title,
      onclick: () => activateTab(t.id),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateTab(t.id); } },
      onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } },
      oncontextmenu: (e) => { e.preventDefault(); menu(null, [
        { label: t.pinned ? 'Unpin tab' : 'Pin tab', onClick: () => { t.pinned = !t.pinned; renderTabs(); persistTabs(); } },
        { label: 'Close tab', onClick: () => closeTab(t.id) },
        { label: 'Close other tabs', onClick: async () => { for (const o of [...S.tabs]) if (o.id !== t.id && !o.pinned) await closeTab(o.id); } },
      ], { x: e.clientX, y: e.clientY }); },
      ondragstart: (e) => e.dataTransfer.setData('text/tab', t.id),
      ondragover: (e) => { e.preventDefault(); el.classList.add('dragover'); },
      ondragleave: () => el.classList.remove('dragover'),
      ondrop: (e) => { e.preventDefault(); el.classList.remove('dragover'); const from = S.tabs.findIndex((x) => x.id === e.dataTransfer.getData('text/tab')); const to = S.tabs.indexOf(t); if (from < 0 || from === to) return; const [m] = S.tabs.splice(from, 1); S.tabs.splice(to, 0, m); renderTabs(); persistTabs(); },
    }, t.pinned && h('span', { 'aria-hidden': 'true' }, '📌'), h('span', { class: 'title' }, t.title), t.dirty && h('span', { class: 'dirty', title: 'Unsaved changes', 'aria-label': 'Unsaved changes' }, '●'),
      h('button', { class: 'x', 'aria-label': `Close ${t.title}`, title: 'Close tab (Ctrl+W / Alt+W)', onclick: (e) => { e.stopPropagation(); closeTab(t.id); } }, '✕'));
    bar.append(el);
  }
}

// ------------------------------------------------------------------ save status in the toolbar
const STATUS_TEXT = { saved: '✓ Saved', saving: 'Saving…', dirty: 'Unsaved changes', failed: '⚠ Save failed' };
function updateSaveStatus() {
  const el = S.shell?.status; if (!el) return;
  const st = app.activeTab()?.instance?.status?.();
  el.textContent = st ? STATUS_TEXT[st] || '' : '';
  el.className = `savestatus ${st === 'failed' ? 'fail' : ''}`;
}
setInterval(() => { if (S.shell) updateSaveStatus(); }, 500);

// ------------------------------------------------------------------ sidebar
const NAV = [
  { id: 'home', icon: '🏠', label: 'Home', kind: 'dashboard' },
  { id: 'inbox', icon: '📝', label: 'Inbox', kind: 'entries', params: { type: 'note' }, group: 'inbox' },
  { id: 'all', icon: '📚', label: 'All Entries', kind: 'entries', params: {} },
  { id: 'organize', icon: '🗂️', label: 'Categories & Folders', kind: 'organize' },
  { sep: 'Lore' },
  { id: 'g-characters', icon: '🧙', label: 'Characters', kind: 'entries', params: { group: 'characters' }, group: 'characters' },
  { id: 'g-places', icon: '🏔️', label: 'Places', kind: 'entries', params: { group: 'places' }, group: 'places' },
  { id: 'g-organizations', icon: '🏛️', label: 'Organizations', kind: 'entries', params: { group: 'organizations' }, group: 'organizations' },
  { id: 'g-other', icon: '🗡️', label: 'Items, Species…', kind: 'entries', params: { group: 'other' }, group: 'other' },
  { sep: 'Worldbuilding' },
  { id: 'chronicles', icon: '⚔️', label: 'Events & Chronicles', kind: 'chronicles' },
  { id: 'family', icon: '🌳', label: 'Family Trees', kind: 'family-trees' },
  { id: 'dynasties', icon: '🛡️', label: 'Dynasties', kind: 'dynasties' },
  { id: 'succession', icon: '👑', label: 'Succession', kind: 'succession' },
  { id: 'calendars', icon: '📅', label: 'Calendars', kind: 'calendars' },
  { id: 'maps', icon: '🗺️', label: 'Maps', kind: 'maps' },
  { id: 'graph', icon: '🕸️', label: 'Relationship Graph', kind: 'graph' },
  { id: 'stories', icon: '📖', label: 'Stories', kind: 'stories' },
  { id: 'names', icon: '🏷️', label: 'Name Generator', kind: 'names' },
  { sep: 'Library' },
  { id: 'templates', icon: '📐', label: 'Templates', kind: 'templates' },
  { id: 'assets', icon: '🖼️', label: 'Assets', kind: 'assets' },
  { id: 'import', icon: '📥', label: 'Import', kind: 'import' },
  { id: 'worldbook', icon: '📖', label: 'World Book', kind: 'worldbook' },
  { id: 'consistency', icon: '🔍', label: 'Consistency Check', kind: 'consistency' },
  { id: 'favorites', icon: '⭐', label: 'Favorites', kind: 'entries', params: { favorite: '1' } },
  { id: 'recent', icon: '🕘', label: 'Recent', kind: 'entries', params: { sort: 'updated', order: 'desc' } },
  { sep: 'AI' },
  { id: 'aichat', icon: '💬', label: 'AI Chat', kind: 'aichat' },
  { id: 'aisettings', icon: '✨', label: 'AI Settings', kind: 'aiSettings' },
  { sep: 'App' },
  { id: 'backup', icon: '💾', label: 'Backup & Restore', kind: 'backup' },
  { id: 'settings', icon: '⚙️', label: 'Settings', kind: 'settings' },
];

async function renderSidebar() {
  const side = S.shell?.sidebarList;
  if (!side) return;
  const active = S.tabs.find((t) => t.id === S.activeId);
  clear(side);
  for (const n of NAV) {
    if (n.sep) { side.append(h('div', { class: 'nav-sep' }, n.sep)); continue; }
    if (!views.has(n.kind)) continue;
    const isActive = active && active.kind === n.kind && (!n.params || JSON.stringify(n.params) === JSON.stringify(active.params || {}));
    const count = n.group ? S.counts[n.group] : n.id === 'all' ? S.counts.total : undefined;
    side.append(h('button', { class: `nav-item ${isActive ? 'active' : ''}`, 'aria-current': isActive ? 'page' : null, onclick: () => openTab(n.kind, n.params || {}, { title: n.label }) },
      h('span', { class: 'typeicon', 'aria-hidden': 'true' }, n.icon), h('span', {}, n.label), count != null && h('span', { class: 'count' }, count)));
  }
}
async function refreshCounts() {
  if (!S.world) return;
  try {
    const d = await S.wapi.get('/dashboard');
    S.counts = { total: d.stats.total };
    for (const t of d.stats.byType) S.counts[t.grp] = (S.counts[t.grp] || 0) + t.count;
    renderSidebar();
  } catch { /* non-critical */ }
}
const refreshCountsSoon = debounce(refreshCounts, 800);

// ------------------------------------------------------------------ shell
function buildShell() {
  const search = h('input', { type: 'search', placeholder: 'Search the archive…  (Ctrl+Shift+F)', 'aria-label': 'Global search', autocomplete: 'off' });
  const status = h('div', { class: 'savestatus', role: 'status', 'aria-live': 'polite' });
  const quick = h('button', { class: 'btn', title: 'New entry (Ctrl+N or Alt+N)', onclick: (e) => menu(e.currentTarget, [
    { icon: '📜', label: 'New entry…', onClick: () => app.newEntry() },
    { icon: '📐', label: 'New entry from template…', onClick: () => app.newEntry({ pickTemplate: true }) },
    '-', ...S.types.filter((t) => t.key !== 'note').slice(0, 9).map((t) => ({ icon: t.icon, label: `New ${t.label.toLowerCase()}`, onClick: () => app.newEntry({ type: t.key }) })),
  ]) }, '＋ New');
  const captureBtn = h('button', { class: 'btn', title: 'Quick note: jot something down, sort it later (Alt+Q)', onclick: () => app.quickCapture() }, '📝 Note');
  const worldBtn = h('button', { class: 'btn', title: 'Switch world', onclick: (e) => menu(e.currentTarget, [{ icon: '🌍', label: S.world.name, disabled: true }, '-', { icon: '🔁', label: 'Switch or manage worlds…', onClick: leaveWorld }]) }, `🌍 ${S.world.name} ▾`);
  const undo = h('button', { class: 'btn icon', title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', onclick: () => app.activeTab()?.instance?.undo?.() }, '↶');
  const redo = h('button', { class: 'btn icon', title: 'Redo (Ctrl+Y)', 'aria-label': 'Redo', onclick: () => app.activeTab()?.instance?.redo?.() }, '↷');
  const sideToggle = h('button', { class: 'btn icon', title: 'Toggle sidebar', 'aria-label': 'Toggle sidebar', onclick: () => saveSettings({ showSidebar: !S.settings.showSidebar }) }, '☰');
  const focusBtn = h('button', { class: 'btn icon', title: 'Focus mode: hide menus for more writing space (Esc to leave)', 'aria-label': 'Focus mode', onclick: () => toggleFocusMode() }, '⛶');
  const inspToggle = h('button', { class: 'btn icon', title: 'Toggle inspector (Ctrl+Shift+D)', 'aria-label': 'Toggle inspector', onclick: () => toggleInspector() }, '▤');
  const settingsBtn = h('button', { class: 'btn icon', title: 'Settings', 'aria-label': 'Settings', onclick: () => openTab('settings', {}, { title: 'Settings' }) }, '⚙');
  const palBtn = h('button', { class: 'btn', title: 'Command palette (Ctrl+K)', onclick: () => openPalette(app) }, '⌘K');
  const sideList = h('nav', { 'aria-label': 'World navigation' });
  const sidebar = h('aside', { class: 'sidebar' }, sideList, h('div', { class: 'resizer', onmousedown: (e) => startResize(e, 'sidebarWidth', 1) }));
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Open tabs' });
  const viewsEl = h('main', { class: 'views' });
  const inspector = h('aside', { class: 'inspector', 'aria-label': 'Inspector' }, h('div', { class: 'resizer', onmousedown: (e) => startResize(e, 'inspectorWidth', -1) }));
  const bodyEl = h('div', { class: 'body' }, sidebar, h('div', { class: 'workspace' }, tabs, viewsEl), inspector);
  const el = h('div', { id: 'app' },
    h('header', { class: 'topbar' }, sideToggle, h('span', { class: 'brand display' }, 'MYTHOS'), worldBtn, h('div', { class: 'search' }, search), quick, captureBtn, undo, redo, h('div', { class: 'grow' }), status, palBtn, focusBtn, inspToggle, settingsBtn),
    bodyEl);
  wireSearch(search);
  S.shell = { el, tabs, views: viewsEl, inspector, sidebarList: sideList, status, search };
  new MutationObserver(syncInspectorVisibility).observe(inspector, { childList: true, subtree: true });
  return el;
}

// The right-hand column only takes space when the open tab actually has inspector content (no empty panel).
function syncInspectorVisibility() {
  const body = document.querySelector('.body'); if (!body) return;
  const t = S.tabs.find((x) => x.id === S.activeId);
  body.classList.toggle('inspector-empty', !t || !t.inspEl.childElementCount);
}
/** The visible writing surface of the active tab (entry or story editor), or null when the tab has none. */
function activeEditorSurface() {
  const view = document.querySelector('#app .view:not(.hidden), #app .views > :not(.hidden)') || document;
  const cands = [...view.querySelectorAll('.editor-body [contenteditable="true"], .editor-body textarea')];
  return cands.find((n) => n.offsetParent !== null) || null;
}
function focusEditor() {
  const el = activeEditorSurface(); if (!el) return false;
  el.focus({ preventScroll: true });
  try { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); } catch { /* textarea */ }
  el.scrollIntoView?.({ block: 'center' });
  return true;
}
function setFocusMode(next) {
  document.body.classList.toggle('focus-mode', next);
  let ex = document.getElementById('focus-exit');
  if (!ex) { ex = h('button', { id: 'focus-exit', class: 'btn', title: 'Leave focus mode (Esc)', onclick: () => toggleFocusMode(false) }, '⛶ Exit focus'); document.body.append(ex); }
  ex.classList.toggle('hidden', !next);
  try { sessionStorage.setItem('mythos:focus', next ? '1' : ''); } catch { /* ignore */ }
}
/**
 * Focus mode hides every menu and puts the cursor in the open entry/story editor. With nothing to write in
 * (a list, the dashboard…), it first asks what to write: continue a recent entry or story, or start a new one.
 */
function toggleFocusMode(on) {
  const next = on ?? !document.body.classList.contains('focus-mode');
  if (!next) { setFocusMode(false); return; }
  if (!S.world) return;
  if (activeEditorSurface()) { setFocusMode(true); setTimeout(focusEditor, 60); return; }
  focusPicker();
}
async function focusPicker() {
  const go = (open) => { m.close(); open(); setFocusMode(true); let n = 0; const t = setInterval(() => { if (focusEditor() || ++n > 20) clearInterval(t); }, 100); };
  let recent = [], stories = [];
  try { [recent, stories] = await Promise.all([S.wapi.get('/entries/recent?limit=6').then((r) => r.items), S.wapi.get('/stories').then((r) => r.items.slice(0, 6))]); } catch { /* offer the new-… buttons only */ }
  const row = (icon, title, sub, onclick) => h('button', { class: 'nav-item', onclick }, h('span', {}, icon), h('span', { class: 'grow' }, title), h('span', { class: 'count' }, sub));
  const m = modal({ title: 'Focus mode — what would you like to write?', content: h('div', { class: 'stack' },
    h('p', { class: 'muted', style: { margin: 0 } }, 'Focus mode hides everything except the text you are writing. Pick something to continue, or start something new.'),
    stories.length ? h('div', {}, h('div', { class: 'nav-sep' }, 'Stories'), ...stories.map((st) => row('📖', st.title, `${st.words ?? ''}${st.words != null ? ' words' : ''}`, () => go(() => openTab('story', { id: st.id }, { title: st.title }))))) : null,
    recent.length ? h('div', {}, h('div', { class: 'nav-sep' }, 'Recent entries'), ...recent.map((e) => row(e.icon || '📜', e.title, e.typeLabel || '', () => go(() => app.openEntry(e.id))))) : null,
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => { m.close(); app.newEntry({ onCreated: (id) => go2(() => app.openEntry(id)) }); } }, '＋ New entry'), h('button', { class: 'btn', onclick: () => { m.close(); openTab('stories', {}, { title: 'Stories' }); toast('Open or create a story, then press the focus button again.'); } }, '📖 Go to Stories'))) });
  const go2 = (open) => { open(); setFocusMode(true); let n = 0; const t = setInterval(() => { if (focusEditor() || ++n > 20) clearInterval(t); }, 100); };
}

function toggleInspector() {
  if (window.innerWidth < 1280) document.querySelector('.body')?.classList.toggle('show-inspector');
  else saveSettings({ showInspector: !S.settings.showInspector });
}
function startResize(e, key, dir) {
  e.preventDefault();
  const startX = e.clientX, start = S.settings[key] || (key === 'sidebarWidth' ? 230 : 280);
  const move = (ev) => { const w = Math.max(160, Math.min(520, start + (ev.clientX - startX) * dir)); S.settings[key] = w; document.documentElement.style.setProperty(key === 'sidebarWidth' ? '--sidebar-w' : '--inspector-w', `${w}px`); };
  const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); saveSettings({ [key]: S.settings[key] }); };
  document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
}

function wireSearch(input) {
  let popup = null, items = [], hl = -1;
  const close = () => { popup?.remove(); popup = null; items = []; hl = -1; };
  const go = (it) => { close(); input.value = ''; if (it) app.openEntry(it.id); };
  const run = debounce(async () => {
    const q = input.value.trim();
    if (!q) return close();
    try {
      const res = await S.wapi.get(`/search${api.qs({ q, limit: 8 })}`);
      items = res.items; hl = -1; popup?.remove();
      popup = h('div', { class: 'menu', style: { left: `${input.getBoundingClientRect().left}px`, top: `${input.getBoundingClientRect().bottom + 4}px`, width: `${Math.max(360, input.offsetWidth)}px` } },
        items.length ? items.map((it, i) => h('button', { onmousedown: (e) => { e.preventDefault(); go(it); }, dataset: { i } }, h('span', { class: 'typeicon' }, app.typeInfo(it.type).icon), h('span', { class: 'grow' }, h('div', {}, it.title), it.snippet && h('div', { class: 'muted', innerHTML: snippetHtml(it.snippet) })))) : h('div', { class: 'muted', style: { padding: '8px 12px' } }, 'No matches'),
        h('hr'), h('button', { onmousedown: (e) => { e.preventDefault(); const q2 = input.value; close(); input.value = ''; openTab('search', { q: q2 }, { title: `Search: ${q2}` }); } }, `See all results for “${q}” ↵`));
      document.body.append(popup);
    } catch { /* ignore */ }
  }, S.settings.searchDebounceMs || 200);
  input.addEventListener('input', run);
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); input.blur(); }
    else if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); hl = (hl + 1) % items.length; popup.querySelectorAll('button[data-i]').forEach((b, i) => b.classList.toggle('hl', i === hl)); }
    else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); hl = (hl - 1 + items.length) % items.length; popup.querySelectorAll('button[data-i]').forEach((b, i) => b.classList.toggle('hl', i === hl)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (hl >= 0) go(items[hl]); else if (input.value.trim()) { const q = input.value.trim(); close(); input.value = ''; openTab('search', { q }, { title: `Search: ${q}` }); } }
  });
}

// ------------------------------------------------------------------ built-in commands & shortcuts
function registerCoreCommands() {
  const add = (id, title, keys, run, extra = {}) => registerCommand({ id, title, keys, run, ...extra });
  add('entry.new', 'New entry', ['Ctrl+N', 'Alt+N'], (a) => a.newEntry());
  add('note.capture', 'Quick note (saves to Inbox)', ['Alt+Q'], (a) => a.quickCapture());
  add('entry.newFromTemplate', 'New entry from template', ['Ctrl+Shift+N', 'Alt+Shift+N'], (a) => a.newEntry({ pickTemplate: true }));
  add('palette.open', 'Command palette', ['Ctrl+K'], (a) => a.openPalette());
  add('search.global', 'Global search', ['Ctrl+Shift+F'], () => { S.shell.search.focus(); S.shell.search.select(); });
  add('tab.close', 'Close tab', ['Ctrl+W', 'Alt+W'], () => app.activeTab() && closeTab(S.activeId));
  add('tab.next', 'Next tab', ['Ctrl+Tab', 'Ctrl+PageDown', 'Alt+ArrowRight'], () => cycleTab(1));
  add('tab.prev', 'Previous tab', ['Ctrl+Shift+Tab', 'Ctrl+PageUp', 'Alt+ArrowLeft'], () => cycleTab(-1));
  add('inspector.toggle', 'Toggle inspector', ['Ctrl+Shift+D'], toggleInspector);
  add('sidebar.toggle', 'Toggle sidebar', [], () => saveSettings({ showSidebar: !S.settings.showSidebar }));
  add('fullscreen.toggle', 'Toggle fullscreen', ['F11'], () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()));
  add('theme.toggle', 'Switch between a light and a dark theme', [], () => saveSettings({ theme: THEMES.find((t) => t.key === S.settings.theme)?.mode === 'dark' ? 'parchment' : 'night' }));
  add('world.switch', 'Switch world…', [], leaveWorld);
  for (const n of NAV.filter((x) => x.kind)) add(`open.${n.id}`, `Open ${n.label}`, [], (a) => a.openTab(n.kind, n.params || {}, { title: n.label }), { when: () => views.has(n.kind) });
  add('focus.toggle', 'Toggle focus mode (more writing space)', ['Ctrl+Shift+M'], () => toggleFocusMode());
  add('save.now', 'Save current entry', ['Ctrl+S'], async () => { try { await app.activeTab()?.instance?.flush?.(); } catch { /* status shows failure */ } });
}
function cycleTab(dir) { if (S.tabs.length < 2) return; const i = S.tabs.findIndex((t) => t.id === S.activeId); activateTab(S.tabs[(i + dir + S.tabs.length) % S.tabs.length].id); }

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('focus-mode') && !document.querySelector('.modal, [role=dialog]')) { toggleFocusMode(false); return; }
  if (!S.world || e.defaultPrevented) return;
  const combo = comboFromEvent(e);
  if (!combo) return;
  if (combo === 'Ctrl+D' && app.activeTab()?.kind === 'entry') { e.preventDefault(); app.activeTab().instance?.duplicate?.(); return; }
  if (combo === 'Ctrl+F' && app.activeTab()?.instance?.findInPage) { e.preventDefault(); app.activeTab().instance.findInPage(); return; }
  for (const cmd of commands.values()) {
    if (!keysFor(cmd, S.settings).includes(combo) || cmd.when?.(app) === false) continue;
    e.preventDefault(); cmd.run(app); return;
  }
});
window.addEventListener('beforeunload', (e) => { if (S.tabs.some((t) => t.instance?.isDirty?.())) { e.preventDefault(); e.returnValue = ''; } });
window.addEventListener('unhandledrejection', (ev) => { if (ev.reason?.name === 'AbortError') { ev.preventDefault(); return; } const m = ev.reason?.message; if (m && ev.reason?.name !== 'AbortError') toast(m, 'error'); });

for (const ev of ['entry:created', 'entry:deleted', 'entry:updated']) bus.addEventListener(ev, () => refreshCountsSoon());

// ------------------------------------------------------------------ world lifecycle
async function enterWorld(id) {
  const overview = await api.post(`/api/worlds/${id}/open`);
  S.world = overview; S.wapi = worldApi(id); S.tabs = []; S.activeId = null; S.counts = {};
  S.types = (await S.wapi.get('/entry-types')).items;
  location.hash = `w=${id}`;
  clear(root).append(buildShell());
  applySettings();
  refreshCounts();
  let restored = false;
  if (S.settings.restoreTabs) {
    try {
      const st = (await S.wapi.get('/ui-state/tabs')).value;
      if (st?.tabs?.length) {
        const created = st.tabs.filter((t) => views.has(t.kind)).map((t) => openTab(t.kind, t.params, { title: t.title, pinned: t.pinned, activate: false }));
        if (created.length) { restored = true; await activateTab((created[st.active] || created[0]).id); }
      }
    } catch { /* start fresh */ }
  }
  if (!restored) openTab(S.settings.startupPage === 'all-entries' ? 'entries' : 'dashboard', {}, { title: 'Home' });
}

async function leaveWorld() {
  for (const t of [...S.tabs]) { if (!(await closeTab(t.id))) return; }
  // Late timers from closed views must not crash: calls on a left world quietly abort.
  const gone = () => Promise.reject(Object.assign(new Error('World closed'), { name: 'AbortError' }));
  setFocusMode(false);
  S.world = null; S.wapi = { base: '', id: null, get: gone, post: gone, put: gone, patch: gone, del: gone, qs: api.qs, assetUrl: () => '', upload: gone }; S.shell = null; S.tabs = [];
  history.replaceState(null, '', location.pathname);
  showWelcome();
}

function showWelcome() {
  clear(root);
  renderWelcome(root, { app: { toast, settings: S.settings, saveSettings }, enter: enterWorld, quit: () => api.post('/api/quit').then(() => { document.body.innerHTML = '<div class="empty"><h2>Mythos has stopped</h2><p>You can close this window.</p></div>'; }) });
}

// ------------------------------------------------------------------ boot
(async function boot() {
  app = makeApp();
  registerCoreCommands();
  try {
    const info = await api.get('/api/app');
    S.settings = info.settings; applySettings();
    const m = /w=([0-9a-f-]{36})/.exec(location.hash);
    if (m) { try { await enterWorld(m[1]); return; } catch { /* fall back to welcome */ } }
    showWelcome();
  } catch (e) {
    clear(root).append(h('div', { class: 'welcome' }, h('div', { class: 'banner error' }, e.message)));
  }
})();
export { app };
