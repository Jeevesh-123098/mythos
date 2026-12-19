import { h, clear, formatBytes, debounce } from '../lib/dom.js';
import { modal, confirmDialog, promptDialog, toast, emptyState } from '../lib/dialogs.js';
import { registerView } from '../registry.js';

const kindOf = (mime) => (mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') || mime.startsWith('video/') ? 'audio' : mime === 'application/pdf' || mime.startsWith('text/') ? 'document' : 'other');
const ICON = { audio: '🎵', document: '📄', other: '📎', image: '🖼️' };

/** Upload with progress (fetch cannot report upload progress, XHR can). */
function uploadWithProgress(app, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `${app.api.base}/assets`);
    x.setRequestHeader('X-Mythos', '1');
    x.setRequestHeader('X-Filename', encodeURIComponent(file.name || 'pasted-image.png'));
    x.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      let data = null; try { data = JSON.parse(x.responseText); } catch { /* ignore */ }
      if (x.status >= 200 && x.status < 300) resolve(data); else reject(new Error(data?.error?.message || `Upload failed (${x.status})`));
    };
    x.onerror = () => reject(new Error('Cannot reach the Mythos server'));
    x.send(file);
  });
}

registerView({
  kind: 'assets', title: 'Assets', icon: '🖼️', singleton: true,
  async mount(el, tab, app) {
    const f = { q: '', type: '', sort: 'date', unused: false };
    let items = [], total = 0, loading = false;
    const grid = h('div', { class: 'entry-grid', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' } });
    const more = h('button', { class: 'btn', onclick: () => load(true) }, 'Load more');
    const uploads = h('div', { class: 'stack', style: { gap: '4px', margin: '0 0 10px' }, 'aria-live': 'polite' });
    const count = h('span', { class: 'muted' });
    const drop = h('div', { class: 'banner hidden', style: { position: 'sticky', top: 0, zIndex: 5, justifyContent: 'center', borderStyle: 'dashed' } }, '⬇ Drop files to add them to the library');
    const fileInput = h('input', { type: 'file', multiple: true, style: { display: 'none' }, onchange: () => { uploadFiles([...fileInput.files]); fileInput.value = ''; } });

    const search = h('input', { type: 'search', placeholder: 'Search by file name…', 'aria-label': 'Search assets', style: { maxWidth: '260px' }, oninput: debounce(() => { f.q = search.value; load(); }, 200) });
    const typeSel = h('select', { 'aria-label': 'Type', style: { width: 'auto' }, onchange: () => { f.type = typeSel.value; load(); } }, [['', 'All types'], ['image', 'Images'], ['audio', 'Audio & video'], ['document', 'Documents'], ['other', 'Other']].map(([v, l]) => h('option', { value: v }, l)));
    const sortSel = h('select', { 'aria-label': 'Sort', style: { width: 'auto' }, onchange: () => { f.sort = sortSel.value; load(); } }, [['date', 'Newest first'], ['name', 'Name'], ['size', 'Largest first']].map(([v, l]) => h('option', { value: v }, l)));
    const unused = h('input', { type: 'checkbox', onchange: () => { f.unused = unused.checked; load(); } });

    el.append(h('div', { class: 'row spread', style: { marginBottom: '10px' } }, h('h2', {}, 'Asset Library'), count),
      h('div', { class: 'toolbar' }, search, typeSel, sortSel, h('label', { class: 'row' }, unused, h('span', {}, 'Unused only')), h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: scan }, '🔍 Check library'), h('button', { class: 'btn primary', onclick: () => fileInput.click() }, '＋ Upload files…'), fileInput),
      drop, uploads, grid, h('div', { style: { textAlign: 'center', margin: '14px' } }, more));

    async function load(append = false) {
      if (loading) return; loading = true;
      try {
        const r = await app.api.get(`/assets${app.api.qs({ q: f.q, type: f.type, sort: f.sort, unused: f.unused ? '1' : '', limit: 60, offset: append ? items.length : 0 })}`);
        items = append ? [...items, ...r.items] : r.items; total = r.total; draw();
      } catch (e) { toast(e.message, 'error'); } finally { loading = false; }
    }
    function draw() {
      count.textContent = `${total} file${total === 1 ? '' : 's'}`;
      more.classList.toggle('hidden', items.length >= total);
      clear(grid);
      if (!items.length) { grid.style.display = 'block'; grid.append(emptyState('🖼️', f.q || f.type || f.unused ? 'No matching files' : 'Your library is empty', 'Drag files here, paste an image (Ctrl+V), or use Upload. Images can become covers, map images and body illustrations.', h('button', { class: 'btn primary', onclick: () => fileInput.click() }, 'Upload files'))); return; }
      grid.style.display = '';
      for (const a of items) {
        const k = kindOf(a.mime);
        grid.append(h('button', { class: 'card clickable entry-card', type: 'button', style: { textAlign: 'left', font: 'inherit', color: 'inherit' }, onclick: () => preview(a), 'aria-label': `${a.name}, ${formatBytes(a.size)}${a.usageCount ? '' : ', unused'}` },
          k === 'image' ? h('img', { src: app.api.assetUrl(a.id), loading: 'lazy', alt: '', style: { width: '100%', height: '110px', objectFit: 'cover', background: 'var(--paper2)', display: 'block' } }) : h('div', { class: 'cover', style: { height: '110px' } }, ICON[k]),
          h('div', { class: 'meta' }, h('div', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 } }, a.name),
            h('div', { class: 'row', style: { gap: '6px' } }, h('span', { class: 'muted' }, formatBytes(a.size)), a.usageCount ? h('span', { class: 'badge' }, `used ×${a.usageCount}`) : h('span', { class: 'badge warn' }, 'unused')))));
      }
    }

    async function uploadFiles(files) {
      for (const file of files) {
        const bar = h('progress', { max: 1, value: 0, style: { width: '160px' } });
        const row = h('div', { class: 'row' }, h('span', { class: 'grow' }, file.name || 'pasted image'), bar);
        uploads.append(row);
        try {
          const a = await uploadWithProgress(app, file, (p) => { bar.value = p; });
          row.remove(); toast(a.deduplicated ? `“${a.name}” was already in the library` : `Added “${a.name}”`, a.deduplicated ? 'info' : 'ok');
        } catch (e) { row.replaceChildren(h('span', { class: 'badge warn' }, `${file.name}: ${e.message}`), h('button', { class: 'btn ghost', onclick: () => row.remove() }, 'Dismiss')); }
      }
      load();
    }

    async function preview(a) {
      let detail; try { detail = await app.api.get(`/assets/${a.id}`); } catch (e) { toast(e.message, 'error'); return; }
      const k = kindOf(detail.mime), url = app.api.assetUrl(a.id);
      const media = k === 'image' ? h('img', { src: url, alt: detail.name, style: { maxWidth: '100%', maxHeight: '48vh', display: 'block', margin: '0 auto', borderRadius: '6px' } })
        : k === 'audio' ? (detail.mime.startsWith('video/') ? h('video', { src: url, controls: true, style: { maxWidth: '100%', maxHeight: '48vh' } }) : h('audio', { src: url, controls: true, style: { width: '100%' } }))
          : h('div', { class: 'empty' }, h('div', { class: 'big' }, ICON[k]), h('a', { href: `${url}`, target: '_blank', rel: 'noopener' }, 'Open in a new tab'));
      const usageList = detail.usage.length ? h('ul', { style: { margin: '4px 0', paddingLeft: '20px' } }, detail.usage.map((u) => h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); m.close(); if (u.kind === 'entry') app.openEntry(u.id); else if (u.kind === 'map') app.openTab('maps', { mapId: u.id }); } }, u.label), h('span', { class: 'muted' }, ` · ${u.kind}${u.role ? ` (${u.role})` : ''}`)))) : h('p', { class: 'muted', style: { margin: '4px 0' } }, 'Not used anywhere.');
      const md = k === 'image' ? `![${detail.name}](asset:${detail.id})` : `[${detail.name}](asset:${detail.id})`;
      const replaceInput = h('input', { type: 'file', style: { display: 'none' }, onchange: async () => {
        const file = replaceInput.files[0]; if (!file) return;
        try {
          const dims = file.type.startsWith('image/') ? await new Promise((res) => { const u = URL.createObjectURL(file), im = new Image(); im.onload = () => { res({ w: im.naturalWidth, h: im.naturalHeight }); URL.revokeObjectURL(u); }; im.onerror = () => res(null); im.src = u; }) : null;
          const headers = { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name), ...(dims ? { 'X-Width': String(dims.w), 'X-Height': String(dims.h) } : {}) };
          const r = await fetch(`${app.api.base}/assets/${a.id}/replace`, { method: 'POST', headers: { 'X-Mythos': '1', ...headers }, body: file });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error?.message || 'Replace failed');
          toast('File replaced. Everything that uses it now shows the new file.', 'ok'); m.close(); load();
        } catch (e) { toast(e.message, 'error'); }
      } });
      const m = modal({ title: detail.name, wide: true,
        content: h('div', { class: 'stack' }, media,
          h('div', { class: 'muted' }, `${detail.mime} · ${formatBytes(detail.size)} · added ${new Date(detail.createdAt).toLocaleDateString()}`),
          h('div', {}, h('strong', {}, 'Used in'), usageList),
          h('div', { class: 'row' }, h('code', { style: { flex: 1, overflow: 'auto' } }, md), h('button', { class: 'btn', onclick: () => navigator.clipboard?.writeText(md).then(() => toast('Copied', 'ok'), () => toast('Copy failed', 'error')) }, 'Copy markdown'))),
        footer: [
          h('button', { class: 'btn danger', onclick: () => remove(detail, m) }, 'Delete'),
          h('span', { class: 'grow' }),
          h('button', { class: 'btn', onclick: async () => { const n = await promptDialog({ title: 'Rename file', label: 'File name', value: detail.name }); if (n) { try { await app.api.patch(`/assets/${a.id}`, { name: n }); m.close(); load(); } catch (e) { toast(e.message, 'error'); } } } }, 'Rename'),
          h('button', { class: 'btn', onclick: () => replaceInput.click() }, 'Replace file…'), replaceInput,
          h('a', { class: 'btn', href: `${url}?download=1` }, 'Download'),
          h('button', { class: 'btn primary', onclick: () => m.close() }, 'Close')] });
    }

    async function remove(a, m) {
      try {
        if (!(await confirmDialog({ title: 'Delete file', message: `Delete “${a.name}” from the library? This cannot be undone.`, confirmLabel: 'Delete file', danger: true }))) return;
        await app.api.del(`/assets/${a.id}`); m.close(); toast('File deleted'); load();
      } catch (e) {
        if (e.status === 409 && e.details?.usage && !e.details.usage.some((u) => u.kind === 'map')) {
          const list = h('ul', { style: { margin: 0, paddingLeft: '20px' } }, e.details.usage.map((u) => h('li', {}, `${u.label} (${u.kind}${u.role ? `, ${u.role}` : ''})`)));
          if (await confirmDialog({ title: 'This file is in use', message: 'Deleting it will remove it from:', details: list, confirmLabel: 'Delete anyway', danger: true })) {
            try { await app.api.del(`/assets/${a.id}?force=1`); m.close(); toast('File deleted'); load(); } catch (e2) { toast(e2.message, 'error'); }
          }
        } else toast(e.message, 'error');
      }
    }

    async function scan() {
      try {
        const r = await app.api.get('/assets/scan');
        const sect = (title, list, render) => list.length ? h('div', {}, h('strong', {}, `${title} (${list.length})`), h('ul', { style: { margin: '4px 0', paddingLeft: '20px' } }, list.slice(0, 50).map((x) => h('li', {}, render(x))))) : null;
        const clean = r.untrackedFiles.length > 0;
        const m = modal({ title: 'Library check', content: h('div', { class: 'stack' },
          sect('Unused files', r.unused, (a) => `${a.name} · ${formatBytes(a.size)}`),
          sect('Missing from disk', r.missingFiles, (a) => `${a.name} — the file is gone; delete this entry or replace the file`),
          sect('Stray files on disk (not in the library)', r.untrackedFiles, (n) => n),
          !r.unused.length && !r.missingFiles.length && !r.untrackedFiles.length ? h('p', {}, '✓ Everything is consistent.') : null),
          footer: [clean && h('button', { class: 'btn danger', onclick: async () => { if (await confirmDialog({ title: 'Remove stray files', message: `Delete ${r.untrackedFiles.length} file(s) in the Assets folder that are not in the library?`, confirmLabel: 'Remove', danger: true })) { await app.api.post('/assets/scan/cleanup'); m.close(); toast('Stray files removed', 'ok'); } } }, 'Remove stray files'),
            r.unused.length ? h('button', { class: 'btn', onclick: () => { m.close(); unused.checked = true; f.unused = true; load(); } }, 'Show unused') : null,
            h('button', { class: 'btn primary', onclick: () => m.close() }, 'Close')] });
      } catch (e) { toast(e.message, 'error'); }
    }

    // drag & drop and paste
    let dragDepth = 0;
    const onEnter = (e) => { if (e.dataTransfer?.types?.includes('Files') && el.offsetParent) { dragDepth++; drop.classList.remove('hidden'); } };
    const onLeave = () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) drop.classList.add('hidden'); };
    const onOver = (e) => { if (el.offsetParent && e.dataTransfer?.types?.includes('Files')) e.preventDefault(); };
    const onDrop = (e) => { if (!el.offsetParent || !e.dataTransfer?.files?.length) return; e.preventDefault(); dragDepth = 0; drop.classList.add('hidden'); uploadFiles([...e.dataTransfer.files]); };
    const onPaste = (e) => { if (!el.offsetParent || e.target.closest('input, textarea, [contenteditable]')) return; const files = [...(e.clipboardData?.files || [])]; if (files.length) { e.preventDefault(); uploadFiles(files); } };
    document.addEventListener('dragenter', onEnter); document.addEventListener('dragleave', onLeave); document.addEventListener('dragover', onOver); document.addEventListener('drop', onDrop); document.addEventListener('paste', onPaste);

    await load();
    return {
      onShow: () => load(),
      unmount() { for (const [ev, fn] of [['dragenter', onEnter], ['dragleave', onLeave], ['dragover', onOver], ['drop', onDrop], ['paste', onPaste]]) document.removeEventListener(ev, fn); },
    };
  },
});
