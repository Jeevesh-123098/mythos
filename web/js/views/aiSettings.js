import { h, clear } from '../lib/dom.js';
import { api } from '../lib/api.js';
import { toast, confirmDialog } from '../lib/dialogs.js';
import { registerView, registerCommand } from '../registry.js';

const PRESETS = [
  ['OpenAI', 'https://api.openai.com/v1', 'gpt-4o-mini'],
  ['OpenRouter', 'https://openrouter.ai/api/v1', ''],
  ['Ollama (local)', 'http://localhost:11434/v1', 'llama3.1'],
  ['LM Studio (local)', 'http://localhost:1234/v1', ''],
];

registerCommand({ id: 'ai.settings', title: 'AI settings', keywords: ['ai', 'assistant', 'api key', 'model', 'openai', 'ollama'], keys: [], run: (app) => app.openTab('aiSettings', {}, { title: 'AI settings' }) });

export default registerView({
  kind: 'aiSettings', title: 'AI settings', icon: '✨', singleton: true,
  async mount(el, tab, app) {
    let cfg;
    try { cfg = await api.get('/api/ai/config'); } catch (e) { el.append(h('div', { class: 'banner error' }, e.message)); return {}; }

    const F = { clearKey: false };
    const baseUrl = h('input', { type: 'url', value: cfg.baseUrl, placeholder: 'https://api.openai.com/v1', 'aria-label': 'Base URL', autocomplete: 'off', spellcheck: false });
    const apiKey = h('input', { type: 'password', value: '', placeholder: cfg.hasKey ? `Saved (${cfg.keyHint}). Type to replace.` : 'Optional for local models', 'aria-label': 'API key', autocomplete: 'off', spellcheck: false });
    const model = h('input', { type: 'text', value: cfg.model, list: 'ai-models', placeholder: 'e.g. gpt-4o-mini or llama3.1', 'aria-label': 'Model', autocomplete: 'off', spellcheck: false });
    const models = h('datalist', { id: 'ai-models' });
    const temp = h('input', { type: 'number', min: 0, max: 2, step: 0.1, value: cfg.temperature, 'aria-label': 'Temperature' });
    const maxTok = h('input', { type: 'number', min: 16, max: 128000, step: 16, value: cfg.maxTokens, 'aria-label': 'Max tokens' });
    const keyState = h('span', { class: 'muted' });
    const removeKey = h('button', { class: 'btn ghost', type: 'button', onclick: () => { F.clearKey = true; apiKey.value = ''; apiKey.placeholder = 'The key will be removed when you save'; drawKey(); } }, 'Remove saved key');
    const drawKey = () => { removeKey.classList.toggle('hidden', !cfg.hasKey || F.clearKey); keyState.textContent = F.clearKey ? 'Will be removed on save.' : cfg.hasKey ? `A key ending in ${cfg.keyHint.replace('…', '')} is saved.` : 'No key saved.'; };
    apiKey.addEventListener('input', () => { if (apiKey.value) F.clearKey = false; drawKey(); });
    drawKey();

    const testOut = h('div', { class: 'ai-test-out', role: 'status', 'aria-live': 'polite' });
    const testBtn = h('button', { class: 'btn', type: 'button', onclick: runTest }, '🔌 Test connection');
    const modelsBtn = h('button', { class: 'btn', type: 'button', onclick: loadModels }, 'Load model list');
    const formBody = () => ({ baseUrl: baseUrl.value, model: model.value, ...(apiKey.value ? { apiKey: apiKey.value } : {}) });

    async function runTest() {
      testBtn.disabled = true; clear(testOut).append(h('span', { class: 'muted' }, 'Contacting the provider…'));
      try {
        const body = formBody();
        if (F.clearKey && !apiKey.value) body.apiKey = '';
        const r = await api.post('/api/ai/test', body);
        clear(testOut).append(r.ok ? h('div', { class: 'banner ai-ok' }, `✓ Connected to ${r.model} in ${(r.ms / 1000).toFixed(1)} s. The model replied: “${r.reply}”`) : h('div', { class: 'banner error' }, `✕ ${r.error}`));
      } catch (e) { clear(testOut).append(h('div', { class: 'banner error' }, `✕ ${e.message}`)); }
      testBtn.disabled = false;
    }
    async function loadModels() {
      modelsBtn.disabled = true;
      try {
        const body = { baseUrl: baseUrl.value, ...(apiKey.value ? { apiKey: apiKey.value } : {}) };
        const r = await api.post('/api/ai/models', body);
        if (!r.ok) { toast(r.error, 'error'); return; }
        clear(models).append(...r.models.map((m) => h('option', { value: m })));
        toast(r.models.length ? `${r.models.length} models found. Click the Model box to pick one.` : 'The provider returned no models. Type the model name instead.', r.models.length ? 'ok' : 'info');
      } catch (e) { toast(e.message, 'error'); } finally { modelsBtn.disabled = false; }
    }

    // ---- system prompt ----
    const prompt = h('textarea', { rows: 14, class: 'ai-prompt', 'aria-label': 'System prompt', spellcheck: true }, cfg.systemPrompt);
    const edited = h('span', { class: 'badge warn' }, 'Edited');
    const resetBtn = h('button', { class: 'btn', type: 'button', onclick: resetPrompt }, 'Reset to default');
    const drawEdited = () => { const isEdited = prompt.value.trim() !== cfg.defaultSystemPrompt.trim(); edited.classList.toggle('hidden', !isEdited); resetBtn.disabled = !isEdited; };
    prompt.addEventListener('input', drawEdited); drawEdited();
    async function resetPrompt() {
      if (!(await confirmDialog({ title: 'Reset the system prompt?', message: 'Your edited prompt will be replaced by the one that ships with Mythos.', confirmLabel: 'Reset to default' }))) return;
      try { cfg = await api.post('/api/ai/config/reset-prompt', {}); prompt.value = cfg.systemPrompt; drawEdited(); app.emit('ai:config-changed', {}); toast('System prompt reset', 'ok'); } catch (e) { toast(e.message, 'error'); }
    }

    const status = h('span', { class: 'muted', role: 'status' });
    async function save() {
      const body = { baseUrl: baseUrl.value, model: model.value, temperature: temp.value, maxTokens: maxTok.value, systemPrompt: prompt.value };
      if (apiKey.value) body.apiKey = apiKey.value; else if (F.clearKey) body.apiKey = '';
      try {
        cfg = await api.put('/api/ai/config', body);
        apiKey.value = ''; F.clearKey = false; apiKey.placeholder = cfg.hasKey ? `Saved (${cfg.keyHint}). Type to replace.` : 'Optional for local models';
        baseUrl.value = cfg.baseUrl; drawKey(); drawEdited();
        status.textContent = 'Saved.'; setTimeout(() => { status.textContent = ''; }, 2500);
        app.emit('ai:config-changed', {});
        toast('AI settings saved', 'ok');
      } catch (e) { toast(e.message, 'error'); }
    }

    const lbl = (text, input, hint) => h('label', { class: 'field' }, h('span', {}, text), input, hint && h('span', { class: 'muted' }, hint));
    el.append(h('div', { class: 'stack ai-settings', style: { maxWidth: '760px', margin: '0 auto' } },
      h('h2', {}, '✨ AI settings'),
      h('div', { class: 'banner' }, 'Text you send goes to the provider you configure. Your API key is stored unencrypted on this computer.'),
      h('section', { class: 'card stack' }, h('h3', {}, 'Provider'),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Any service with an OpenAI-compatible chat API works. You can change this at any time.'),
        h('div', { class: 'row wrap' }, h('span', { class: 'muted' }, 'Quick fill:'), PRESETS.map(([n, u, m]) => h('button', { class: 'chip', type: 'button', onclick: () => { baseUrl.value = u; if (m && !model.value) model.value = m; } }, n))),
        lbl('Base URL', baseUrl, 'Usually ends in /v1. Requests go to <base URL>/chat/completions.'),
        lbl('API key', apiKey, 'Leave empty to keep the saved key. Local models usually need none.'), h('div', { class: 'row' }, keyState, removeKey),
        lbl('Model', model), models, h('div', {}, modelsBtn),
        h('div', { class: 'row wrap' }, lbl('Temperature (0–2)', temp, 'Higher is more inventive'), lbl('Max tokens per reply', maxTok, 'Upper limit on reply length')),
        h('div', { class: 'row' }, testBtn, h('span', { class: 'muted' }, 'Uses the values above, even if unsaved.')), testOut),
      h('section', { class: 'card stack' }, h('h3', {}, 'System prompt ', edited),
        h('p', { class: 'muted', style: { margin: 0 } }, 'These standing instructions go with every request. Edit them to change how the assistant behaves; reset any time.'),
        prompt, h('div', { class: 'row' }, resetBtn)),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save settings'), status)));
    return {};
  },
});
