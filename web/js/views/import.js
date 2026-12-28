import { kinds, kindData } from '../lib/storyKinds.js';
import { groupEnd, moveSection, splitSection } from '../lib/importOutline.js';
import { h, clear, debounce } from '../lib/dom.js';
import { toast } from '../lib/dialogs.js';
import { registerView } from '../registry.js';
import { categoryOptions } from '../lib/categories.js';

const ACCEPT = '.md,.markdown,.txt,.text,.html,.htm,.csv,.tsv,.json,.docx,.zip';
const SPLITS = [['none', 'Keep each file whole'], ['h1', 'Split at every # heading'], ['h2', 'Split at every ## heading'], ['h3', 'Split at every ### heading']];

export default registerView({
  kind: 'import', title: 'Import', icon: '📥', singleton: true,
  async mount(el, tab, app) {
    const S = { sources: [], items: [], notes: [], table: null, mode: 'entries', split: 'none', defaultType: 'character', onDuplicate: 'skip', storyTitle: '', storyType: 'novel', mapping: null, busy: false, result: null, seq: 0 };
    let cats = { items: [] };
    try { cats = await app.api.get('/categories'); } catch { /* categories are optional here */ }
    const typeOf = (key) => app.types.find((t) => t.key === key);

    const fileInput = h('input', { type: 'file', multiple: true, accept: ACCEPT, style: { display: 'none' }, onchange: () => { addFiles([...fileInput.files]); fileInput.value = ''; } });
    const paste = h('textarea', { rows: 5, placeholder: '…or paste text here (notes, a chapter, a list of names)', 'aria-label': 'Pasted text', style: { width: '100%' } });
    const drop = h('div', { class: 'import-drop', tabindex: 0, role: 'button', 'aria-label': 'Choose files to import', onclick: () => fileInput.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } } },
      h('div', { style: { fontSize: '30px' } }, '📥'), h('strong', {}, 'Drop files here or click to choose'),
      h('div', { class: 'muted' }, 'Markdown, text, Word (.docx), HTML, CSV, JSON, or a .zip (such as an Obsidian vault). PDFs: copy the text and paste it below.'));
    ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => addFiles([...(e.dataTransfer?.files || [])]));

    const sourcesBox = h('div', { class: 'stack', style: { gap: '4px' } });
    const optionsBox = h('div', { class: 'stack' });
    const previewBox = h('div', { class: 'stack' });
    const resultBox = h('div', {});
    const top = h('div', { class: 'stack' },
      h('p', { class: 'muted', style: { margin: 0 } }, 'Bring in existing notes as entries, or turn a document into a story. You review everything before anything is saved. Items are sorted by simple rules (front matter, folder names, columns), never by AI.'),
      drop, fileInput, paste,
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => { const t = paste.value; if (!t.trim()) { toast('Paste some text first', 'error'); return; } S.sources.push({ name: 'Pasted text', text: t }); paste.value = ''; reparse(); } }, 'Use pasted text'), h('button', { class: 'btn ghost', onclick: () => { S.sources = []; S.items = []; S.table = null; S.mapping = null; S.storyTitle = ''; S.result = null; drawAll(); } }, 'Start over')),
      sourcesBox);
    el.append(h('div', { class: 'view-pad', style: { maxWidth: '1000px' } }, h('h2', { style: { marginTop: 0 } }, 'Import'), top, optionsBox, previewBox, resultBox));

    function addFiles(files) {
      if (!files.length) return;
      for (const f of files) S.sources.push({ name: f.name, file: f });
      reparse();
    }

    async function parseOne(src, mappingForTable) {
      const q = new URLSearchParams({ split: S.split });
      if (mappingForTable) q.set('mapping', JSON.stringify(mappingForTable));
      let r;
      if (src.file) {
        q.set('name', src.name);
        r = await fetch(`${app.api.base}/import/parse?${q}`, { method: 'POST', headers: { 'X-Mythos': '1', 'Content-Type': 'application/octet-stream' }, body: src.file });
      } else {
        r = await fetch(`${app.api.base}/import/parse?${q}`, { method: 'POST', headers: { 'X-Mythos': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ text: src.text }) });
      }
      const data = await r.json().catch(() => null);
      if (!r.ok) throw new Error(`${src.name}: ${data?.error?.message || `failed (${r.status})`}`);
      return data;
    }

    async function reparse() {
      const mine = ++S.seq; S.busy = true; S.result = null; drawAll();
      const items = [], notes = []; let table = null;
      for (const src of S.sources) {
        try {
          const useMap = !table && S.mapping ? S.mapping : null;
          const d = await parseOne(src, useMap);
          if (mine !== S.seq) return;
          if (d.table && !table) { table = d.table; S.mapping = d.table.mapping; }
          d.items.forEach((it) => items.push({ ...it, include: true, sourceName: src.name }));
          notes.push(...d.notes);
        } catch (e) { notes.push(`⚠ ${e.message}`); src.error = true; }
      }
      if (mine !== S.seq) return;
      S.items = items; S.notes = notes; S.table = table; S.busy = false;
      if (!S.storyTitle) S.storyTitle = (S.sources[0]?.name || 'Imported story').replace(/\.[^.]+$/, '');
      drawAll();
    }
    const reparseSoon = debounce(reparse, 300);

    const sel = (value, options, onchange, label) => h('select', { 'aria-label': label, onchange: (e) => onchange(e.target.value) }, ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
    const lbl = (text, ...kids) => h('label', { class: 'stack', style: { gap: '2px' } }, h('span', { class: 'muted', style: { fontSize: '12px' } }, text), ...kids);

    function drawSources() {
      clear(sourcesBox).append(...S.sources.map((s, i) => h('div', { class: 'row', style: { gap: '8px' } }, h('span', {}, s.error ? '⚠' : '📄'), h('span', { class: 'grow' }, s.name), h('button', { class: 'btn ghost', 'aria-label': `Remove ${s.name}`, onclick: () => { S.sources.splice(i, 1); S.mapping = null; reparse(); } }, '✕'))));
    }

    function drawOptions() {
      clear(optionsBox);
      if (!S.sources.length) return;
      const modeRow = h('div', { class: 'row', style: { gap: '16px', flexWrap: 'wrap' } },
        ...[['entries', 'Import as entries'], ['story', 'Import as a story']].map(([v, l]) => h('label', { class: 'row', style: { gap: '6px' } }, h('input', { type: 'radio', name: 'imode', style: { width: 'auto', minHeight: 0 }, checked: S.mode === v, onchange: () => { S.mode = v;
          if (v === 'entries' && ['h1h2', 'h2h3'].includes(S.split)) { S.split = S.split.slice(0, 2); reparse(); return; }
          drawOptions(); drawPreview(); } }), l)));
      const kind = kinds[S.storyType];
      const grid = h('div', { class: 'import-opts' },
        lbl('How to cut documents up', sel(S.split, S.mode === 'story' && kind.child ? [...SPLITS,
          ['h1h2', `${kind.top} H1 / ${kind.child} H2`], ['h2h3', `${kind.top} H2 / ${kind.child} H3`]] : SPLITS,
          (v) => { S.split = v; reparse(); }, 'Split documents')),
        S.mode === 'entries' ? lbl('Entry type when it can’t be worked out', sel(S.defaultType, app.types.map((t) => [t.key, `${t.icon} ${t.label}`]), (v) => { S.defaultType = v; drawPreview(); }, 'Default entry type')) : null,
        S.mode === 'entries' ? lbl('If a title already exists', sel(S.onDuplicate, [['skip', 'Skip it'], ['rename', 'Import with “(2)” added'], ['add', 'Import anyway']], (v) => { S.onDuplicate = v; }, 'Duplicates')) : null,
        S.mode === 'story' ? lbl('Story title', h('input', { value: S.storyTitle, 'aria-label': 'Story title', oninput: (e) => { S.storyTitle = e.target.value; } })) : null,
        S.mode === 'story' ? lbl('Kind', sel(S.storyType, Object.entries(kinds).map(([key, k]) => [key, k.label]), v => {
          S.storyType = v;
          if (!kinds[v].child) {
            S.items.forEach(it => { it.scene = false; });
            if (['h1h2', 'h2h3'].includes(S.split)) S.split = 'none';
          }
          drawOptions(); drawPreview();
        }, 'Story kind')) : null);
      optionsBox.append(h('h3', { style: { marginBottom: 0 } }, 'Options'), modeRow, grid);
      if (S.table) {
        const cols = S.table.columns, m = S.mapping || {};
        const colSel = (key, label, allowNone) => lbl(label, sel(m[key] || '', [...(allowNone ? [['', '(none)']] : []), ...cols.map((c) => [c, c])], (v) => { S.mapping = { ...S.mapping, [key]: v || null }; reparseSoon(); }, label));
        const bodyChecks = h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '10px' } }, ...cols.map((c) => h('label', { class: 'row', style: { gap: '4px' } }, h('input', { type: 'checkbox', style: { width: 'auto', minHeight: 0 }, checked: (m.body || []).includes(c), onchange: (e) => { const set = new Set(S.mapping.body || []); e.target.checked ? set.add(c) : set.delete(c); S.mapping = { ...S.mapping, body: [...set] }; reparseSoon(); } }), c)));
        optionsBox.append(h('h3', { style: { marginBottom: 0 } }, `Columns (${S.table.rowCount} rows)`), h('div', { class: 'import-opts' }, colSel('title', 'Title column', false), colSel('type', 'Entry type column', true), colSel('category', 'Category column', true), colSel('tags', 'Tags column', true)), lbl('Columns that make up the text', bodyChecks));
      }
    }

    const words = (s) => (String(s).match(/\S+/g) || []).length;
    function outlineCount(chapters, scenes, type) {
      const { top, child } = kinds[type];
      const count = (n, word) => `${n} ${word.toLowerCase()}${n === 1 ? '' : 's'}`;
      if (type === 'story') return chapters ? '1 document' : '0 documents';
      return count(chapters, top) + (child ? ', ' + count(scenes, child) : '');
    }
    function drawPreview() {
      clear(previewBox);
      if (S.busy) { previewBox.append(h('p', { class: 'muted', 'aria-live': 'polite' }, 'Reading…')); return; }
      if (!S.sources.length) return;
      if (S.notes.length) previewBox.append(h('div', { class: 'banner' }, ...S.notes.map((n) => h('div', {}, n))));
      if (!S.items.length) { previewBox.append(h('p', { class: 'muted' }, 'Nothing could be read from these files.')); return; }
      const included = () => S.items.filter((i) => i.include);
      const count = h('span', { class: 'muted', 'aria-live': 'polite' });
      const importBtn = h('button', { class: 'btn primary', onclick: commit }, 'Import');
      const storyMode = S.mode === 'story';
      const { top, child } = kinds[S.storyType];
      const updateCount = () => {
        const selected = included(), n = selected.length;
        const scenes = selected.filter((i) => i.scene).length;
        count.textContent = storyMode ? outlineCount(n - scenes, scenes, S.storyType) : `${n} of ${S.items.length} selected`;
        importBtn.textContent = storyMode ? 'Create story' : `Import ${n} entr${n === 1 ? 'y' : 'ies'}`;
        importBtn.disabled = !n || S.committing;
      };
      if (storyMode) previewBox.append(h('p', { class: 'muted' },
        S.storyType === 'story' ? 'Selected files are joined into one document in this order. Multiple sections keep their titles as headings.' :
        !child ? 'Each selected section becomes a chapter. Choose a novel with volumes to group chapters.' :
        `Each ${child.toLowerCase()} belongs to the ${top.toLowerCase()} above it. Moving a group keeps its sections together. Changing files or split options resets the preview.`));
      const dups = S.items.filter((i) => i.duplicate).length;
      previewBox.append(h('h3', { style: { marginBottom: 0 } }, 'Review'),
        h('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } },
          h('button', { class: 'btn', onclick: () => { S.items.forEach((i) => { i.include = true; }); drawPreview(); } }, 'Select all'), h('button', { class: 'btn', onclick: () => { S.items.forEach((i) => { i.include = false; }); drawPreview(); } }, 'Select none'),
          S.mode === 'entries' && dups ? h('span', { class: 'badge' }, `${dups} already exist${dups === 1 ? 's' : ''}`) : null, h('span', { class: 'grow' }), count, importBtn));
      const list = h('div', { class: 'import-list' });
      S.items.forEach((it, idx) => {
        const row = h('div', { class: `import-row${it.include ? '' : ' off'}` });
        const title = h('input', { value: it.title, 'aria-label': 'Title', oninput: (e) => { it.title = e.target.value; } });
        const check = h('input', { type: 'checkbox', checked: it.include, 'aria-label': `Include ${it.title}`, style: { width: 'auto', minHeight: 0 }, onchange: (e) => {
          it.include = e.target.checked;
          if (storyMode) {
            if (!it.scene) for (let j = idx + 1; S.items[j]?.scene; j++) S.items[j].include = it.include;
            drawPreview(); return;
          }
          row.classList.toggle('off', !it.include); updateCount();
        } });
        const snippet = h('div', { class: 'muted import-snippet' }, `${words(it.markdown)} words · ${it.markdown.replace(/[#*>\[\]|_`-]/g, '').replace(/\s+/g, ' ').slice(0, 110) || '(empty)'}`);
        if (S.mode === 'story') {
          if (it.scene) row.style.marginLeft = '32px';
          const role = sel(it.scene ? 'scene' : 'top', [['top', top], ['scene', child]], (v) => {
            it.scene = v === 'scene'; drawPreview();
          }, 'Outline level');
          role.disabled = idx === 0;
          role.style.width = 'auto';
          title.placeholder = `Untitled ${(it.scene ? child : top).toLowerCase()}`;
          const move = (dir, disabled) => h('button', { class: 'btn ghost', disabled,
            'aria-label': dir < 0 ? 'Move up' : 'Move down',
            onclick: () => { moveSection(S.items, idx, dir); drawPreview(); } }, dir < 0 ? '↑' : '↓');
          const details = h('details', {}, h('summary', {}, 'Split text'));
          const wrap = h('button', { class: 'btn ghost', style: { alignSelf: 'flex-start' }, onclick: () => {
            it.scene = true;
            S.items.splice(idx, 0, { title: '', markdown: '', include: true, scene: false });
            drawPreview();
          } }, `Make this a ${child?.toLowerCase()} in a new ${top.toLowerCase()}`);
          details.ontoggle = () => {
            if (!details.open || details.childElementCount > 1) return;
            const text = h('textarea', { rows: 8, 'aria-label': 'Split position', value: it.markdown });
            text.readOnly = true;
            const split = (scene) => h('button', { class: 'btn', onclick: () => {
              if (!splitSection(S.items, idx, text.selectionStart, scene)) return toast('Place the cursor inside the text', 'error');
              drawPreview();
            } }, `Start ${(scene ? child : top).toLowerCase()} here`);
            details.append(h('p', { class: 'muted' }, 'Place the cursor where the new section should begin.'), text, split(false));
            if (child) details.append(split(true));
          };
          row.append(check, h('div', { class: 'stack', style: { gap: '4px', flex: 1, minWidth: 0 } },
            h('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } }, child ? role : null, title,
              move(-1, idx === 0 || (it.scene && idx === 1)),
              move(1, (it.scene ? idx + 1 : groupEnd(S.items, idx)) === S.items.length)),
            snippet, child ? wrap : null, S.storyType === 'story' ? null : details));
        } else {
          const typeSel = h('select', { 'aria-label': 'Entry type', onchange: (e) => { it.type = e.target.value || null; drawPreview(); } }, h('option', { value: '' }, `Default (${typeOf(S.defaultType)?.label || ''})`), ...app.types.map((t) => h('option', { value: t.key, selected: it.type === t.key }, `${t.icon} ${t.label}`)));
          const effType = typeOf(it.type || S.defaultType);
          const catSel = h('select', { 'aria-label': 'Category', onchange: (e) => { it.categoryId = e.target.value || null; } }, ...categoryOptions(cats.items, effType, null));
          catSel.value = [...catSel.options].some((o) => o.value === it.categoryId) ? it.categoryId : '';
          if (catSel.value !== (it.categoryId || '')) it.categoryId = catSel.value || null;
          const tags = h('input', { value: (it.tags || []).join(', '), placeholder: 'tags', 'aria-label': 'Tags', oninput: (e) => { it.tags = e.target.value.split(',').map((x) => x.trim()).filter(Boolean); } });
          row.append(check, h('div', { class: 'stack', style: { gap: '4px', flex: 1, minWidth: 0 } },
            h('div', { class: 'row', style: { gap: '6px' } }, title, it.duplicate ? h('span', { class: 'badge', title: 'An entry with this title already exists' }, 'exists') : null),
            h('div', { class: 'import-fields' }, typeSel, catSel, tags), snippet));
        }
        list.append(row);
      });
      previewBox.append(list);
      updateCount();
    }

    async function commit() {
      if (S.mode === 'story') {
        let includedParent = false;
        for (const item of S.items) {
          if (!item.scene) includedParent = item.include;
          else if (item.include && !includedParent) return toast('Select the parent of each included section', 'error');
        }
      }
      const chosen = S.items.filter((i) => i.include).map((i) => ({ scene: S.mode === 'story' && !!i.scene, title: i.title, markdown: i.markdown, type: i.type, categoryId: i.categoryId, tags: i.tags }));
      if (!chosen.length) return;
      if (S.mode === 'story' && !S.storyTitle.trim()) { toast('Give the story a title', 'error'); return; }
      S.committing = true; drawPreview();
      try {
        const r = await app.api.post('/import/commit', { mode: S.mode, items: chosen, defaultType: S.defaultType, onDuplicate: S.onDuplicate, story: { title: S.storyTitle, ...kindData(S.storyType) } });
        S.storyTitle = ''; S.result = r; app.emit('entry:created', { id: r.first || null }); S.items = []; S.sources = []; S.table = null; S.mapping = null; S.notes = [];
      } catch (e) { toast(e.message, 'error'); }
      S.committing = false; drawAll();
    }

    function drawResult() {
      clear(resultBox);
      const r = S.result; if (!r) return;
      const lines = [];
      if (r.mode === 'story') lines.push(`Created the story with ${outlineCount(r.chapters, r.scenes, S.storyType)}.`);
      else lines.push(`Imported ${r.created} entr${r.created === 1 ? 'y' : 'ies'}.`);
      if (r.skipped?.length) lines.push(`${r.skipped.length} skipped (${[...new Set(r.skipped.map((s) => s.reason))].join(', ')}): ${r.skipped.slice(0, 5).map((s) => s.title).join(', ')}${r.skipped.length > 5 ? '…' : ''}`);
      if (r.unresolvedLinks) lines.push(`${r.unresolvedLinks} [[link]]${r.unresolvedLinks === 1 ? '' : 's'} had no matching entry and ${r.unresolvedLinks === 1 ? 'was' : 'were'} left as written.`);
      (r.warnings || []).slice(0, 5).forEach((w) => lines.push(w));
      resultBox.append(h('div', { class: 'banner ok', role: 'status' }, ...lines.map((l) => h('div', {}, l)),
        h('div', { class: 'row', style: { marginTop: '8px', gap: '8px' } },
          r.mode === 'story' ? h('button', { class: 'btn primary', onclick: () => app.openTab('story', { id: r.storyId }, { title: 'Imported story' }) }, 'Open the story') : h('button', { class: 'btn primary', onclick: () => app.openTab('entries', { sort: 'updated', order: 'desc' }, { title: 'Recent' }) }, 'See the new entries'),
          h('button', { class: 'btn', onclick: () => { S.result = null; drawAll(); } }, 'Import something else'))));
    }
    function drawAll() { drawSources(); drawOptions(); drawPreview(); drawResult(); top.classList.toggle('hidden', !!S.result); }
    drawAll();
  },
});
