import { h, clear } from '../lib/dom.js';
import { modal, toast } from '../lib/dialogs.js';
import { registerCommand } from '../registry.js';

export async function postForFile(url, body) {
  const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'X-Mythos': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    let e = {}; try { e = (await res.json()).error || {}; } catch { /* not json */ }
    const err = new Error(e.message || `Export failed (${res.status})`); err.code = e.code; throw err;
  }
  const cd = res.headers.get('Content-Disposition') || '', m = /filename\*=UTF-8''([^;]+)/.exec(cd);
  return { blob: await res.blob(), name: m ? decodeURIComponent(m[1]) : 'export' };
}
export function saveBlob({ blob, name }) {
  const url = URL.createObjectURL(blob), a = h('a', { href: url, download: name, style: { display: 'none' } });
  document.body.append(a); a.click(); setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
}
export const chk = (label, checked, onchange, indent = 0) => h('label', { class: 'row', style: { marginLeft: `${indent * 18}px`, gap: '8px' } }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked, onchange: (e) => onchange(e.target.checked) }), label);

/** Export one story: Markdown / Word / PDF, whole story or chosen chapters. `chapters` = flat ordered list from the outline. */
export function openStoryExportDialog({ app, story, chapters }) {
  const S = { format: 'docx', all: true, picked: new Set(chapters.map((c) => c.id)), titlePage: true, synopsis: false };
  const err = h('div', { class: 'banner error hidden', role: 'alert' });
  const list = h('div', { class: 'stack', style: { gap: '2px', maxHeight: '220px', overflow: 'auto', marginTop: '6px' } });
  const status = h('div', { class: 'muted' });
  const go = h('button', { class: 'btn primary', onclick: run }, 'Export');
  const drawList = () => { clear(list); list.classList.toggle('hidden', S.all); if (S.all) return; list.append(...chapters.map((c) => chk(c.title, S.picked.has(c.id), (v) => { v ? S.picked.add(c.id) : S.picked.delete(c.id); }, c.parentId ? 1 : 0))); };
  const fmtRadio = (v, label, hint) => h('label', { class: 'row', style: { gap: '8px', alignItems: 'flex-start' } }, h('input', { type: 'radio', name: 'fmt', style: { width: 'auto', minHeight: 0, marginTop: '4px' }, checked: S.format === v, onchange: () => { S.format = v; } }), h('span', {}, h('strong', {}, label), h('div', { class: 'muted' }, hint)));
  const body = h('div', { class: 'stack', style: { gap: '12px', minWidth: '360px' } }, err,
    h('div', { class: 'stack' }, fmtRadio('docx', 'Word document (.docx)', 'Headings, bold/italic, lists, title page and page numbers.'), fmtRadio('pdf', 'PDF', 'Needs Microsoft Edge or Google Chrome on this computer; otherwise a print page opens.'), fmtRadio('md', 'Markdown (.md)', 'Plain text with simple formatting.')),
    story.type !== 'story' && h('div', {}, h('label', { class: 'row', style: { gap: '8px' } }, h('input', { type: 'radio', name: 'scope', style: { width: 'auto', minHeight: 0 }, checked: true, onchange: () => { S.all = true; drawList(); } }), 'Whole story'),
      h('label', { class: 'row', style: { gap: '8px' } }, h('input', { type: 'radio', name: 'scope', style: { width: 'auto', minHeight: 0 }, onchange: () => { S.all = false; drawList(); } }), 'Only the chapters I choose'), list),
    h('div', { class: 'stack', style: { gap: '4px' } }, chk('Include a title page', true, (v) => { S.titlePage = v; }), chk('Include the synopsis on the title page', false, (v) => { S.synopsis = v; })), status);
  const m = modal({ title: `Export “${story.title}”`, content: body, footer: h('div', { class: 'row' }, status, h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => m.close?.() }, 'Cancel'), go) });
  drawList();
  async function run() {
    err.classList.add('hidden');
    const ids = S.all ? undefined : [...S.picked];
    if (ids && !ids.length) { err.textContent = 'Pick at least one chapter.'; err.classList.remove('hidden'); return; }
    go.disabled = true; status.textContent = S.format === 'pdf' ? 'Making the PDF… this can take a few seconds.' : 'Working…';
    try {
      saveBlob(await postForFile(`${app.api.base}/stories/${story.id}/export`, { format: S.format, chapterIds: ids, includeTitlePage: S.titlePage, includeSynopsis: S.synopsis }));
      toast('Export ready — check your downloads', 'ok'); m.close?.();
    } catch (e) {
      if (e.code === 'NO_BROWSER') {
        const q = app.api.qs({ chapterIds: ids?.join(','), titlePage: S.titlePage ? '1' : '0', synopsis: S.synopsis ? '1' : '0' });
        window.open(`${app.api.base}/stories/${story.id}/print${q}`, '_blank'); toast('No Edge/Chrome found for direct PDF. Use “Save as PDF” in the print window.', 'info'); m.close?.();
      } else { err.textContent = e.message; err.classList.remove('hidden'); go.disabled = false; status.textContent = ''; }
    }
  }
}

/** Export the world as a static website (zip). */
export async function openSiteExportDialog({ app }) {
  const info = await app.api.get('/site/preview-count');
  const S = { types: new Set(info.types.filter((t) => t.n > 0).map((t) => t.key)), archived: false, stories: false, title: app.world.name || '' };
  const count = h('div', { class: 'muted' }), err = h('div', { class: 'banner error hidden', role: 'alert' });
  const upd = () => { count.textContent = `${info.types.filter((t) => S.types.has(t.key)).reduce((n, t) => n + t.n, 0)} entries will be included${S.stories ? ` plus ${info.stories} stor${info.stories === 1 ? 'y' : 'ies'}` : ''}.`; };
  const go = h('button', { class: 'btn primary', onclick: run }, 'Create website');
  const body = h('div', { class: 'stack', style: { gap: '10px', minWidth: '360px' } }, err,
    h('p', { class: 'muted', style: { margin: 0 } }, 'Creates a .zip with a self-contained website. Unzip it and open index.html — it works offline and can be uploaded to any web host. Only share what you want others to read.'),
    h('label', { class: 'field' }, h('span', {}, 'Website title'), h('input', { type: 'text', value: S.title, oninput: (e) => { S.title = e.target.value; } })),
    h('div', { class: 'stack', style: { gap: '2px' } }, h('strong', {}, 'Include entry types'), ...info.types.filter((t) => t.n > 0).map((t) => chk(`${t.icon} ${t.label} (${t.n})`, S.types.has(t.key), (v) => { v ? S.types.add(t.key) : S.types.delete(t.key); upd(); }))),
    chk('Include archived entries', false, (v) => { S.archived = v; }), info.stories ? chk('Include my stories', false, (v) => { S.stories = v; upd(); }) : null, count);
  const m = modal({ title: 'Export world as website', content: body, footer: h('div', { class: 'row' }, h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => m.close?.() }, 'Cancel'), go) });
  upd();
  async function run() {
    err.classList.add('hidden'); go.disabled = true; go.textContent = 'Working…';
    try { saveBlob(await postForFile(`${app.api.base}/site/export`, { entryTypes: [...S.types], includeArchived: S.archived, includeStories: S.stories, title: S.title })); toast('Website ready — check your downloads', 'ok'); m.close?.(); }
    catch (e) { err.textContent = e.message; err.classList.remove('hidden'); go.disabled = false; go.textContent = 'Create website'; }
  }
}

registerCommand({ id: 'export-site', title: 'Export world as website…', keywords: 'static html share publish', run: (app) => openSiteExportDialog({ app }) });
