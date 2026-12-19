import { h, clear, fmtDateTime, formatBytes } from '../lib/dom.js';
import { request } from '../lib/api.js';
import { modal, confirmDialog, toast, emptyState } from '../lib/dialogs.js';
import { registerView } from '../registry.js';

const KIND = { auto: 'Automatic', manual: 'Manual', safety: 'Safety (before restore)', export: 'Export' };

registerView({
  kind: 'backup', title: 'Backup & Restore', icon: '💾', singleton: true,
  async mount(el, tab, app) {
    const body = h('div', { class: 'stack' });
    const importInput = h('input', { type: 'file', accept: '.zip,application/zip', style: { display: 'none' }, onchange: doImport });
    el.append(h('div', { class: 'row spread wrap' }, h('h2', {}, 'Backup & Restore'),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', onclick: createNow }, '💾 Back up now'),
        h('a', { class: 'btn', href: `${app.api.base}/export`, title: 'Download this whole world as a single .zip file', onclick: () => toast('Preparing export… your download will start shortly') }, '⬇ Export world'),
        h('button', { class: 'btn', onclick: async () => { const m = await import('./exportUi.js'); m.openSiteExportDialog({ app }); }, title: 'Make a static website from your world' }, '🌐 Export as website…'),
        h('button', { class: 'btn', onclick: () => importInput.click() }, '⬆ Import world…'), importInput)),
      body);

    async function load() {
      let data;
      try { data = await app.api.get('/backups'); } catch (e) { clear(body).append(h('div', { class: 'banner error' }, e.message)); return; }
      const s = data.settings;
      clear(body).append(
        h('div', { class: 'banner' }, h('span', { class: 'grow' }, s.autoBackup ? `Automatic backups are on: every ${s.intervalHours} h while Mythos is open, keeping the newest ${s.retention}. Manual, safety and export files are never deleted automatically.` : 'Automatic backups are off.'), h('button', { class: 'btn', onclick: () => app.openTab('settings', {}, { title: 'Settings' }) }, 'Change in Settings')),
        data.items.length ? h('table', { class: 'data' }, h('thead', {}, h('tr', {}, ['Created', 'Type', 'Size', 'Contents', 'Status', ''].map((c) => h('th', {}, c)))),
          h('tbody', {}, data.items.map((b) => h('tr', {},
            h('td', {}, fmtDateTime(b.createdAt)), h('td', {}, KIND[b.reason] || b.reason), h('td', {}, formatBytes(b.size)),
            h('td', {}, b.counts ? `${b.counts.entries} entries · ${b.counts.assets} files` : '—'),
            h('td', {}, !b.readable ? h('span', { class: 'badge warn' }, 'Unreadable') : b.verified === true ? h('span', { class: 'badge' }, '✓ Verified') : h('span', { class: 'badge' }, 'Not checked')),
            h('td', {}, h('div', { class: 'row wrap', style: { gap: '4px' } },
              h('button', { class: 'btn', onclick: () => verify(b) }, 'Verify'),
              h('button', { class: 'btn', onclick: () => restore(b) }, 'Restore…'),
              h('a', { class: 'btn', href: `${app.api.base}/backups/${encodeURIComponent(b.name)}/download` }, 'Download'),
              h('button', { class: 'btn danger', onclick: () => del(b) }, 'Delete')))))))
          : emptyState('💾', 'No backups yet', 'A backup is a single .zip with your whole world: entries, relationships, maps and files. Make one before big changes.', h('button', { class: 'btn primary', onclick: createNow }, 'Back up now')));
    }

    async function createNow() {
      try { toast('Creating backup…', 'info', { ms: 1500 }); const b = await app.api.post('/backups'); toast(`Backup created and verified (${formatBytes(b.size)})`, 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
    }
    async function verify(b) {
      try {
        const r = await app.api.post(`/backups/${encodeURIComponent(b.name)}/verify`);
        if (r.ok) toast('✓ This backup is intact and can be restored', 'ok');
        else modal({ title: 'This backup has problems', content: h('div', { class: 'stack' }, h('p', {}, 'It should not be used for a restore:'), h('ul', {}, r.problems.slice(0, 20).map((p) => h('li', {}, p)))), footer: h('button', { class: 'btn primary', onclick: (e) => e.target.closest('.overlay').remove() }, 'Close') });
        load();
      } catch (e) { toast(e.message, 'error'); }
    }
    async function del(b) {
      if (!(await confirmDialog({ title: 'Delete backup', message: `Delete the backup from ${fmtDateTime(b.createdAt)}? This cannot be undone.`, confirmLabel: 'Delete backup', danger: true }))) return;
      try { await app.api.del(`/backups/${encodeURIComponent(b.name)}`); load(); } catch (e) { toast(e.message, 'error'); }
    }

    function restore(b) {
      let mode = 'new';
      const confirmInput = h('input', { type: 'text', placeholder: 'Type RESTORE', 'aria-label': 'Type RESTORE to confirm', autocomplete: 'off' });
      const confirmBox = h('label', { class: 'field hidden' }, h('span', {}, 'This replaces everything in the current world with the backup. A safety backup of the current state is taken first. Type RESTORE to confirm.'), confirmInput);
      const err = h('div', { class: 'banner error hidden', role: 'alert' });
      const radio = (v, title, sub) => h('label', { class: 'card row', style: { alignItems: 'flex-start', cursor: 'pointer' } }, h('input', { type: 'radio', name: 'mode', checked: v === 'new', onchange: () => { mode = v; confirmBox.classList.toggle('hidden', v !== 'replace'); go.className = v === 'replace' ? 'btn danger solid' : 'btn primary'; } }), h('div', {}, h('strong', {}, title), h('div', { class: 'muted' }, sub)));
      const go = h('button', { class: 'btn primary', onclick: async () => {
        if (mode === 'replace' && confirmInput.value.trim() !== 'RESTORE') { err.textContent = 'Type RESTORE exactly to continue'; err.classList.remove('hidden'); confirmInput.focus(); return; }
        go.disabled = true; go.textContent = 'Restoring…';
        try {
          const r = await app.api.post(`/backups/${encodeURIComponent(b.name)}/restore`, { mode, confirm: mode === 'replace' ? 'RESTORE' : undefined });
          m.close();
          if (mode === 'new') toast('Restored as a new world. Your current world was not changed.', 'ok', { action: 'Switch worlds', onAction: () => app.switchWorld(), ms: 12000 });
          else { toast('World restored. Reloading…', 'ok'); setTimeout(() => location.reload(), 900); }
        } catch (e) { go.disabled = false; go.textContent = 'Restore'; err.textContent = e.message + (e.details?.length ? ` (${e.details[0]})` : ''); err.classList.remove('hidden'); }
      } }, 'Restore');
      const m = modal({ title: 'Restore backup', content: h('div', { class: 'stack' }, h('p', { style: { margin: 0 } }, `Backup from ${fmtDateTime(b.createdAt)}${b.counts ? ` · ${b.counts.entries} entries` : ''}`),
        radio('new', 'Restore as a new world (recommended)', 'Your current world stays exactly as it is. The backup opens as a separate world.'),
        radio('replace', 'Replace the current world', 'Go back in time. Anything added since this backup is lost (a safety backup is made first).'), confirmBox, err),
        footer: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), go] });
    }

    async function doImport() {
      const file = importInput.files[0]; importInput.value = '';
      if (!file) return;
      if (!(await confirmDialog({ title: 'Import world', message: `Import “${file.name}” as a new world? Your existing worlds are not touched. The file is fully verified first.`, confirmLabel: 'Import' }))) return;
      try {
        toast('Importing… large worlds can take a moment', 'info', { ms: 2500 });
        await request('POST', '/api/worlds/import', file, { raw: true, headers: { 'Content-Type': 'application/zip' } });
        toast('World imported', 'ok', { action: 'Switch worlds', onAction: () => app.switchWorld(), ms: 12000 });
      } catch (e) { toast(`Import failed: ${e.message}`, 'error'); }
    }

    await load();
    return { onShow: load };
  },
});
