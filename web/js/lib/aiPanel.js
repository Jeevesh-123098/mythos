import { h, clear, debounce } from './dom.js';
import { api, ApiError } from './api.js';
import { toast } from './dialogs.js';
import { linkMarkup } from './md.js';

/**
 * AI writing assistant panel. It only PROPOSES text: results are shown as a preview, and nothing touches the
 * document until the author presses Insert / Replace / Append. The server builds the prompt and calls the provider
 * (so the API key never reaches the browser); /api/ai/preview returns exactly what /api/ai/chat will send.
 */

export const approxTokens = (chars) => Math.ceil(chars / 4);

/** POST /api/ai/chat and read the Server-Sent Events stream. Throws Error(message) for any failure. */
export async function streamChat(spec, { signal, onDelta, url = '/api/ai/chat' } = {}) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'X-Mythos': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(spec), credentials: 'same-origin', signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, 'offline', 'Cannot reach the Mythos server. Is the Mythos window still running?');
  }
  if (!res.ok) {
    let e = {}; try { e = (await res.json()).error || {}; } catch { /* not json */ }
    throw new ApiError(res.status, e.code || 'error', e.message || `Request failed (${res.status})`);
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', finish = null;
  const handle = (block) => {
    for (const line of block.split('\n')) {
      if (!line.startsWith('data:')) continue;
      let ev; try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (ev.error) throw new Error(ev.error);
      if (ev.delta) onDelta?.(ev.delta);
      if (ev.done) finish = ev.finishReason || 'stop';
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
  }
  if (buf.trim()) handle(buf);
  return { finishReason: finish };
}

export const getAiConfig = () => api.get('/api/ai/config');

const ACTIONS = [
  { id: 'continue', label: 'Continue writing', hint: 'Adds new text after the end of your text.' },
  { id: 'rewrite', label: 'Rewrite selection', hint: 'Select a passage in the editor first.' },
  { id: 'summarize', label: 'Summarize', hint: 'Summarizes the chosen text.' },
  { id: 'ideas', label: 'Suggest names / ideas', hint: 'A bulleted list of suggestions.' },
  { id: 'section', label: 'Draft a section', hint: 'Writes one section, for example “History”.' },
  { id: 'draft', label: 'Draft whole entry', hint: 'Uses the title and the template headings.', entryOnly: true },
  { id: 'contradictions', label: 'Check for contradictions', hint: 'A report of possible conflicts. It never edits your text.' },
  { id: 'custom', label: 'Custom instruction', hint: 'Ask for anything.' },
];
const TONES = [['vivid', 'More vivid'], ['formal', 'More formal'], ['darker', 'Darker'], ['lighter', 'Lighter'], ['simpler', 'Simpler'], ['shorter', 'Shorter'], ['longer', 'Longer'], ['expand', 'Expand'], ['custom', 'Custom instruction…']];

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

export function mountAiPanel({ app, editor, ownerKind = 'entry', ownerId, title, getExtraContext, onClose }) {
  const S = { cfg: null, action: lsGet('mythos:ai:action') || 'continue', textMode: 'document', linked: new Set(), linkedTouched: false, rel: false, fam: false, fields: false, run: null, preview: null, destroyed: false, entryType: null };
  const el = h('div', { class: 'ai-panel', role: 'region', 'aria-label': 'AI assistant' });
  const getTitle = () => (typeof title === 'function' ? title() : title) || '';

  // ---------------------------------------------------------------- controls
  const actionSel = h('select', { 'aria-label': 'What should the AI do?', onchange: () => { S.action = actionSel.value; lsSet('mythos:ai:action', S.action); if (S.action === 'contradictions' && !S.linkedTouched) for (const l of linkedItems()) S.linked.add(l.id); drawOptions(); drawContext(); refreshPreview(); } });
  const optionsBox = h('div', { class: 'ai-options stack' });
  const ctxBox = h('div', { class: 'ai-context stack' });
  const o = { tone: 'vivid', length: 'medium', text: '', heading: '', toneText: '' };
  const tokenLine = h('div', { class: 'ai-tokens muted', 'aria-live': 'polite' });
  const noteBox = h('div', { class: 'ai-notes' });
  const sysPre = h('pre', { class: 'ai-pre' }), userPre = h('pre', { class: 'ai-pre' });
  const sentBox = h('details', { class: 'ai-sent', ontoggle: () => { if (sentBox.open) refreshPreview(); } }, h('summary', {}, 'Show exactly what will be sent'),
    h('div', { class: 'muted' }, 'This is the complete request, as the provider will receive it.'), h('strong', {}, 'System prompt'), sysPre, h('strong', {}, 'Message'), userPre);
  const goBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => generate() }, '✨ Generate');
  const stopBtn = h('button', { class: 'btn hidden', type: 'button', onclick: () => S.run?.ctrl.abort() }, '■ Stop');
  const err = h('div', { class: 'banner error hidden', role: 'alert' });
  const resultBox = h('div', { class: 'ai-result hidden' });
  const setupBox = h('div', { class: 'ai-setup hidden' });
  const mainBox = h('div', { class: 'stack ai-main' });

  const linkedItems = () => [...editor.links().values()].filter((l) => l.exists !== false);
  const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);

  function drawOptions() {
    clear(optionsBox);
    const input = (key, ph, tag = 'input') => h(tag, { type: 'text', placeholder: ph, value: o[key], rows: tag === 'textarea' ? 3 : undefined, 'aria-label': ph, oninput: (e) => { o[key] = e.target.value; refreshPreviewSoon(); } });
    const a = ACTIONS.find((x) => x.id === S.action);
    optionsBox.append(h('div', { class: 'muted' }, a.hint));
    if (S.action === 'continue') optionsBox.append(field('Length', h('select', { onchange: (e) => { o.length = e.target.value; refreshPreviewSoon(); } }, [['short', 'Short (~80 words)'], ['medium', 'Medium (~200 words)'], ['long', 'Long (~450 words)']].map(([v, l]) => h('option', { value: v, selected: o.length === v }, l)))), field('Direction (optional)', input('text', 'e.g. the stranger reaches the gate')));
    else if (S.action === 'rewrite') {
      const custom = h('div', { class: o.tone === 'custom' ? '' : 'hidden' }, input('toneText', 'Describe the change…', 'textarea'));
      optionsBox.append(field('Tone', h('select', { onchange: (e) => { o.tone = e.target.value; custom.classList.toggle('hidden', o.tone !== 'custom'); refreshPreviewSoon(); } }, TONES.map(([v, l]) => h('option', { value: v, selected: o.tone === v }, l)))), custom, selectionLine);
    } else if (S.action === 'summarize') optionsBox.append(field('Focus (optional)', input('text', 'e.g. the political situation')));
    else if (S.action === 'ideas') optionsBox.append(field('What for?', input('text', 'e.g. names for a harbour town, plot twists…')), h('div', { class: 'muted' }, 'Leave empty to suggest ideas for this ' + (ownerKind === 'chapter' ? 'chapter' : 'entry') + '.'));
    else if (S.action === 'section') {
      const heads = [...editor.getMarkdown().matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim()).slice(0, 8);
      const inp = input('heading', 'Section heading, e.g. History');
      optionsBox.append(field('Section', inp), heads.length ? h('div', { class: 'row wrap' }, heads.map((t) => h('button', { type: 'button', class: 'chip', onclick: () => { o.heading = t; inp.value = t; refreshPreviewSoon(); } }, t))) : null);
    } else if (S.action === 'draft') optionsBox.append(field('Notes for the draft (optional)', input('text', 'e.g. a proud, declining house', 'textarea')));
    else if (S.action === 'contradictions') optionsBox.append(h('div', { class: 'muted' }, 'Tick the linked entries to compare against below. The result is a report; it cannot change your text.'));
    else optionsBox.append(field('Instruction', input('text', 'What should the AI write?', 'textarea')));
  }
  const selectionLine = h('div', { class: 'ai-selection muted' });
  function drawSelection() {
    const s = editor.getSelection();
    selectionLine.textContent = s.hasSelection ? `Selected: ${s.text.length.toLocaleString()} characters` : 'Nothing is selected. Select a passage in the editor, then come back here.';
    selectionLine.classList.toggle('warn', S.action === 'rewrite' && !s.hasSelection);
  }

  function drawContext() {
    clear(ctxBox);
    const radio = (v, l) => h('label', { class: 'row ai-check' }, h('input', { type: 'radio', name: `ai-text-${ownerId}`, checked: S.textMode === v, onchange: () => { S.textMode = v; refreshPreview(); } }), l);
    ctxBox.append(h('div', { class: 'ai-group' }, h('strong', {}, 'Current text'), radio('document', 'Whole document'), radio('selection', 'Selected text only'), radio('none', 'Don’t send my text')));
    const links = linkedItems();
    const lg = h('div', { class: 'ai-group' }, h('strong', {}, 'Linked entries'));
    if (!links.length) lg.append(h('div', { class: 'muted' }, 'This text has no [[links]] to other entries yet.'));
    for (const l of links) lg.append(h('label', { class: 'row ai-check' }, h('input', { type: 'checkbox', checked: S.linked.has(l.id), onchange: (e) => { S.linkedTouched = true; e.target.checked ? S.linked.add(l.id) : S.linked.delete(l.id); refreshPreview(); } }), h('span', { class: 'grow' }, l.title), l.type ? h('span', { class: 'muted' }, app.typeInfo?.(l.type)?.label || '') : null));
    if (links.length) lg.append(h('div', { class: 'muted' }, 'Each sends its title, type and the first ~1,500 characters.'));
    ctxBox.append(lg);
    if (ownerKind === 'entry') {
      const cb = (key, label) => h('label', { class: 'row ai-check' }, h('input', { type: 'checkbox', checked: S[key], onchange: (e) => { S[key] = e.target.checked; refreshPreview(); } }), label);
      ctxBox.append(h('div', { class: 'ai-group' }, h('strong', {}, 'This entry’s data'), cb('rel', 'Relationships'), S.entryType === 'character' ? cb('fam', 'Family (parents, spouses, children)') : null, cb('fields', 'Fields from the template')));
    }
  }

  // ---------------------------------------------------------------- spec / preview
  function buildSpec() {
    const sel = editor.getSelection();
    const extraRaw = getExtraContext?.();
    const extra = typeof extraRaw === 'string' ? extraRaw : extraRaw?.extra || '';
    const instruction = S.action === 'rewrite' ? (o.tone === 'custom' ? o.toneText : '') : o.text;
    return {
      worldId: app.world.id, ownerKind, entryId: ownerKind === 'entry' ? ownerId : undefined, title: getTitle(),
      action: S.action, tone: o.tone, length: o.length, instruction, sectionHeading: o.heading,
      text: S.textMode === 'document' ? editor.getMarkdown() : '', selection: sel.text,
      context: { text: S.textMode, linkedIds: [...S.linked].filter((id) => linkedItems().some((l) => l.id === id)), relationships: S.rel, family: S.fam, fields: S.fields },
      extra,
    };
  }
  const pending = { n: 0 };
  async function refreshPreview() {
    if (S.destroyed || !S.cfg?.configured) return;
    drawSelection();
    const n = ++pending.n;
    try {
      const p = await api.post('/api/ai/preview', buildSpec());
      if (n !== pending.n) return;
      S.preview = p;
      tokenLine.textContent = `≈ ${p.approxTokens.toLocaleString()} tokens will be sent · context ${p.contextChars.toLocaleString()} of ${p.contextLimit.toLocaleString()} characters`;
      tokenLine.classList.remove('warn');
      sysPre.textContent = p.system; userPre.textContent = p.user;
      clear(noteBox).append(...p.truncated.map((t) => h('div', { class: 'ai-note' }, '⚠ ', t)));
    } catch (e) {
      if (n !== pending.n) return;
      S.preview = null;
      tokenLine.textContent = e.message; tokenLine.classList.add('warn');
      sysPre.textContent = userPre.textContent = '';
      clear(noteBox);
    }
  }
  const refreshPreviewSoon = debounce(refreshPreview, 450);

  // ---------------------------------------------------------------- generate / results
  async function generate() {
    if (S.run) return;
    err.classList.add('hidden');
    const sel = editor.getSelection();
    const ctrl = new AbortController();
    const run = S.run = { ctrl, text: '', hadSelection: sel.hasSelection, action: S.action, spec: buildSpec() };
    goBtn.disabled = true; stopBtn.classList.remove('hidden');
    resultBox.classList.remove('hidden');
    drawResult(true);
    try {
      const r = await streamChat(run.spec, { signal: ctrl.signal, onDelta: (d) => { run.text += d; ta.value = run.text; ta.scrollTop = ta.scrollHeight; sizeTa(); } });
      if (r.finishReason === 'length') showNote('The reply hit the “max tokens” limit and may be cut off. Raise it in AI settings if you need longer replies.');
    } catch (e) {
      if (e.name !== 'AbortError') { err.textContent = e.message; err.classList.remove('hidden'); }
    } finally {
      S.run = null; goBtn.disabled = false; stopBtn.classList.add('hidden');
      S.last = run;
      if (!run.text.trim()) resultBox.classList.add('hidden'); else drawResult(false);
    }
  }
  const ta = h('textarea', { class: 'ai-out', rows: 6, 'aria-label': 'AI result preview (editable)', spellcheck: false });
  const sizeTa = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight + 2, 420)}px`; };
  ta.addEventListener('input', sizeTa);
  const resultNote = h('div', { class: 'ai-note hidden' });
  const showNote = (t) => { resultNote.textContent = `⚠ ${t}`; resultNote.classList.remove('hidden'); };
  const btnRow = h('div', { class: 'row wrap ai-actions' });

  /** The model uses [[Title]]; turn titles of linked entries into real links and drop the brackets from anything else. */
  function linkify(md) {
    const byTitle = new Map(linkedItems().map((l) => [l.title.toLowerCase(), l]));
    return md.replace(/\[\[([^\]|\n]+)\]\]/g, (_m, t) => { const l = byTitle.get(t.trim().toLowerCase()); return l ? linkMarkup(l.title, l.id) : t; });
  }
  const text = () => linkify(ta.value.trim());
  function drawResult(streaming) {
    ta.readOnly = streaming;
    if (streaming) { ta.value = ''; resultNote.classList.add('hidden'); }
    sizeTa();
    const run = S.last, report = (S.run?.action || run?.action) === 'contradictions';
    clear(btnRow);
    if (streaming) { btnRow.append(h('span', { class: 'muted' }, 'Writing…')); return; }
    const b = (label, fn, opts = {}) => h('button', { class: `btn ${opts.primary ? 'primary' : ''}`, type: 'button', disabled: opts.disabled, title: opts.title, onclick: fn }, label);
    if (!report) btnRow.append(
      b('Insert', () => { editor.insertAtCursor(text()); toast('Inserted into your text', 'ok'); }, { primary: true, title: 'Insert at the cursor (after the selection, if any)' }),
      b('Replace selection', () => { editor.replaceSelection(text()); toast('Replaced the selection', 'ok'); }, { disabled: !run?.hadSelection, title: run?.hadSelection ? 'Replace the selected text with this result' : 'Nothing was selected when you generated this' }),
      b('Append', () => { editor.appendMarkdown(text()); toast('Added at the end', 'ok'); }));
    btnRow.append(
      b('Copy', async () => { try { await navigator.clipboard.writeText(ta.value); toast('Copied', 'ok'); } catch { ta.select(); document.execCommand('copy'); toast('Copied', 'ok'); } }),
      b('Regenerate', () => generate()),
      b('Discard', () => { resultBox.classList.add('hidden'); ta.value = ''; S.last = null; }));
  }
  resultBox.append(h('div', { class: 'ai-result-head' }, h('strong', {}, 'Preview'), h('span', { class: 'muted' }, 'Not in your document yet. You can edit it here first.')), ta, resultNote, btnRow);

  // ---------------------------------------------------------------- setup state
  function drawSetup() {
    clear(setupBox).append(h('div', { class: 'ai-setup-card' },
      h('div', { class: 'big' }, '✨'), h('h4', {}, 'Set up the AI assistant'),
      h('p', {}, 'Connect any OpenAI-compatible service (OpenAI, OpenRouter, or a local model such as Ollama or LM Studio) to get writing help right here.'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => app.openTab('aiSettings', {}, { title: 'AI settings' }) }, 'Open AI settings'),
      h('p', { class: 'muted' }, 'Nothing is sent anywhere until you set this up and press Generate.')));
  }
  async function loadConfig() {
    try { S.cfg = await getAiConfig(); } catch (e) { S.cfg = null; err.textContent = e.message; err.classList.remove('hidden'); }
    const ok = !!S.cfg?.configured;
    setupBox.classList.toggle('hidden', ok); mainBox.classList.toggle('hidden', !ok);
    if (ok) refreshPreview();
  }

  // ---------------------------------------------------------------- assemble
  for (const a of ACTIONS) if (!(a.entryOnly && ownerKind !== 'entry')) actionSel.append(h('option', { value: a.id, selected: a.id === S.action }, a.label));
  if (![...actionSel.options].some((x) => x.value === S.action)) S.action = 'continue';
  actionSel.value = S.action;
  mainBox.append(
    field('What should the AI do?', actionSel), optionsBox,
    h('details', { class: 'ai-ctx-details', open: true }, h('summary', {}, 'Context to send'), ctxBox),
    tokenLine, noteBox, sentBox,
    h('div', { class: 'row' }, goBtn, stopBtn), err, resultBox);
  el.append(
    h('div', { class: 'ai-head row spread' }, h('strong', {}, '✨ AI assistant'), h('span', { class: 'row' },
      h('button', { class: 'btn ghost icon', type: 'button', title: 'AI settings', 'aria-label': 'AI settings', onclick: () => app.openTab('aiSettings', {}, { title: 'AI settings' }) }, '⚙'),
      onClose ? h('button', { class: 'btn ghost icon', type: 'button', title: 'Close', 'aria-label': 'Close AI panel', onclick: onClose }, '✕') : null)),
    h('div', { class: 'ai-body' }, setupBox, mainBox),
    h('div', { class: 'ai-foot muted' }, 'Your text goes to the provider you configured. The AI never changes your document by itself.'));
  drawSetup(); drawOptions(); drawContext(); drawSelection();
  mainBox.classList.add('hidden');

  // Linked entries, selection and the document change while the author writes.
  const onDocInput = () => {
    if (S.destroyed) return;
    const sig = linkedItems().map((l) => l.id).join();
    if (sig !== S.sig) { S.sig = sig; drawContext(); }
    drawSelection(); refreshPreviewSoon();
  };
  const onSel = debounce(() => { if (!S.destroyed && el.offsetParent !== null) drawSelection(); }, 200);
  editor.el?.addEventListener('input', onDocInput);
  document.addEventListener('selectionchange', onSel);
  const onCfg = () => loadConfig();
  app.bus.addEventListener('ai:config-changed', onCfg);

  (async () => {
    if (ownerKind === 'entry') { try { const r = await app.api.get(`/entries/resolve?ids=${ownerId}`); S.entryType = r.items?.[0]?.type || null; drawContext(); } catch { /* optional */ } }
    await loadConfig();
  })();

  return {
    el,
    /** Call when the panel becomes visible again: re-read config and the editor state. */
    refresh() { loadConfig(); drawContext(); drawOptions(); },
    destroy() { S.destroyed = true; S.run?.ctrl.abort(); editor.el?.removeEventListener('input', onDocInput); document.removeEventListener('selectionchange', onSel); app.bus.removeEventListener('ai:config-changed', onCfg); el.remove(); },
  };
}
