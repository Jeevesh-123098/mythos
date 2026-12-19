import { h, clear, relTime } from '../lib/dom.js';
import { api, request } from '../lib/api.js';
import { toast, formDialog, confirmDialog, menu, modal } from '../lib/dialogs.js';

/** World selection / creation screen (UI-01). */
export async function renderWelcome(root, { enter, quit }) {
  const host = h('div', { class: 'welcome' });
  clear(root).append(host);

  async function load() {
    let worlds = [];
    try { worlds = (await api.get('/api/worlds')).items; } catch (e) { clear(host).append(h('div', { class: 'banner error' }, e.message)); return; }
    clear(host);
    const active = worlds.filter((w) => !w.archived), archived = worlds.filter((w) => w.archived);
    host.append(
      h('h1', { class: 'display' }, 'MYTHOS'), h('div', { class: 'tag' }, 'A private archive for the worlds you imagine'),
      h('div', { class: 'row wrap', style: { justifyContent: 'center' } },
        h('button', { class: 'btn primary', onclick: createWorld }, '✦ Create a new world'),
        h('button', { class: 'btn', onclick: importWorld }, '⇪ Import world (.zip)'),
        h('button', { class: 'btn', onclick: openFolder }, '📂 Open existing world folder'),
        h('button', { class: 'btn ghost', onclick: quit, title: 'Stop the Mythos server' }, '⏻ Quit')),
      h('hr', { class: 'ornament' }));
    if (!active.length) host.append(h('div', { class: 'empty' }, h('div', { class: 'big' }, '📜'), h('h3', {}, 'Your library is empty'), h('p', {}, 'Create your first world to begin. Everything is stored on this computer.')));
    else host.append(h('div', { class: 'world-grid' }, active.map(card)));
    if (archived.length) host.append(h('h3', { style: { marginTop: '28px' } }, 'Archived'), h('div', { class: 'world-grid' }, archived.map(card)));
  }

  const card = (w) => h('div', { class: 'card clickable world-card', tabIndex: 0, role: 'button', 'aria-label': `Open ${w.name}`,
    onclick: () => open(w), onkeydown: (e) => { if (e.key === 'Enter') open(w); }, oncontextmenu: (e) => { e.preventDefault(); actions(w, null, e); } },
    h('div', { class: 'row spread' }, h('h3', {}, w.name), h('button', { class: 'btn icon ghost', 'aria-label': `Actions for ${w.name}`, onclick: (e) => { e.stopPropagation(); actions(w, e.currentTarget); } }, '⋯')),
    h('div', { class: 'muted' }, w.lastOpenedAt ? `Opened ${relTime(w.lastOpenedAt)}` : `Created ${relTime(w.createdAt)}`),
    !w.available && h('div', { class: 'badge warn', style: { marginTop: '6px' } }, 'Folder not found'),
    h('div', { class: 'muted', style: { marginTop: '6px', wordBreak: 'break-all', fontSize: '11px' } }, w.path));

  async function open(w) {
    if (!w.available) return locate(w);
    try { await enter(w.id); } catch (e) {
      if (e.code === 'world_missing') return locate(w);
      toast(e.message, 'error', { ms: 0, action: 'Dismiss' });
    }
  }
  function actions(w, anchor, ev) {
    menu(anchor, [
      { label: 'Open', onClick: () => open(w) },
      { label: 'Rename…', onClick: () => rename(w) },
      { label: 'Duplicate', onClick: async () => { try { toast('Duplicating…'); await api.post(`/api/worlds/${w.id}/duplicate`, {}); toast('World duplicated', 'ok'); load(); } catch (e) { toast(e.message, 'error'); } } },
      { label: w.archived ? 'Unarchive' : 'Archive', onClick: async () => { await api.patch(`/api/worlds/${w.id}`, { archived: !w.archived }); load(); } },
      { label: 'Locate folder…', onClick: () => locate(w) },
      '-', { label: 'Delete…', danger: true, onClick: () => remove(w) },
    ], ev ? { x: ev.clientX, y: ev.clientY } : {});
  }
  async function createWorld() {
    const v = await formDialog({ title: 'Create a new world', submitLabel: 'Create world', fields: [
      { name: 'name', label: 'World name', required: true, placeholder: 'e.g. The Shattered Realms' },
      { name: 'description', label: 'Description (optional)', type: 'textarea', rows: 3 },
      { name: 'location', label: 'Storage folder (optional)', placeholder: 'Leave blank to use the default Mythos folder', hint: 'A new sub-folder for this world is created here.' }] });
    if (!v) return;
    try { const w = await api.post('/api/worlds', { name: v.name, description: v.description, location: v.location || undefined }); await enter(w.id); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function rename(w) {
    const v = await formDialog({ title: 'Rename world', fields: [{ name: 'name', label: 'Name', value: w.name, required: true }] });
    if (v) { try { await api.patch(`/api/worlds/${w.id}`, { name: v.name }); load(); } catch (e) { toast(e.message, 'error'); } }
  }
  async function remove(w) {
    const v = await formDialog({ title: `Delete “${w.name}”?`, submitLabel: 'Delete permanently', description: 'This deletes the world folder, its database and its assets from this computer. Make a backup or export first if you may want it back. Type the world name to confirm.',
      fields: [{ name: 'confirmName', label: 'World name', required: true }, { name: 'deleteFiles', label: 'Also delete files from disk (uncheck to only remove it from this list)', type: 'checkbox', value: true }] });
    if (!v) return;
    try { await api.del(`/api/worlds/${w.id}`, { confirmName: v.confirmName, deleteFiles: v.deleteFiles }); toast('World deleted', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
  }
  async function locate(w) {
    const v = await formDialog({ title: 'Locate world folder', description: `Mythos could not find “${w.name}”. Enter the full path of the folder that contains world.db.`, fields: [{ name: 'folder', label: 'Folder path', required: true, placeholder: 'C:\\Users\\you\\Documents\\Mythos\\Worlds\\My World' }] });
    if (!v) return;
    try { await api.post(`/api/worlds/${w.id}/relocate`, { folder: v.folder }); await enter(w.id); } catch (e) { toast(e.message, 'error'); }
  }
  async function openFolder() {
    const v = await formDialog({ title: 'Open existing world folder', fields: [{ name: 'path', label: 'Folder path (contains world.db)', required: true }] });
    if (!v) return;
    try { const r = await api.post('/api/worlds/open-folder', { path: v.path }); await enter(r.id); } catch (e) { toast(e.message, 'error'); }
  }
  function importWorld() {
    const input = h('input', { type: 'file', accept: '.zip,application/zip', onchange: async () => {
      const f = input.files[0]; if (!f) return;
      const t = toast(`Importing ${f.name}…`, 'info', { ms: 0 });
      try { const r = await request('POST', '/api/worlds/import', f, { raw: true, headers: { 'Content-Type': 'application/zip', 'X-Filename': encodeURIComponent(f.name) } }); t.remove(); toast('World imported', 'ok'); await enter(r.id); }
      catch (e) { t.remove(); toast(e.message, 'error', { ms: 0, action: 'Dismiss' }); }
    } });
    input.click();
  }
  load();
}
