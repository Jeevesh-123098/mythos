import { h, clear, debounce } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { mdToHtml } from '../lib/md.js';
import { api } from '../lib/api.js';
import { confirmDialog, toast } from '../lib/dialogs.js';
import { streamChat } from '../lib/aiPanel.js';

const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); localStorage.setItem(k, JSON.stringify(v)); } catch { return null; } return null; };
const fmt = (n) => Number(n || 0).toLocaleString();

registerView({
  kind: 'aichat', title: 'AI Chat', icon: '💬', singleton: true, fill: true,
  async mount(el, tab, app) {
    const histKey = `mythos:aichat:${app.world.id}`, scopeKey = `mythos:aichat-scope:${app.world.id}`;
    let history = (store(histKey) || []).filter((m) => m && typeof m.content === 'string');
    const scope = { story: 'none', entries: true, ...(store(scopeKey) || {}) };
    let cfg = await api.get('/api/ai/chat-config'), ai = await api.get('/api/ai/config');
    const stories = (await app.api.get('/stories')).items;
    if (scope.story !== 'none' && scope.story !== 'all' && !stories.some((s) => s.id === scope.story)) scope.story = 'none';
    let abort = null, busy = false;

    const log = h('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite' });
    const input = h('textarea', { class: 'chat-input', rows: 3, placeholder: 'Ask about your world or your story… (Enter to send, Shift+Enter for a new line)', 'aria-label': 'Message' });
    const sendBtn = h('button', { class: 'btn primary', onclick: send }, 'Send');
    const stopBtn = h('button', { class: 'btn hidden', onclick: () => abort?.abort() }, '■ Stop');
    const status = h('div', { class: 'muted', style: { padding: '0 14px 6px', minHeight: '1.4em' } });
    const side = h('aside', { class: 'chat-side' });

    const bubble = (m) => h('div', { class: `chat-msg ${m.role}` }, h('div', { class: 'chat-who' }, m.role === 'user' ? 'You' : 'Lorekeeper'),
      h('div', { class: 'preview', innerHTML: mdToHtml(m.content, { worldId: app.world.id, links: new Map(), editable: false }) || '<p></p>' }),
      m.role === 'assistant' && m.content && h('div', { class: 'row' }, h('button', { class: 'btn ghost', onclick: async () => { try { await navigator.clipboard.writeText(m.content); toast('Copied', 'ok'); } catch { toast('Copy failed', 'error'); } } }, 'Copy')));
    function drawLog() {
      clear(log);
      if (!history.length) log.append(h('div', { class: 'muted', style: { padding: '24px' } },
        h('h3', { style: { marginTop: 0 } }, '💬 Talk about your story and world'),
        h('p', {}, 'The assistant is given the memory you choose on the right: every entry in your world and the text of a story. Try:'),
        h('ul', {}, ['What are the biggest plot holes in my story so far?', 'Which of my characters has the weakest motivation?', 'Does the magic system in my entries contradict chapter 3?', 'Give me three ways the Winter Court could betray the queen.'].map((q) => h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); input.value = q; input.focus(); } }, q))))));
      for (const m of history) log.append(bubble(m));
      log.scrollTop = log.scrollHeight;
    }

    async function send() {
      const text = input.value.trim();
      if (!text || busy) return;
      if (!ai.configured) { toast('Set up the AI provider first (Settings → AI settings).', 'error'); return; }
      history.push({ role: 'user', content: text }); input.value = '';
      const reply = { role: 'assistant', content: '' }; history.push(reply);
      busy = true; abort = new AbortController(); sendBtn.disabled = true; stopBtn.classList.remove('hidden'); status.textContent = 'Thinking…';
      drawLog();
      const live = log.lastElementChild.querySelector('.preview');
      const scheduleDraw = debounce(() => { live.innerHTML = mdToHtml(reply.content, { worldId: app.world.id, links: new Map(), editable: false }); log.scrollTop = log.scrollHeight; }, 60);
      try {
        await streamChat({ scope: scopeBody(), messages: history.slice(0, -1).map(({ role, content }) => ({ role, content })) }, { signal: abort.signal, url: `${app.api.base}/ai/converse`, onDelta: (d) => { reply.content += d; status.textContent = 'Writing…'; scheduleDraw(); } });
      } catch (e) {
        if (e.name !== 'AbortError') { toast(e.message, 'error'); if (!reply.content) history.pop(); if (!reply.content) { input.value = text; history.pop(); } }
      } finally {
        busy = false; abort = null; sendBtn.disabled = false; stopBtn.classList.add('hidden'); status.textContent = '';
        store(histKey, history.slice(-200)); drawLog();
      }
    }
    const scopeBody = () => ({ storyId: scope.story === 'none' ? null : scope.story, includeEntries: scope.entries, includeStories: scope.story !== 'none' });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });

    const memStats = h('div', { class: 'muted' });
    const refreshStats = debounce(async () => {
      try { const r = await app.api.post('/ai/converse-preview', { scope: scopeBody() }); const s = r.stats;
        memStats.textContent = `The assistant can see ${s.entries ? `${fmt(s.entriesWithText)} entry text${s.entriesWithText === 1 ? '' : 's'} (of ${fmt(s.entries)} entries)` : 'no entries'}${s.stories ? `, ${fmt(s.chapters)} chapter${s.chapters === 1 ? '' : 's'}` : ''} · about ${fmt(s.approxTokens)} tokens${s.truncated ? ' · some text did not fit; raise the memory size' : ''}.`;
      } catch { memStats.textContent = ''; }
    }, 200);

    function drawSide() {
      const persona = h('textarea', { rows: 9, 'aria-label': 'Personality', value: cfg.persona }); persona.value = cfg.persona;
      const badge = h('span', { class: 'badge' }, 'Edited'); badge.classList.toggle('hidden', cfg.isDefault);
      persona.addEventListener('input', () => { badge.classList.toggle('hidden', persona.value === cfg.defaultPersona); });
      const budget = h('input', { type: 'range', min: cfg.minBudget, max: Math.min(cfg.maxBudget, 300000), step: 2000, value: cfg.budgetChars, 'aria-label': 'Memory size' });
      const budgetLbl = h('span', { class: 'muted' }, `${fmt(Math.round(cfg.budgetChars / 4))} tokens`);
      budget.addEventListener('input', () => { budgetLbl.textContent = `${fmt(Math.round(budget.value / 4))} tokens`; });
      budget.addEventListener('change', async () => { try { cfg = await api.put('/api/ai/chat-config', { budgetChars: Number(budget.value) }); refreshStats(); } catch (e) { toast(e.message, 'error'); } });
      const storySel = h('select', { 'aria-label': 'Story in memory', onchange: (e) => { scope.story = e.target.value; store(scopeKey, scope); refreshStats(); } },
        h('option', { value: 'none', selected: scope.story === 'none' }, 'No story'), h('option', { value: 'all', selected: scope.story === 'all' }, 'All my stories'),
        ...stories.map((s) => h('option', { value: s.id, selected: scope.story === s.id }, `📖 ${s.title}`)));
      clear(side).append(
        h('div', { class: 'row spread' }, h('strong', {}, 'Memory'), h('button', { class: 'btn icon ghost panel-toggle', title: 'Hide this panel for more room', 'aria-label': 'Hide panel', onclick: () => { side.classList.add('collapsed'); reopen.classList.remove('hidden'); } }, '»')),
        h('label', { class: 'field' }, h('span', {}, 'Story the assistant can read'), storySel),
        h('label', { class: 'row', style: { gap: '8px' } }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: scope.entries, onchange: (e) => { scope.entries = e.target.checked; store(scopeKey, scope); refreshStats(); } }), 'All my world entries'),
        h('label', { class: 'field' }, h('span', {}, 'Memory size'), budget, budgetLbl), memStats,
        h('hr'),
        h('div', { class: 'row spread' }, h('strong', {}, 'Personality'), badge),
        h('p', { class: 'muted', style: { margin: '2px 0' } }, 'How the assistant behaves and speaks. Edit it freely.'), persona,
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', onclick: async () => { try { cfg = await api.put('/api/ai/chat-config', { persona: persona.value }); persona.value = cfg.persona; badge.classList.toggle('hidden', cfg.isDefault); toast('Personality saved', 'ok'); } catch (e) { toast(e.message, 'error'); } } }, 'Save'),
          h('button', { class: 'btn', onclick: async () => { cfg = await api.post('/api/ai/chat-config/reset-persona'); persona.value = cfg.persona; badge.classList.add('hidden'); toast('Reset to the default personality', 'ok'); } }, 'Reset to default')),
        h('hr'),
        h('p', { class: 'muted' }, ai.configured ? `Using ${ai.model}.` : 'AI is not set up yet.', ' ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openTab('aiSettings', {}, { title: 'AI settings' }); } }, 'AI settings'), '. Everything in memory is sent to your provider with each message.'));
      refreshStats();
    }
    const reopen = h('button', { class: 'btn icon hidden', title: 'Show memory and personality', 'aria-label': 'Show panel', style: { position: 'absolute', right: '8px', top: '8px', zIndex: 2 }, onclick: () => { side.classList.remove('collapsed'); reopen.classList.add('hidden'); } }, '«');

    el.classList.add('chat-layout');
    el.append(h('div', { class: 'chat-main' },
      h('div', { class: 'row spread', style: { padding: '8px 14px', borderBottom: '1px solid var(--border)' } }, h('strong', {}, '💬 AI Chat'),
        h('button', { class: 'btn', onclick: async () => { if (!history.length || await confirmDialog({ title: 'Start a new chat?', message: 'The current conversation will be cleared from this screen.', confirmLabel: 'New chat' })) { history = []; store(histKey, []); drawLog(); } } }, '＋ New chat')),
      log, status, h('div', { class: 'chat-compose' }, input, h('div', { class: 'stack', style: { gap: '6px' } }, sendBtn, stopBtn))), side, reopen);
    drawSide(); drawLog();
    return { unmount() { abort?.abort(); }, onShow: async () => { ai = await api.get('/api/ai/config'); } };
  },
});
