import { h, clear } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { toast } from '../lib/dialogs.js';
import { postForFile, saveBlob } from './exportUi.js';

/** Printable world book: compile chosen entries into one Word / PDF / Markdown book. */
export default registerView({
  kind: 'worldbook', title: 'World Book', icon: '📖', singleton: true,
  async mount(el, tab, app) {
    const info = await app.api.get('/world-book/entries');
    const S = { format: 'docx', order: 'type', title: info.worldName, subtitle: '', titlePage: true, toc: true, facts: true, relationships: false, images: true,
      picked: new Set(info.items.map((e) => e.id)), archived: false };
    const err = h('div', { class: 'banner error hidden', role: 'alert' });
    const status = h('div', { class: 'muted' });
    const count = h('strong');
    const picker = h('div', { class: 'stack', style: { gap: '2px' } });
    const typeBox = h('div', { class: 'stack', style: { gap: '4px' } });
    let items = info.items, types = info.types;

    const chk = (label, key, hint) => h('label', { class: 'row', style: { gap: '8px', alignItems: 'flex-start' } },
      h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0, marginTop: '4px' }, checked: S[key], onchange: (e) => { S[key] = e.target.checked; } }),
      h('span', {}, label, hint ? h('div', { class: 'muted' }, hint) : null));
    const radio = (name, key, v, label, hint) => h('label', { class: 'row', style: { gap: '8px', alignItems: 'flex-start' } },
      h('input', { type: 'radio', name, style: { width: 'auto', minHeight: 0, marginTop: '4px' }, checked: S[key] === v, onchange: () => { S[key] = v; } }),
      h('span', {}, label, hint ? h('div', { class: 'muted' }, hint) : null));

    const upd = () => { count.textContent = String([...S.picked].filter((id) => items.some((e) => e.id === id)).length); };
    const drawLists = () => {
      clear(typeBox).append(...types.map((t) => {
        const ids = items.filter((e) => e.type === t.key).map((e) => e.id), on = ids.filter((i) => S.picked.has(i)).length;
        const cb = h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: on === ids.length, onchange: (e) => { for (const i of ids) e.target.checked ? S.picked.add(i) : S.picked.delete(i); drawLists(); } });
        cb.indeterminate = on > 0 && on < ids.length;
        return h('label', { class: 'row', style: { gap: '8px' } }, cb, h('span', { 'aria-hidden': 'true' }, t.icon), `${t.label}`, h('span', { class: 'muted' }, `${on}/${ids.length}`));
      }));
      clear(picker).append(...types.flatMap((t) => [h('div', { class: 'muted', style: { marginTop: '8px' } }, `${t.icon} ${t.label}`),
        ...items.filter((e) => e.type === t.key).map((e) => h('label', { class: 'row', style: { gap: '8px' } }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: S.picked.has(e.id), onchange: (ev) => { ev.target.checked ? S.picked.add(e.id) : S.picked.delete(e.id); upd(); } }), e.title, e.archived ? h('span', { class: 'muted' }, '(archived)') : null))]));
      upd();
    };
    async function reloadList() {
      const r = await app.api.get(`/world-book/entries${S.archived ? '?archived=1' : ''}`);
      const had = new Set(items.map((e) => e.id)); items = r.items; types = r.types;
      for (const e of items) if (!had.has(e.id)) S.picked.add(e.id);
      drawLists();
    }

    const go = h('button', { class: 'btn primary', onclick: run }, 'Create book');
    async function run() {
      err.classList.add('hidden');
      const ids = items.filter((e) => S.picked.has(e.id)).map((e) => e.id);
      if (!ids.length) { err.textContent = 'Pick at least one entry.'; err.classList.remove('hidden'); return; }
      const body = { format: S.format, entryIds: ids, order: S.order, title: S.title, subtitle: S.subtitle, titlePage: S.titlePage, toc: S.toc, facts: S.facts, relationships: S.relationships, images: S.images, includeArchived: S.archived };
      go.disabled = true; status.textContent = S.format === 'pdf' ? 'Making the PDF… a big world can take a minute.' : 'Working…';
      try { saveBlob(await postForFile(`${app.api.base}/world-book/export`, body)); toast('Book ready — check your downloads', 'ok'); }
      catch (e) {
        if (e.code === 'NO_BROWSER') {
          const q = app.api.qs({ ids: ids.join(','), order: S.order, title: S.title, subtitle: S.subtitle, titlePage: S.titlePage ? '1' : '0', toc: S.toc ? '1' : '0', facts: S.facts ? '1' : '0', relationships: S.relationships ? '1' : '0', images: S.images ? '1' : '0', archived: S.archived ? '1' : '0' });
          window.open(`${app.api.base}/world-book/print${q}`, '_blank'); toast('No Edge/Chrome found for direct PDF. Use “Save as PDF” in the print window.', 'info');
        } else { err.textContent = e.message; err.classList.remove('hidden'); }
      }
      go.disabled = false; status.textContent = '';
    }

    const txt = (label, key, ph) => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'text', value: S[key], placeholder: ph, maxLength: 200, oninput: (e) => { S[key] = e.target.value; } }));
    el.append(h('div', { class: 'stack', style: { maxWidth: '980px', gap: '14px' } },
      h('div', { class: 'row spread' }, h('div', {}, h('h2', {}, '📖 World Book'), h('p', { class: 'muted', style: { margin: 0 } }, 'Compile your entries into one printable book. Quick notes in the Inbox are never included.')), h('div', { class: 'stack', style: { alignItems: 'flex-end', gap: '4px' } }, go, status)),
      err,
      h('div', { class: 'row wrap', style: { alignItems: 'flex-start', gap: '24px' } },
        h('div', { class: 'stack grow', style: { minWidth: '300px', gap: '12px' } },
          txt('Book title', 'title', 'World name'), txt('Subtitle or author (optional)', 'subtitle', 'e.g. A guide by …'),
          h('div', { class: 'stack' }, h('strong', {}, 'Format'),
            radio('wbfmt', 'format', 'docx', 'Word document (.docx)', 'Editable. Contents list included; in Word, right-click it → Update field for page numbers.'),
            radio('wbfmt', 'format', 'pdf', 'PDF', 'Ready to print, with page numbers and clickable links. Needs Microsoft Edge or Google Chrome.'),
            radio('wbfmt', 'format', 'md', 'Markdown (.md)', 'Plain text, for other tools.')),
          h('div', { class: 'stack' }, h('strong', {}, 'Order'),
            radio('wbord', 'order', 'type', 'Grouped by type', 'Characters, then places, organizations, events, other, each A–Z.'),
            radio('wbord', 'order', 'alpha', 'One A–Z list', 'Like an encyclopedia, with a heading for each letter.')),
          h('div', { class: 'stack' }, h('strong', {}, 'Include'),
            chk('Title page', 'titlePage'), chk('Table of contents', 'toc'), chk('Fact sheet for each entry', 'facts', 'Type, category, custom fields and tags.'),
            chk('Relationships', 'relationships', 'Who or what each entry is related to.'), chk('Cover images', 'images'),
            h('label', { class: 'row', style: { gap: '8px' } }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, onchange: (e) => { S.archived = e.target.checked; reloadList(); } }), 'Archived entries'))),
        h('div', { class: 'stack grow', style: { minWidth: '300px', gap: '10px' } },
          h('div', { class: 'row spread' }, h('strong', {}, 'What goes in'), h('span', { class: 'muted' }, count, ' entries chosen')),
          h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { items.forEach((e) => S.picked.add(e.id)); drawLists(); } }, 'All'), h('button', { class: 'btn', onclick: () => { S.picked.clear(); drawLists(); } }, 'None')),
          typeBox,
          h('details', {}, h('summary', {}, 'Choose individual entries'), h('div', { style: { maxHeight: '320px', overflow: 'auto', marginTop: '6px' } }, picker)))),
      ));
    drawLists();
  },
});
