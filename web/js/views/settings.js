import { THEMES, ACCENTS, FONTS, BODY_FONTS, HEADING_FONTS, UI_FONTS, SPACING } from '../lib/appearance.js';
import { h, clear } from '../lib/dom.js';
import { api } from '../lib/api.js';
import { modal, confirmDialog, toast } from '../lib/dialogs.js';
import { registerView, commands, keysFor, comboFromEvent } from '../registry.js';

registerView({
  kind: 'settings', title: 'Settings', icon: '⚙️', singleton: true,
  async mount(el, tab, app) {
    const S = () => app.settings;
    const save = async (patch) => { try { await app.saveSettings(patch); } catch (e) { toast(e.message, 'error'); } };

    const row = (label, control, hint) => h('div', { class: 'row spread wrap', style: { gap: '12px', padding: '4px 0' } },
      h('div', { class: 'grow', style: { minWidth: '200px' } }, h('div', {}, label), hint && h('div', { class: 'muted' }, hint)), h('div', { style: { minWidth: '210px' } }, control));
    const section = (title, ...kids) => h('section', { class: 'card stack', style: { gap: '6px' } }, h('h3', {}, title), ...kids);
    const select = (key, opts) => h('select', { 'aria-label': key, onchange: (e) => { const v = e.target.value; save({ [key]: typeof S()[key] === 'number' ? Number(v) : v }); } }, opts.map(([v, l]) => h('option', { value: v, selected: String(S()[key]) === String(v) }, l)));
    const themeStrip = () => {
      const btns = THEMES.map((t) => h('button', { type: 'button', class: 'theme-chip', 'aria-label': `${t.label} theme`, title: t.label, onclick: () => { save({ theme: t.key }); } },
        h('span', { class: 'theme-dots' }, ...t.swatch.map((c) => h('span', { style: { background: c } }))), h('span', {}, t.label.replace(' (high contrast)', ''))));
      const mark = () => btns.forEach((b, i) => b.setAttribute('aria-pressed', String(THEMES[i].key === S().theme)));
      mark(); app.bus.addEventListener?.('settings:changed', mark);
      return h('div', { class: 'theme-strip' }, ...btns);
    };
    const toggle = (key) => h('input', { type: 'checkbox', checked: !!S()[key], 'aria-label': key, style: { width: 'auto', minHeight: 0 }, onchange: (e) => save({ [key]: e.target.checked }) });
    const num = (key, min, max, step = 1) => h('input', { type: 'number', min, max, step, value: S()[key], 'aria-label': key, onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= min && v <= max) save({ [key]: v }); else { e.target.value = S()[key]; toast(`Enter a number from ${min} to ${max}`, 'error'); } } });

    let info = { version: '', dataRoot: '', logFile: '' };
    try { info = await api.get('/api/app'); } catch { /* shown blank */ }

    // ---- keyboard shortcuts ----
    const kbBody = h('div', { class: 'stack', style: { gap: '2px' } });
    const allCmds = () => [...commands.values()].sort((a, b) => a.title.localeCompare(b.title));
    const conflictFor = (id, combo) => allCmds().find((c) => c.id !== id && keysFor(c, S()).includes(combo));
    const setKeys = (id, keys) => { const map = { ...(S().shortcuts || {}) }; const cmd = commands.get(id); if (JSON.stringify(keys) === JSON.stringify(cmd.keys || [])) delete map[id]; else map[id] = keys; return save({ shortcuts: map }).then(drawKeys); };
    function capture(cmd) {
      const msg = h('p', { style: { fontSize: '18px', textAlign: 'center' } }, 'Press the new key combination…');
      const err = h('div', { class: 'banner error hidden', role: 'alert' });
      const m = modal({ title: `Add shortcut: ${cmd.title}`, persistent: true, content: h('div', { class: 'stack' }, msg, err, h('p', { class: 'muted' }, 'Use at least Ctrl or Alt (or a function key). Press Esc to cancel. Browsers reserve some combinations (for example Ctrl+N, Ctrl+W, Ctrl+T): if one does not work, pick another.')), footer: h('button', { class: 'btn', onclick: () => end() }, 'Cancel') });
      const onKey = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (e.key === 'Escape') return end();
        const combo = comboFromEvent(e);
        if (!combo) return;
        if (!/^(Ctrl|Alt)\+/.test(combo) && !/^F\d+$/.test(combo)) { err.textContent = 'Include Ctrl or Alt, or use a function key.'; err.classList.remove('hidden'); return; }
        msg.textContent = combo;
        const clash = conflictFor(cmd.id, combo);
        if (clash) { err.textContent = `${combo} is already used by “${clash.title}”. Remove it there first.`; err.classList.remove('hidden'); return; }
        end(); setKeys(cmd.id, [...new Set([...keysFor(cmd, S()), combo])]);
      };
      const end = () => { document.removeEventListener('keydown', onKey, true); m.close(); };
      document.addEventListener('keydown', onKey, true);
    }
    function drawKeys() {
      clear(kbBody);
      for (const c of allCmds()) {
        const keys = keysFor(c, S()), custom = !!S().shortcuts?.[c.id];
        kbBody.append(h('div', { class: 'row', style: { padding: '3px 0', borderBottom: '1px solid var(--border)' } },
          h('span', { class: 'grow' }, c.title, custom && h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'customized')),
          h('span', { class: 'row wrap', style: { gap: '4px' } }, keys.length ? keys.map((k) => h('span', { class: 'chip' }, h('kbd', { style: { font: 'inherit' } }, k), h('button', { type: 'button', 'aria-label': `Remove ${k}`, onclick: () => setKeys(c.id, keys.filter((x) => x !== k)) }, '✕'))) : h('span', { class: 'muted' }, 'none')),
          h('button', { class: 'btn', onclick: () => capture(c) }, '＋'), h('button', { class: 'btn ghost', disabled: !custom, onclick: () => { const map = { ...S().shortcuts }; delete map[c.id]; save({ shortcuts: map }).then(drawKeys); } }, 'Reset')));
      }
    }
    drawKeys();

    // ---- maintenance ----
    async function showLog() {
      const pre = h('pre', { style: { maxHeight: '55vh', overflow: 'auto', background: 'var(--paper2)', padding: '8px', fontSize: '12px', whiteSpace: 'pre-wrap' } }, 'Loading…');
      const refresh = async () => { try { const r = await api.get('/api/logs/tail?lines=200'); pre.textContent = r.lines.length ? r.lines.join('\n') : '(the log is empty)'; pre.scrollTop = pre.scrollHeight; } catch (e) { pre.textContent = e.message; } };
      const m = modal({ title: 'Application log', wide: true, content: h('div', { class: 'stack' }, h('div', { class: 'muted' }, info.logFile), pre), footer: [h('button', { class: 'btn', onclick: refresh }, 'Refresh'), h('button', { class: 'btn primary', onclick: () => m.close() }, 'Close')] });
      refresh();
    }
    async function integrity() {
      try {
        toast('Checking…', 'info', { ms: 1200 });
        const r = await app.api.post('/integrity/check');
        modal({ title: r.ok ? '✓ World is healthy' : 'Problems found', content: r.ok ? h('p', {}, 'The database passed its integrity and consistency checks, and every asset file is present.') : h('div', { class: 'stack' }, r.problems.length ? h('ul', {}, r.problems.slice(0, 20).map((p) => h('li', {}, p))) : null, r.missingAssets.length ? h('div', {}, h('strong', {}, 'Missing asset files:'), h('ul', {}, r.missingAssets.map((a) => h('li', {}, a.name)))) : null, h('p', { class: 'muted' }, 'Consider restoring a recent backup from Backup & Restore.')), footer: h('button', { class: 'btn primary', onclick: (e) => e.target.closest('.overlay').remove() }, 'Close') });
      } catch (e) { toast(e.message, 'error'); }
    }
    async function reindex() { try { const r = await app.api.post('/search/rebuild'); toast(`Search index rebuilt (${r.indexed} entries)`, 'ok'); } catch (e) { toast(e.message, 'error'); } }
    async function quit() {
      if (!(await confirmDialog({ title: 'Quit Mythos', message: 'Close all worlds and stop the Mythos server? Unsaved edits are saved first.', confirmLabel: 'Quit Mythos', danger: true }))) return;
      for (const t of [...app.tabs()]) { try { await t.instance?.flush?.(); } catch { /* the tab warns itself */ } }
      try { await api.post('/api/quit'); } catch { /* server already gone */ }
      document.body.innerHTML = '<div class="empty"><h2>Mythos has stopped</h2><p>You can close this window. Double-click the start file to open it again.</p></div>';
    }

    el.append(h('div', { class: 'stack', style: { maxWidth: '860px', margin: '0 auto' } }, h('h2', {}, 'Settings'),
      section('Appearance',
        row('Theme', select('theme', THEMES.map((t) => [t.key, `${t.label} (${t.mode})`])), 'Applies at once'),
        themeStrip(),
        row('Accent colour', select('accent', ACCENTS), 'Links, highlights and buttons'),
        row('Writing font', select('editorFont', BODY_FONTS.map((k) => [k, FONTS[k][0]])), 'Entries and stories'),
        row('Heading font', select('headingFont', [['body', 'Same as writing font'], ...HEADING_FONTS.map((k) => [k, FONTS[k][0]])])),
        row('Interface font', select('uiFont', UI_FONTS.map((k) => [k, FONTS[k][0]])), 'Menus, buttons, lists'),
        row('Line spacing', select('lineSpacing', SPACING.map(([k, l]) => [k, l])), 'In the writing area'),
        row('Text size', select('fontSize', [[13, 'Small (13)'], [15, 'Default (15)'], [17, 'Large (17)'], [19, 'Extra large (19)']])),
        row('Density', select('density', [['comfortable', 'Comfortable'], ['compact', 'Compact']])),
        row('Show sidebar', toggle('showSidebar')), row('Show inspector', toggle('showInspector'))),
      section('Editing',
        row('Default editor mode', select('editorDefaultMode', [['rich', 'Rich text'], ['markdown', 'Markdown source']]), 'Applies when an entry is opened'),
        row('Autosave', toggle('autosave'), 'Saves your writing while you type'),
        row('Autosave delay (ms)', num('autosaveDelayMs', 500, 10000, 100), 'Time after you stop typing'),
        row('Spell check', toggle('spellcheck'))),
      section('Workspace',
        row('Restore open tabs when a world opens', toggle('restoreTabs')),
        row('Start page', select('startupPage', [['dashboard', 'Home dashboard'], ['all-entries', 'All entries']])),
        row('Search-as-you-type delay (ms)', num('searchDebounceMs', 50, 1000, 10))),
      section('Backups',
        row('Automatic backups', toggle('autoBackup'), 'Made while Mythos is open'),
        row('Back up every (hours)', num('backupIntervalHours', 1, 168)),
        row('Keep newest automatic backups', num('backupRetention', 1, 100), 'Manual backups are never deleted automatically'),
        h('div', {}, h('button', { class: 'btn', onclick: () => app.openTab('backup', {}, { title: 'Backup & Restore' }) }, 'Open Backup & Restore'))),
      section('AI assistant', h('p', { class: 'muted', style: { margin: 0 } }, 'Connect an OpenAI-compatible service or a local model for writing help, and edit the system prompt.'), h('div', {}, h('button', { class: 'btn', onclick: () => app.openTab('aiSettings', {}, { title: 'AI settings' }) }, '✨ Open AI settings'))),
      section('Keyboard shortcuts', h('p', { class: 'muted', style: { margin: 0 } }, 'Add or remove shortcuts per command. Conflicts are blocked.'), kbBody,
        h('div', {}, h('button', { class: 'btn', onclick: async () => { if (await confirmDialog({ title: 'Reset shortcuts', message: 'Restore every shortcut to its default?', confirmLabel: 'Reset all' })) { await save({ shortcuts: {} }); drawKeys(); } } }, 'Reset all shortcuts'))),
      section('Maintenance',
        h('div', { class: 'row wrap' }, h('button', { class: 'btn', onclick: integrity }, '🩺 Check world integrity'), h('button', { class: 'btn', onclick: reindex }, '🔎 Rebuild search index'), h('button', { class: 'btn', onclick: showLog }, '📜 View log'))),
      section('About',
        row('Version', h('span', {}, `Mythos ${info.version}`)),
        row('Data folder', h('code', { style: { wordBreak: 'break-all' } }, info.dataRoot), 'All worlds live here. Back this folder up with your usual tools too.'),
        row('Current world folder', h('code', { style: { wordBreak: 'break-all' } }, app.world.path)),
        h('div', {}, h('button', { class: 'btn danger', onclick: quit }, 'Quit Mythos')))));
    return {};
  },
});
