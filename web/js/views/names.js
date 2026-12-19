import { h, clear, debounce } from '../lib/dom.js';
import { api } from '../lib/api.js';
import { toast } from '../lib/dialogs.js';
import { registerView } from '../registry.js';
import { entryPicker } from '../lib/pickers.js';
import { streamChat, getAiConfig } from '../lib/aiPanel.js';

/** What kind of name -> entry types whose titles are the best examples (and the type created from a result). */
const KINDS = [
  { id: 'person', label: 'Person / character', types: ['character'], create: 'character' },
  { id: 'place', label: 'Place (town, region, landmark)', types: ['location', 'kingdom'], create: 'location' },
  { id: 'house', label: 'House / dynasty / family', types: ['dynasty'], create: 'dynasty' },
  { id: 'organization', label: 'Organization / guild / order', types: ['organization'], create: 'organization' },
  { id: 'item', label: 'Item / artifact', types: ['item'], create: 'item' },
  { id: 'creature', label: 'Creature / species', types: ['species'], create: 'species' },
  { id: 'other', label: 'Something else…', types: [], create: null },
];
const SOURCE_TYPES = ['species', 'kingdom', 'organization', 'location', 'religion', 'dynasty'];

/** One name per line; strips numbering, bullets, quotes and commentary. */
export function parseNames(text, existing = new Set()) {
  const seen = new Set(), out = [];
  for (let line of String(text).split('\n')) {
    line = line.replace(/^\s*(?:[-*•–]|\d+[.)])\s*/, '').replace(/\*\*|__/g, '').replace(/^["“'`]+|["”'`]+$/g, '').replace(/[,;]+$/, '').trim();
    if (!line || line.length > 60 || /:$/.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key) || existing.has(key)) continue;
    seen.add(key); out.push(line);
  }
  return out;
}

export default registerView({
  kind: 'names', title: 'Name Generator', icon: '🏷️', singleton: true,
  async mount(el, tab, app) {
    const S = { culture: null, kindId: 'person', examples: [], picked: new Set(), names: [], run: null, token: 0, configured: true };
    const kind = () => KINDS.find((k) => k.id === S.kindId);

    const picker = entryPicker({ app, types: SOURCE_TYPES, placeholder: 'Choose a culture, species, kingdom, faction or region…', onSelect: (it) => { S.culture = it; loadExamples(); } });
    const style = h('textarea', { rows: 2, placeholder: 'Or describe the style in words, e.g. “short, harsh dwarven names with hard consonants”', 'aria-label': 'Style description', oninput: () => previewSoon() });
    const kindSel = h('select', { 'aria-label': 'Kind of name', onchange: (e) => { S.kindId = e.target.value; otherIn.classList.toggle('hidden', S.kindId !== 'other'); loadExamples(); } }, KINDS.map((k) => h('option', { value: k.id }, k.label)));
    const otherIn = h('input', { type: 'text', class: 'hidden', placeholder: 'What are you naming? e.g. ship, tavern, spell', 'aria-label': 'Custom kind of name', oninput: () => previewSoon() });
    const count = h('input', { type: 'number', min: 1, max: 40, value: 12, 'aria-label': 'How many names', oninput: () => previewSoon() });
    const extra = h('input', { type: 'text', placeholder: 'Extra direction (optional), e.g. “noble families, three syllables”', 'aria-label': 'Extra direction', oninput: () => previewSoon() });
    const exBox = h('div', { class: 'ai-examples row wrap' });
    const exInfo = h('div', { class: 'muted' });
    const results = h('div', { class: 'ai-names row wrap', 'aria-live': 'polite' });
    const err = h('div', { class: 'banner error hidden', role: 'alert' });
    const setup = h('div', { class: 'banner hidden' }, 'The AI is not set up yet. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openTab('aiSettings', {}, { title: 'AI settings' }); } }, 'Open AI settings'), ' to connect a provider.');
    const tokenLine = h('div', { class: 'muted' });
    const sysPre = h('pre', { class: 'ai-pre' }), userPre = h('pre', { class: 'ai-pre' });
    const sent = h('details', { class: 'ai-sent', ontoggle: () => { if (sent.open) refreshPreview(); } }, h('summary', {}, 'Show exactly what will be sent'), h('strong', {}, 'System prompt'), sysPre, h('strong', {}, 'Message'), userPre);
    const goBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => generate() }, '✨ Generate names');
    const stopBtn = h('button', { class: 'btn hidden', type: 'button', onclick: () => S.run?.abort() }, '■ Stop');
    const clearBtn = h('button', { class: 'btn ghost hidden', type: 'button', onclick: () => { S.names = []; drawNames(); } }, 'Clear results');

    const existingTitles = () => new Set(S.examples.map((x) => x.title.toLowerCase()));

    async function loadExamples() {
      const n = ++S.token;
      try {
        const r = await app.api.post('/ai/name-examples', { cultureId: S.culture?.id || null, types: kind().types, limit: 60 });
        if (n !== S.token) return;
        S.examples = r.items; S.picked = new Set(r.items.map((x) => x.id));
      } catch (e) { S.examples = []; S.picked = new Set(); toast(e.message, 'error'); }
      drawExamples(); refreshPreview();
    }
    function drawExamples() {
      clear(exBox);
      for (const x of S.examples) exBox.append(h('label', { class: 'chip ai-ex' }, h('input', { type: 'checkbox', checked: S.picked.has(x.id), style: { width: 'auto', minHeight: 0 }, onchange: (e) => { e.target.checked ? S.picked.add(x.id) : S.picked.delete(x.id); refreshPreview(); } }), x.title));
      exInfo.textContent = S.examples.length
        ? `${S.picked.size} of ${S.examples.length} example names will be shown to the AI. Untick any that don’t fit the style.`
        : S.culture || kind().types.length ? 'No existing names found for this choice, so the AI will go by the description only. Link characters to the culture (with [[links]] or relationships) to give it examples.' : 'Pick a culture, or describe the style in words.';
    }

    function spec() {
      const k = kind();
      return {
        worldId: app.world.id, action: 'names', context: { text: 'none' },
        names: { cultureId: S.culture?.id || undefined, style: style.value, kind: S.kindId === 'other' ? (otherIn.value.trim() || 'item') : k.label.split(' /')[0].split(' (')[0].toLowerCase(), count: Number(count.value) || 12, types: k.types, exampleIds: [...S.picked], instruction: extra.value },
      };
    }
    let pn = 0;
    async function refreshPreview() {
      const n = ++pn;
      try {
        const p = await api.post('/api/ai/preview', spec());
        if (n !== pn) return;
        tokenLine.textContent = `≈ ${p.approxTokens.toLocaleString()} tokens will be sent` + (p.truncated.length ? ` · ⚠ ${p.truncated.join(' ')}` : '');
        sysPre.textContent = p.system; userPre.textContent = p.user;
        S.configured = p.configured; setup.classList.toggle('hidden', p.configured);
      } catch (e) { tokenLine.textContent = e.message; }
    }
    const previewSoon = debounce(refreshPreview, 400);

    async function generate() {
      if (S.run) return;
      err.classList.add('hidden');
      const ctrl = new AbortController(); S.run = ctrl;
      goBtn.disabled = true; stopBtn.classList.remove('hidden');
      let text = '';
      const base = S.names.slice();
      const skip = existingTitles();
      try {
        await streamChat(spec(), { signal: ctrl.signal, onDelta: (d) => { text += d; const fresh = parseNames(text, new Set([...skip, ...base.map((b) => b.toLowerCase())])); S.names = [...base, ...fresh.slice(0, Number(count.value) || 12)]; drawNames(); } });
      } catch (e) {
        if (e.name !== 'AbortError') { err.textContent = e.message; err.classList.remove('hidden'); if (e.code === 'ai_not_configured') setup.classList.remove('hidden'); }
      } finally { S.run = null; goBtn.disabled = false; stopBtn.classList.add('hidden'); }
    }

    function drawNames() {
      clear(results);
      clearBtn.classList.toggle('hidden', !S.names.length);
      for (const n of S.names) {
        results.append(h('span', { class: 'ai-name' },
          h('span', { class: 'ai-name-text' }, n),
          h('button', { class: 'btn ghost icon', type: 'button', title: 'Copy', 'aria-label': `Copy ${n}`, onclick: async () => { try { await navigator.clipboard.writeText(n); toast(`Copied “${n}”`, 'ok'); } catch { toast('Could not copy. Select the name and press Ctrl+C.', 'error'); } } }, '📋'),
          h('button', { class: 'btn ghost', type: 'button', title: 'Create an entry with this name', onclick: () => app.newEntry({ title: n, type: kind().create || undefined }) }, 'Create entry…')));
      }
    }

    el.append(h('div', { class: 'stack ai-names-view', style: { maxWidth: '860px', margin: '0 auto' } },
      h('h2', {}, '🏷️ Name Generator'),
      h('p', { class: 'muted', style: { margin: 0 } }, 'Invents names that fit a culture by studying the names you have already written. The AI only suggests: nothing is created until you choose “Create entry…”.'),
      setup,
      h('section', { class: 'card stack' },
        h('label', { class: 'field' }, h('span', {}, 'Culture, faction or region (optional)'), picker),
        h('label', { class: 'field' }, h('span', {}, 'Style'), style),
        h('div', { class: 'row wrap' }, h('label', { class: 'field grow' }, h('span', {}, 'Kind of name'), kindSel, otherIn), h('label', { class: 'field', style: { width: '110px' } }, h('span', {}, 'How many'), count)),
        h('label', { class: 'field' }, h('span', {}, 'Extra direction'), extra),
        h('div', { class: 'stack', style: { gap: '4px' } }, h('strong', {}, 'Example names used'), exBox, exInfo),
        tokenLine, sent,
        h('div', { class: 'row' }, goBtn, stopBtn), err),
      h('section', { class: 'card stack' }, h('div', { class: 'row spread' }, h('h3', { style: { margin: 0 } }, 'Suggestions'), clearBtn), results,
        h('p', { class: 'muted', style: { margin: 0 } }, 'Names that already exist in your world are filtered out. Press Generate again for more; earlier suggestions stay until you clear them.'))));

    drawExamples(); drawNames();
    try { const c = await getAiConfig(); S.configured = c.configured; setup.classList.toggle('hidden', c.configured); } catch { /* shown on generate */ }
    loadExamples();
    const onCfg = async () => { try { const c = await getAiConfig(); setup.classList.toggle('hidden', c.configured); refreshPreview(); } catch { /* ignore */ } };
    app.bus.addEventListener('ai:config-changed', onCfg);
    return { unmount() { S.run?.abort(); app.bus.removeEventListener('ai:config-changed', onCfg); } };
  },
});
