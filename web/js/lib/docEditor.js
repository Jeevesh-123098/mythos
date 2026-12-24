import { h, clear, debounce, fmtDateTime } from './dom.js';
import { mdToHtml, htmlToMd, linkMarkup } from './md.js';
import { formDialog, toast } from './dialogs.js';

/**
 * Reusable document editor used by entries AND stories: Rich text / Markdown / Preview over one Markdown body,
 * debounced serialized autosave with optimistic versioning, local crash-recovery drafts, [[entry links]], image paste.
 *
 * createDocEditor({
 *   app, draftKey, markdown, version, links:Map(id->{id,title,type,exists}), excludeId,
 *   saveDocument: async (markdown, baseVersion) => ({ version }),     // throw ApiError(409) on version conflict
 *   loadRemote:   async () => ({ markdown, version, links:[...] }),   // used by the conflict banner
 *   onDirty(bool), onLinksChanged(), defaultMode, scriptTools, draftExtra(): object, onDraftRestore(d),
 * }) -> editor
 *
 * Public API (also used by the AI panel):
 *   editor.el, editor.modeBar, editor.words
 *   getMarkdown(), setMarkdown(md), getSelection() -> {text, hasSelection}, replaceSelection(md), insertAtCursor(md), appendMarkdown(md)
 *   isDirty(), status(), flush(), touch(), undo(), redo(), focus(), setMode(m), markSaved(version), destroy()
 */
export function createDocEditor(o) {
  const { app } = o;
  const S = {
    mode: o.defaultMode || (app.settings.editorDefaultMode === 'markdown' ? 'markdown' : 'rich'),
    markdown: o.markdown ?? '', version: o.version ?? 1, saved: o.markdown ?? '', links: o.links || new Map(),
    editSeq: 0, savedSeq: 0, saving: false, failed: false, chain: Promise.resolve(), destroyed: false, lastRange: null,
  };
  const banners = h('div', { class: 'stack', style: { padding: '0 28px' } });
  const toolbar = h('div', { class: 'editor-toolbar', role: 'toolbar', 'aria-label': 'Formatting' });
  const rich = h('div', { class: 'rich', contentEditable: 'true', spellcheck: app.settings.spellcheck, role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Document body' });
  const src = h('textarea', { class: 'md-source', spellcheck: app.settings.spellcheck, 'aria-label': 'Markdown source' });
  const preview = h('div', { class: 'preview' });
  const body = h('div', { class: 'editor-body' }, rich, src, preview);
  const words = h('span', { class: 'muted' });
  const modeBtns = {};
  const modeBar = h('div', { class: 'row' }, ...[['rich', 'Rich text'], ['markdown', 'Markdown'], ['preview', 'Preview']].map(([m, l]) => (modeBtns[m] = h('button', { class: 'btn', onclick: () => api.setMode(m) }, l))));
  const el = h('div', { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 } }, banners, toolbar, body);

  const renderCtx = (editable) => ({ worldId: app.world.id, links: S.links, editable });
  const getMd = () => (S.mode === 'rich' ? htmlToMd(rich) : S.mode === 'markdown' ? src.value : S.markdown);
  const dirty = () => S.editSeq !== S.savedSeq;

  function showMode() {
    for (const [k, b] of Object.entries(modeBtns)) { b.classList.toggle('active', k === S.mode); b.setAttribute('aria-pressed', k === S.mode); }
    rich.classList.toggle('hidden', S.mode !== 'rich'); src.classList.toggle('hidden', S.mode !== 'markdown'); preview.classList.toggle('hidden', S.mode !== 'preview'); toolbar.classList.toggle('hidden', S.mode !== 'rich');
    if (S.mode === 'rich') {
      rich.innerHTML = mdToHtml(S.markdown, renderCtx(true)) || '<p><br></p>';
      // An empty paragraph after a heading with no text under it gives the caret somewhere to go (empty paragraphs are never saved).
      for (const hd of rich.querySelectorAll('h1,h2,h3,h4,h5,h6')) { const n = hd.nextElementSibling; if (!n || /^H[1-6]$/.test(n.tagName)) hd.insertAdjacentHTML('afterend', '<p><br></p>'); }
    } else if (S.mode === 'markdown') { src.value = S.markdown; }
    else preview.innerHTML = mdToHtml(S.markdown, renderCtx(false)) || '<p class="muted">Nothing written yet.</p>';
    updateWords();
  }
  const updateWords = debounce(() => { const t = getMd().replace(/[#*_`>\[\]|~-]/g, ' ').trim(); words.textContent = `${t ? t.split(/\s+/).length : 0} words`; }, 400);

  // ---------- drafts (crash recovery) ----------
  const writeDraft = debounce(() => { if (S.destroyed || !dirty()) return; try { localStorage.setItem(o.draftKey, JSON.stringify({ md: getMd(), version: S.version, ts: Date.now(), extra: o.draftExtra?.() })); } catch { /* storage unavailable */ } }, 700);
  const clearDraft = () => { try { localStorage.removeItem(o.draftKey); } catch { /* ignore */ } };
  const autosave = debounce(() => api.flush().catch(() => {}), app.settings.autosaveDelayMs || 1500);

  function touch() { S.editSeq++; S.failed = false; o.onDirty?.(true); writeDraft(); updateWords(); if (app.settings.autosave) autosave(); }

  async function doSave() {
    if (S.destroyed || !dirty()) return;
    const seq = S.editSeq, md = getMd();
    S.saving = true;
    try {
      if (md !== S.saved) { const r = await o.saveDocument(md, S.version); S.version = r.version; S.saved = md; }
      if (o.saveExtra) await o.saveExtra();
      S.savedSeq = seq; S.failed = false; clearBanner('conflict'); clearBanner('failed');
      if (!dirty()) { o.onDirty?.(false); clearDraft(); }
    } catch (e) {
      S.failed = true;
      if (e.status === 409) conflictBanner(); else failBanner(e.message);
      throw e;
    } finally { S.saving = false; }
  }
  const save = () => { S.chain = S.chain.then(doSave, doSave); return S.chain; };

  const bannerEls = {};
  function setBanner(key, node) { clearBanner(key); bannerEls[key] = node; banners.append(node); }
  function clearBanner(key) { bannerEls[key]?.remove(); delete bannerEls[key]; }
  const failBanner = (msg) => setBanner('failed', h('div', { class: 'banner error', role: 'alert' }, h('span', { class: 'grow' }, `Could not save: ${msg} Your text is still here (and kept in a local draft).`), h('button', { class: 'btn', onclick: () => save().catch(() => {}) }, 'Retry')));
  const conflictBanner = () => setBanner('conflict', h('div', { class: 'banner error', role: 'alert' }, h('span', { class: 'grow' }, 'This was changed somewhere else (another tab or window) since you opened it.'),
    h('button', { class: 'btn', onclick: async () => { const d = await o.loadRemote(); S.version = d.version; await save().catch(() => {}); } }, 'Keep my version'),
    h('button', { class: 'btn', onclick: async () => { const d = await o.loadRemote(); if (d.links) S.links = new Map(d.links.map((l) => [l.id, l])); api.setMarkdown(d.markdown, d.version); } }, 'Load their version')));

  // draft recovery banner
  try {
    const d = JSON.parse(localStorage.getItem(o.draftKey) || 'null');
    if (d && (d.md !== S.saved || o.draftDiffers?.(d.extra))) {
      setBanner('draft', h('div', { class: 'banner' }, h('span', { class: 'grow' }, `Unsaved changes from ${fmtDateTime(new Date(d.ts).toISOString())} were recovered.`),
        h('button', { class: 'btn primary', onclick: () => { S.markdown = d.md; clearBanner('draft'); o.onDraftRestore?.(d.extra); showMode(); touch(); } }, 'Restore them'),
        h('button', { class: 'btn', onclick: () => { clearDraft(); clearBanner('draft'); } }, 'Discard')));
    }
  } catch { /* ignore */ }

  rich.addEventListener('input', () => { touch(); linkTrigger(); });
  src.addEventListener('input', () => { touch(); linkTrigger(); });
  for (const t of [rich, src]) t.addEventListener('blur', () => { if (app.settings.autosave && dirty()) autosave.flush(); });
  document.addEventListener('selectionchange', rememberRange);
  function rememberRange() { const sel = getSelection(); if (sel.rangeCount && rich.contains(sel.anchorNode)) S.lastRange = sel.getRangeAt(0).cloneRange(); }

  // ---------- toolbar ----------
  const cmd = (c, v) => { rich.focus(); document.execCommand(c, false, v); touch(); };
  const tb = (label, title, fn) => h('button', { class: 'btn', title, 'aria-label': title, onmousedown: (e) => e.preventDefault(), onclick: fn }, label);
  async function addImage(file) {
    try {
      const a = await app.api.upload(file);
      if (S.mode === 'markdown') insertSrc(`![${a.name}](asset:${a.id})`);
      else if (S.mode === 'rich') { rich.focus(); document.execCommand('insertHTML', false, `<img src="${app.api.assetUrl(a.id)}" data-asset="${a.id}" alt="${a.name.replace(/"/g, '')}">`); touch(); }
    } catch (e) { toast(e.message, 'error'); }
  }
  const insertHtml = (htmlStr) => { rich.focus(); document.execCommand('insertHTML', false, htmlStr); touch(); };
  toolbar.append(
    tb(h('b', {}, 'B'), 'Bold (Ctrl+B)', () => cmd('bold')), tb(h('i', {}, 'I'), 'Italic (Ctrl+I)', () => cmd('italic')), tb(h('s', {}, 'S'), 'Strikethrough', () => cmd('strikeThrough')), h('span', { class: 'sep' }),
    tb('H1', 'Heading 1', () => cmd('formatBlock', '<h1>')), tb('H2', 'Heading 2', () => cmd('formatBlock', '<h2>')), tb('H3', 'Heading 3', () => cmd('formatBlock', '<h3>')), tb('¶', 'Paragraph', () => cmd('formatBlock', '<p>')), h('span', { class: 'sep' }),
    tb('• List', 'Bulleted list', () => cmd('insertUnorderedList')), tb('1. List', 'Numbered list', () => cmd('insertOrderedList')), tb('❝', 'Quote', () => cmd('formatBlock', '<blockquote>')), tb('</>', 'Code block', () => cmd('formatBlock', '<pre>')), tb('―', 'Divider', () => cmd('insertHorizontalRule')), h('span', { class: 'sep' }),
    tb('🔗', 'Web link', async () => { const v = await formDialog({ title: 'Insert link', fields: [{ name: 'url', label: 'Address', placeholder: 'https://…', required: true }] }); if (v && /^(https?:|mailto:)/i.test(v.url)) cmd('createLink', v.url); else if (v) toast('Links must start with http://, https:// or mailto:', 'error'); }),
    tb('[[ ]]', 'Link to an entry (or type [[ )', () => { rich.focus(); document.execCommand('insertText', false, '[['); linkTrigger(); }),
    tb('🖼', 'Insert image', () => { const input = h('input', { type: 'file', accept: 'image/*', onchange: async () => { for (const f of input.files) await addImage(f); } }); input.click(); }),
    tb('▦', 'Insert table', () => insertHtml('<table><thead><tr><th>Heading</th><th>Heading</th></tr></thead><tbody><tr><td>&nbsp;</td><td>&nbsp;</td></tr></tbody></table><p><br></p>')), tb('⌫', 'Clear formatting', () => cmd('removeFormat')));
  if (o.scriptTools) {
    toolbar.append(h('span', { class: 'sep' }), h('span', { class: 'muted' }, 'Script:'),
      tb('Scene', 'Scene heading (INT./EXT. LOCATION – TIME)', () => insertHtml('<h3>INT. LOCATION - DAY</h3><p><br></p>')),
      tb('Character', 'Character cue', () => insertHtml('<p><strong>CHARACTER</strong></p><p><br></p>')),
      tb('(paren)', 'Parenthetical', () => insertHtml('<p><em>(beat)</em></p>')),
      tb('Action', 'Action line', () => cmd('formatBlock', '<p>')),
      tb('Transition', 'Transition', () => insertHtml('<p><strong>CUT TO:</strong></p><p><br></p>')));
  }
  rich.addEventListener('paste', async (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); for (const f of files) await addImage(f); return; }
    e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); // plain text keeps the document clean
  });
  src.addEventListener('paste', async (e) => { const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/')); if (files.length) { e.preventDefault(); for (const f of files) await addImage(f); } });
  for (const t of [rich, src]) { t.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); }); t.addEventListener('drop', async (e) => { const fs = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/')); if (fs.length) { e.preventDefault(); for (const f of fs) await addImage(f); } }); }
  function insertSrc(text) { const s = src.selectionStart, e = src.selectionEnd; src.setRangeText(text, s, e, 'end'); src.dispatchEvent(new Event('input')); }

  // ---------- [[ entry link popup ----------
  let pop = null, popItems = [], popHl = 0, popCtx = null;
  const closePop = () => { pop?.remove(); pop = null; popCtx = null; };
  const linkTrigger = debounce(async () => {
    let before = '', rect = null;
    if (S.mode === 'rich') {
      const sel = getSelection(); if (!sel.rangeCount || !sel.isCollapsed || !rich.contains(sel.anchorNode) || sel.anchorNode.nodeType !== 3) return closePop();
      before = sel.anchorNode.nodeValue.slice(0, sel.anchorOffset); rect = sel.getRangeAt(0).getBoundingClientRect();
    } else if (S.mode === 'markdown') { before = src.value.slice(0, src.selectionStart); rect = src.getBoundingClientRect(); }
    else return;
    const m = /\[\[([^\[\]|\n]{0,60})$/.exec(before);
    if (!m) return closePop();
    popCtx = { query: m[1], len: m[0].length, rect };
    const r = await app.api.get(`/entries/pick${app.api.qs({ q: m[1], exclude: o.excludeId })}`);
    popItems = r.items; popHl = 0; drawPop();
  }, 120);
  function drawPop() {
    pop?.remove();
    const rc = popCtx.rect, top = S.mode === 'rich' ? rc.bottom + 4 : rc.top + 40;
    pop = h('div', { class: 'menu linkpop', role: 'listbox', style: { left: `${Math.min(rc.left, innerWidth - 360)}px`, top: `${Math.min(top, innerHeight - 260)}px` } },
      popItems.map((it, i) => h('button', { role: 'option', class: i === popHl ? 'hl' : '', onmousedown: (e) => { e.preventDefault(); choose(it); } }, h('span', { class: 'typeicon' }, it.icon), h('span', { class: 'grow' }, it.title), h('span', { class: 'muted' }, it.typeLabel))),
      popCtx.query.trim() && h('button', { onmousedown: (e) => { e.preventDefault(); const t = popCtx.query.trim(); const ctx = popCtx; closePop(); app.newEntry({ title: t, onCreated: (nid) => { app.api.get(`/entries/${nid}`).then((d) => choose({ id: nid, title: d.entry.title, type: d.entry.type, icon: d.entry.icon, typeLabel: d.entry.typeLabel }, ctx)); } }); } }, `＋ Create new entry “${popCtx.query.trim()}”…`),
      !popItems.length && !popCtx.query.trim() && h('div', { class: 'muted', style: { padding: '6px 10px' } }, 'Type to find an entry'));
    document.body.append(pop);
  }
  function choose(it, ctx = popCtx) {
    if (!ctx) return;
    S.links.set(it.id, { id: it.id, title: it.title, type: it.type, exists: true });
    if (S.mode === 'rich') {
      const sel = getSelection(), node = sel.anchorNode;
      if (!node || node.nodeType !== 3) { closePop(); return; }
      const off = sel.anchorOffset, r = document.createRange();
      r.setStart(node, Math.max(0, off - ctx.len)); r.setEnd(node, off); r.deleteContents();
      const a = h('a', { class: 'ilink', href: '#', contentEditable: 'false', title: 'Open entry' }, it.title); a.dataset.id = it.id;
      r.insertNode(a); const sp = document.createTextNode(' '); a.after(sp); r.setStartAfter(sp); r.collapse(true); sel.removeAllRanges(); sel.addRange(r);
    } else { const pos = src.selectionStart; src.setRangeText(linkMarkup(it.title, it.id), pos - ctx.len, pos, 'end'); }
    closePop(); touch(); o.onLinksChanged?.();
  }
  const popKeys = (e) => {
    if (!pop) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); popHl = Math.min(popHl + 1, popItems.length - 1); drawPop(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); popHl = Math.max(popHl - 1, 0); drawPop(); }
    else if ((e.key === 'Enter' || e.key === 'Tab') && popItems[popHl]) { e.preventDefault(); choose(popItems[popHl]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(); }
  };
  rich.addEventListener('keydown', popKeys); src.addEventListener('keydown', popKeys);
  rich.addEventListener('blur', () => setTimeout(closePop, 150)); src.addEventListener('blur', () => setTimeout(closePop, 150));

  const linkClick = (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    if (a.classList.contains('ilink')) { e.preventDefault(); const info = S.links.get(a.dataset.id); if (info && info.exists === false) toast('This link is broken: the entry was deleted.', 'error'); else app.openEntry(a.dataset.id, { newTab: e.ctrlKey || e.metaKey }); }
    else if (S.mode === 'rich') { e.preventDefault(); if ((e.ctrlKey || e.metaKey) && /^https?:/.test(a.href)) window.open(a.href, '_blank', 'noopener'); }
  };
  rich.addEventListener('click', linkClick); preview.addEventListener('click', linkClick);

  // ---------- public API ----------
  const api = {
    el, modeBar, words, rich, src,
    getMarkdown: getMd,
    setMarkdown(md, version) {
      S.markdown = md; S.saved = md; if (version != null) S.version = version;
      S.editSeq = S.savedSeq = 0; S.failed = false; clearBanner('conflict'); clearBanner('failed'); clearDraft(); o.onDirty?.(false); showMode();
    },
    /** Selected text as Markdown ('' when nothing is selected). Works in rich and Markdown modes. */
    getSelection() {
      if (S.mode === 'markdown') { const t = src.value.slice(src.selectionStart, src.selectionEnd); return { text: t, hasSelection: !!t }; }
      if (S.mode === 'rich') {
        const r = S.lastRange; if (!r || r.collapsed || !rich.contains(r.commonAncestorContainer)) return { text: '', hasSelection: false };
        const d = document.createElement('div'); d.append(r.cloneContents()); return { text: htmlToMd(d).trim(), hasSelection: true };
      }
      return { text: '', hasSelection: false };
    },
    /** Replace the current selection (or insert at the caret) with Markdown. Falls back to appending when the editor has no caret. */
    replaceSelection(md) {
      if (S.mode === 'preview') api.setMode('rich');
      if (S.mode === 'markdown') { src.focus(); src.setRangeText(md, src.selectionStart, src.selectionEnd, 'end'); touch(); return; }
      rich.focus();
      const sel = getSelection();
      if (S.lastRange && rich.contains(S.lastRange.commonAncestorContainer)) { sel.removeAllRanges(); sel.addRange(S.lastRange); } else { const r = document.createRange(); r.selectNodeContents(rich); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
      document.execCommand('insertHTML', false, mdToHtml(md, renderCtx(true))); touch();
    },
    insertAtCursor(md) { const keep = S.lastRange; if (keep && !keep.collapsed) { const c = keep.cloneRange(); c.collapse(false); S.lastRange = c; } api.replaceSelection(md); },
    appendMarkdown(md) {
      const cur = getMd().replace(/\s+$/, ''); S.markdown = `${cur}${cur ? '\n\n' : ''}${md.trim()}\n`;
      if (S.mode === 'preview') showMode(); else { showMode(); }
      touch();
    },
    setMode(m) { if (m === S.mode) return; S.markdown = getMd(); S.mode = m; showMode(); if (m === 'rich') rich.focus(); else if (m === 'markdown') src.focus(); },
    mode: () => S.mode,
    isDirty: dirty,
    status: () => (S.failed ? 'failed' : S.saving ? 'saving' : dirty() ? 'dirty' : 'saved'),
    async flush() { autosave.cancel(); writeDraft.flush?.(); if (dirty()) await save(); },
    touch, save,
    undo: () => document.execCommand('undo'), redo: () => document.execCommand('redo'),
    focus() { (S.mode === 'rich' ? rich : S.mode === 'markdown' ? src : preview).focus(); },
    version: () => S.version, links: () => S.links, clearDraft,
    refreshLinkTitle(id, title) { const l = S.links.get(id); if (l) { l.title = title; for (const a of el.querySelectorAll(`a.ilink[data-id="${id}"]`)) a.textContent = title; } },
    markLinkBroken(id) { const l = S.links.get(id); if (l) { l.exists = false; for (const a of el.querySelectorAll(`a.ilink[data-id="${id}"]`)) a.classList.add('broken'); } },
    destroy() { S.destroyed = true; closePop(); document.removeEventListener('selectionchange', rememberRange); },
  };
  showMode();
  return api;
}
