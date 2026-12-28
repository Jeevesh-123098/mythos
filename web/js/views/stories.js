import { kinds, kindKey, kindData, structure } from '../lib/storyKinds.js';
import { storyBoard } from './parts/storyBoard.js';
import { moveCard } from '../lib/storyPlan.js';
import { h, clear, debounce, fmtDateTime } from '../lib/dom.js';
import { registerView } from '../registry.js';
import { createDocEditor } from '../lib/docEditor.js';
import { linkMarkup } from '../lib/md.js';
import { entryPicker } from '../lib/pickers.js';
import { confirmDialog, formDialog, menu, toast, emptyState } from '../lib/dialogs.js';
import { mountAiPanel } from '../lib/aiPanel.js';

const TYPE_LABEL = { story: 'Short story', novel: 'Novel', script: 'Script' };
const TYPE_ICON = { story: '📄', novel: '📕', script: '🎬' };
const STATUS = { draft: { label: 'Draft', dot: '○' }, revised: { label: 'Revised', dot: '◐' }, final: { label: 'Final', dot: '●' } };
const fmt = (n) => Number(n || 0).toLocaleString();

const storyFields = (s = {}) => [
  { name: 'title', label: 'Title', value: s.title || '', required: true },
  { name: 'type', label: 'Kind of story', type: 'select', value: kindKey(s) || 'novel', options: Object.entries(kinds).map(([value, { label }]) => ({ value, label })) },
  { name: 'author', label: 'Author (shown on exports)', value: s.author || '' },
  { name: 'synopsis', label: 'Synopsis', type: 'textarea', value: s.synopsis || '' },
  { name: 'wordGoal', label: 'Word goal (optional)', type: 'number', value: s.wordGoal || '', placeholder: 'e.g. 80000' },
];

/* ---------------------------------------------------------------- list of stories */
registerView({
  kind: 'stories', title: 'Stories', icon: '📖', singleton: true,
  async mount(el, tab, app) {
    const root = h('div', { class: 'page' });
    el.append(root);
    async function draw() {
      const { items } = await app.api.get('/stories');
      clear(root).append(
        h('div', { class: 'row spread', style: { marginBottom: '14px' } }, h('h2', { style: { margin: 0 } }, '📖 Stories'), h('button', { class: 'btn primary', onclick: create }, '＋ New story')),
        items.length ? h('div', { class: 'cards' }, items.map((s) => h('button', { class: 'card story-card', onclick: () => app.openTab('story', { id: s.id }, { title: s.title }) },
          h('div', { class: 'row' }, h('span', { style: { fontSize: '22px' } }, TYPE_ICON[s.type]), h('strong', {}, s.title)),
          h('div', { class: 'muted' }, `${kinds[kindKey(s)].label} · ${fmt(s.words)} words`),
          s.wordGoal && h('div', { class: 'progress', title: `${fmt(s.words)} of ${fmt(s.wordGoal)} words` }, h('div', { style: { width: `${Math.min(100, (s.words / s.wordGoal) * 100)}%` } })),
          s.synopsis && h('div', { class: 'muted clamp' }, s.synopsis),
          h('div', { class: 'muted' }, `Edited ${fmtDateTime(s.updatedAt)}`)))
        ) : emptyState('📖', 'No stories yet', 'Write short stories, novels or scripts, and link your world’s entries right inside the text.', h('button', { class: 'btn primary', onclick: create }, '＋ New story')));
    }
    async function create() {
      const v = await formDialog({ title: 'New story', submitLabel: 'Create story', fields: storyFields() });
      if (!v) return;
      const r = await app.api.post('/stories', { ...v, ...kindData(v.type), wordGoal: v.wordGoal || null });
      app.openTab('story', { id: r.id }, { title: v.title });
      draw();
    }
    const onShow = () => draw();
    await draw();
    return { onShow, unmount() {} };
  },
});

/* ---------------------------------------------------------------- one story: outline + editor + side panel */
registerView({
  kind: 'story', title: 'Story', icon: '📖', fill: true,
  async mount(el, tab, app) {
    const sid = tab.params.id;
    let { story, chapters } = await app.api.get(`/stories/${sid}`);
    tab.title = story.title; app.setTabTitle(tab, story.title);
    const S = { cid: tab.params.chapterId || null, doc: null, panel: null, aiPanel: null, side: 'entries', destroyed: false, dirty: false };

    const outline = h('nav', { class: 'story-outline', 'aria-label': 'Chapters' });
    const centre = h('div', { class: 'story-main' });
    const side = h('aside', { class: 'story-side' });
    el.classList.add('story-layout');
    el.append(outline, centre, side);
    const isScript = () => story.type === 'script';

    /* ----- outline ----- */
    const tops = () => chapters.filter((c) => !c.parentId).sort((a, b) => a.order - b.order);
    const kids = (id) => chapters.filter((c) => c.parentId === id).sort((a, b) => a.order - b.order);
    const flat = () => tops().flatMap((c) => [c, ...kids(c.id)]);
    let { top: topWord, child: subWord } = structure(story);
    const single = () => story.type === 'story';

    const remembered = (k) => { try { return localStorage.getItem(`mythos:panel:${k}`) === '1'; } catch { return false; } };
    const remember = (k, v) => { try { localStorage.setItem(`mythos:panel:${k}`, v ? '1' : ''); } catch { /* ignore */ } };
    function panelToggle(panel, key, side) {
      const btn = h('button', { class: 'btn icon ghost panel-toggle', 'aria-label': 'Collapse or expand this panel', onclick: () => { const c = !panel.classList.contains('collapsed'); panel.classList.toggle('collapsed', c); remember(key, c); btn.textContent = c ? (side === 'left' ? '»' : '«') : (side === 'left' ? '«' : '»'); btn.title = c ? 'Show panel' : 'Hide panel for more writing space'; } });
      const c = remembered(key); panel.classList.toggle('collapsed', c); btn.textContent = c ? (side === 'left' ? '»' : '«') : (side === 'left' ? '«' : '»'); btn.title = c ? 'Show panel' : 'Hide panel for more writing space';
      return btn;
    }
    function drawOutline() {
      outline.classList.toggle('hidden', single());
      if (single()) { clear(outline); return; }
      const total = chapters.reduce((n, c) => n + c.wordCount, 0);
      clear(outline).append(panelToggle(outline, 'story-outline', 'left'),
        h('div', { class: 'story-outline-head' },
          h('button', { class: 'btn', onclick: openBoard }, 'Planning board'),
          h('strong', { title: 'Story details', style: { cursor: 'pointer' }, onclick: editDetails }, `${TYPE_ICON[story.type]} ${story.title}`),
          h('div', { class: 'muted' }, `${fmt(total)} words${story.wordGoal ? ` of ${fmt(story.wordGoal)}` : ''}`),
          story.wordGoal && h('div', { class: 'progress' }, h('div', { style: { width: `${Math.min(100, (total / story.wordGoal) * 100)}%` } }))),
        h('div', { class: 'story-outline-list' }, tops().map((c) => h('div', {}, row(c, 0), kids(c.id).map((k) => row(k, 1))))),
        h('div', { class: 'row wrap', style: { padding: '8px' } },
          h('button', { class: 'btn', onclick: () => addChapter(null) }, `＋ ${topWord}`),
          subWord && chapters.length > 0 && h('button', { class: 'btn', onclick: () => addChapter('child') }, `＋ ${subWord}`)));
    }
    function row(c, depth) {
      const selected = c.id === S.cid;
      return h('div', { class: `outline-row ${selected ? 'active' : ''}`, style: { paddingLeft: `${8 + depth * 16}px` }, draggable: 'true',
        ondragstart: (e) => { e.dataTransfer.setData('text/plain', c.id); e.dataTransfer.effectAllowed = 'move'; },
        ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('drop'); }, ondragleave: (e) => e.currentTarget.classList.remove('drop'),
        ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('drop'); moveBefore(e.dataTransfer.getData('text/plain'), c); } },
        h('button', { class: 'outline-title', onclick: () => openChapter(c.id), title: `${STATUS[c.status].label}` }, h('span', { class: `status-dot ${c.status}` }, STATUS[c.status].dot), ' ', c.title, h('span', { class: 'muted' }, ` ${fmt(c.wordCount)}`)),
        h('button', { class: 'btn icon ghost', 'aria-label': `Actions for ${c.title}`, onclick: (e) => chapterMenu(e.currentTarget, c) }, '⋯'));
    }
    function chapterMenu(anchor, c) {
      const list = c.parentId ? kids(c.parentId) : tops(), i = list.findIndex((x) => x.id === c.id);
      menu(anchor, [
        { icon: '✎', label: 'Rename…', onClick: async () => { const v = await formDialog({ title: 'Rename', fields: [{ name: 'title', label: 'Title', value: c.title, required: true }] }); if (v) { await app.api.patch(`/chapters/${c.id}`, { title: v.title }); c.title = v.title; if (c.id === S.cid) S.titleIn.value = v.title; drawOutline(); } } },
        ...Object.entries(STATUS).map(([k, v]) => ({ icon: c.status === k ? '✓' : v.dot, label: `Mark as ${v.label.toLowerCase()}`, onClick: async () => { await app.api.patch(`/chapters/${c.id}`, { status: k }); c.status = k; drawOutline(); } })),
        '-',
        i > 0 && { icon: '↑', label: 'Move up', onClick: () => swap(c, list[i - 1]) },
        i < list.length - 1 && { icon: '↓', label: 'Move down', onClick: () => swap(c, list[i + 1]) },
        subWord && !c.parentId && !kids(c.id).length && i > 0 && { icon: '⇥', label: `Make this a ${subWord.toLowerCase()} of the previous ${topWord.toLowerCase()}`, onClick: () => indent(c) },
        c.parentId && { icon: '⇤', label: `Promote to ${topWord.toLowerCase()}`, onClick: () => outdent(c) },
        '-', { icon: '🗑', label: 'Delete…', danger: true, onClick: () => removeChapter(c) },
      ].filter(Boolean));
    }
    async function applyOrder(order) { await app.api.post(`/stories/${sid}/chapters/reorder`, { order }); await reloadStory(); }
    function swap(a, b) {
      const list = a.parentId ? kids(a.parentId) : tops(), next = [];
      // rebuild: swap positions of a and b among their siblings
      const sib = list.map((x) => x.id); const ia = sib.indexOf(a.id), ib = sib.indexOf(b.id); [sib[ia], sib[ib]] = [sib[ib], sib[ia]];
      if (a.parentId) { for (const t of tops()) { next.push({ id: t.id, parentId: null }); const ks = t.id === a.parentId ? sib.map((id) => chapters.find((c) => c.id === id)) : kids(t.id); ks.forEach((k) => next.push({ id: k.id, parentId: t.id })); } }
      else for (const id of sib) { next.push({ id, parentId: null }); kids(id).forEach((k) => next.push({ id: k.id, parentId: id })); }
      return applyOrder(next);
    }
    function moveBefore(dragId, target) {
      const order = moveCard(flat(), dragId, target.id);
      if (order) applyOrder(order).catch(e => toast(e.message, 'error'));
    }
    function indent(c) { const t = tops(), i = t.findIndex((x) => x.id === c.id); const parent = t[i - 1]; const next = []; for (const x of t) { if (x.id === c.id) continue; next.push({ id: x.id, parentId: null }); kids(x.id).forEach((k) => next.push({ id: k.id, parentId: x.id })); if (x.id === parent?.id) next.push({ id: c.id, parentId: parent.id }); } applyOrder(next); }
    function outdent(c) { const next = []; for (const x of tops()) { next.push({ id: x.id, parentId: null }); kids(x.id).filter((k) => k.id !== c.id).forEach((k) => next.push({ id: k.id, parentId: x.id })); if (x.id === c.parentId) next.push({ id: c.id, parentId: null }); } applyOrder(next); }
    async function removeChapter(c) {
      const n = kids(c.id).length;
      if (!(await confirmDialog({ title: `Delete “${c.title}”?`, danger: true, confirmLabel: 'Delete', message: `This permanently deletes the text${n ? ` and its ${n} ${subWord.toLowerCase()}${n > 1 ? 's' : ''}` : ''}, including version history.` }))) return;
      if (c.id === S.cid || kids(c.id).some((k) => k.id === S.cid)) { S.doc?.clearDraft(); await closeChapter(true); }
      await app.api.del(`/chapters/${c.id}`); await reloadStory();
      if (!S.cid && chapters.length) openChapter(flat()[0].id);
    }
    async function addChapter(kind) {
      let parentId = null, title;
      if (kind === 'child') {
        const cur = chapters.find((c) => c.id === S.cid);
        parentId = cur ? (cur.parentId || cur.id) : tops().at(-1)?.id;
        if (!parentId) return addChapter(null);
        const n = kids(parentId).length + 1; title = `${subWord} ${n}`;
      } else title = `${topWord} ${tops().length + 1}`;
      const r = await app.api.post(`/stories/${sid}/chapters`, { title, parentId });
      await reloadStory(); openChapter(r.id);
    }
    async function reloadStory() { const d = await app.api.get(`/stories/${sid}`); story = d.story; chapters = d.chapters; drawOutline(); drawHeaderStats(); }
    async function editDetails() {
      const v = await formDialog({ title: 'Story details', fields: storyFields(story), submitLabel: 'Save' });
      if (!v) return;
      try {
        await S.doc?.flush();
        if (S.doc?.isDirty()) return;
        const current = S.cid;
        const flatten = v.type === 'novel' && chapters.some(c => c.parentId);
        if (flatten && !await confirmDialog({ title: 'Switch to chapters only?', message: 'Every section, including each volume or act introduction, becomes a separate chapter in reading order. All text and history are kept.', confirmLabel: 'Switch' })) return;
        await app.api.patch(`/stories/${sid}`, { ...v, flatten, ...kindData(v.type), wordGoal: v.wordGoal || null });
        await reloadStory();
        ({ top: topWord, child: subWord } = structure(story));
        app.setTabTitle(tab, story.title);
        drawOutline();
        if (current) { await closeChapter(true); await openChapter(current); }
        else if (flat().length) await openChapter(flat()[0].id);
      } catch (e) { toast(e.message, 'error'); }
    }

    async function openBoard() {
      if (S.switching || S.board) return;
      S.switching = true;
      const previous = S.cid;
      try {
        await S.doc?.flush();
        if (S.doc?.isDirty() || S.doc?.status() === 'failed') throw Error('Save this chapter before planning.');
        await reloadStory();
        if (S.destroyed || S.cid !== previous || S.doc?.isDirty()) return;
        refreshSoon.cancel();
        await closeChapter(true);
        const root = h('section', { class: 'story-plan', 'aria-label': 'Story planning board' });
        S.board = root;
        el.classList.add('planning');
        el.append(root);
        storyBoard({
          root, app, story, rows: flat(), statuses: STATUS,
          reload: async () => { await reloadStory(); return flat(); },
          write: async (id) => {
            const target = id || flat().find(c => c.id === previous)?.id || flat()[0]?.id;
            try {
              if (target) await openChapter(target);
              root.remove();
              S.board = null;
              el.classList.remove('planning');
            } catch (e) { S.cid = null; toast(e.message, 'error'); }
          },
        });
      } catch (e) { toast(e.message, 'error'); }
      finally { S.switching = false; }
    }

    /* ----- chapter editor ----- */
    async function closeChapter(skipFlush = false) {
      if (!S.doc) return;
      if (!skipFlush) { try { await S.doc.flush(); } catch { /* conflict banner stays visible */ } }
      S.doc.destroy(); S.doc = null; S.aiPanel?.destroy(); S.aiPanel = null; S.cid = null;
    }
    async function openChapter(cid) {
      if (cid === S.cid) return;
      if (S.doc && S.doc.status() === 'failed') { toast('Fix the save problem on this chapter before switching.', 'error'); return; }
      await closeChapter();
      S.cid = cid; tab.params.chapterId = cid;
      const data = await app.api.get(`/chapters/${cid}`);
      const meta = chapters.find((c) => c.id === cid);
      const titleIn = S.titleIn = h('input', { class: 'title-input', type: 'text', value: data.chapter.title, maxLength: 300, 'aria-label': 'Chapter title' });
      if (single()) {
        titleIn.readOnly = true;
        titleIn.setAttribute('aria-label', 'Story title');
        titleIn.title = 'Edit story details';
        titleIn.onclick = editDetails;
      }
      let metaDirty = false;
      const doc = S.doc = createDocEditor({
        app, draftKey: `mythos:draft:${app.world.id}:ch:${cid}`, markdown: data.document.markdown, version: data.document.version,
        links: new Map(data.links.map((l) => [l.id, l])), scriptTools: isScript(), defaultMode: 'rich',
        saveDocument: (markdown, baseVersion) => app.api.put(`/chapters/${cid}/document`, { markdown, baseVersion }),
        loadRemote: async () => { const d = await app.api.get(`/chapters/${cid}`); return { markdown: d.document.markdown, version: d.document.version, links: d.links }; },
        saveExtra: async () => { if (!metaDirty) return; const t = titleIn.value.trim(); if (!t) throw new Error('A title is required.'); await app.api.patch(`/chapters/${cid}`, { title: t }); meta.title = t; metaDirty = false; },
        onDirty: (d) => { S.dirty = d; app.setDirty(tab, d); if (!d) refreshSoon(); },
        draftExtra: () => ({ title: titleIn.value }), draftDiffers: (x) => !!x && x.title !== meta.title,
        onDraftRestore: (x) => { if (x?.title) { titleIn.value = x.title; metaDirty = true; } },
        onLinksChanged: () => refreshSoon(),
      });
      titleIn.addEventListener('input', () => { metaDirty = true; doc.touch(); });
      titleIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doc.focus(); } });
      const statusSel = h('select', { 'aria-label': 'Status', onchange: async (e) => { await app.api.patch(`/chapters/${cid}`, { status: e.target.value }); meta.status = e.target.value; drawOutline(); } }, Object.entries(STATUS).map(([k, v]) => h('option', { value: k, selected: k === meta.status }, v.label)));
      clear(centre).append(h('div', { class: 'editor-wrap' },
        h('div', { class: 'editor-head' }, titleIn, h('div', { class: 'row spread', style: { marginTop: '8px' } }, doc.modeBar, h('div', { class: 'row' }, doc.words, statusSel))),
        doc.el));
      drawOutline(); drawSide();
    }
    const refreshSoon = debounce(async () => { if (S.destroyed) return; await reloadStory(); drawSide(true); }, 800);

    /* ----- header / actions bar ----- */
    const drawHeaderStats = () => {};
    const actions = h('div', { class: 'row', style: { padding: '8px 12px', borderBottom: '1px solid var(--border)', gap: '6px', flexWrap: 'wrap' } },
      h('button', { class: 'btn', onclick: async () => { try { const m = await import('./exportUi.js'); m.openStoryExportDialog({ app, story, chapters: flat() }); } catch (e) { toast(`Export is not available: ${e.message}`, 'error'); } } }, '⬇ Export…'),
      h('button', { class: 'btn', onclick: async () => {
        if (!S.cid) return toast('Open a chapter first.', 'info');
        try { await S.doc.flush(); const m = await import('./parts/history.js'); const c = chapters.find((x) => x.id === S.cid); m.openHistoryDialog({ app, ownerType: 'chapter', ownerId: S.cid, title: c.title, onRestored: async (r) => { const d = await app.api.get(`/chapters/${S.cid}`); S.doc.setMarkdown(d.document.markdown, d.document.version); refreshSoon(); } }); } catch (e) { toast(`History is not available: ${e.message}`, 'error'); }
      } }, '🕘 History…'),
      h('button', { class: 'btn', onclick: editDetails }, '⚙ Details'));

    /* ----- side panel: entries used / AI ----- */
    const tabs = h('div', { class: 'row', style: { padding: '8px 10px', gap: '6px' } });
    const sideBody = h('div', { class: 'story-side-body' });
    side.append(panelToggle(side, 'story-side', 'right'), actions, tabs, sideBody);
    function drawSide(refreshOnly = false) {
      clear(tabs).append(...[['entries', '🔗 Entries used'], ['ai', '✨ AI assistant']].map(([k, l]) => h('button', { class: `btn ${S.side === k ? 'active' : ''}`, 'aria-pressed': String(S.side === k), onclick: () => { S.side = k; drawSide(); } }, l)));
      if (S.side === 'ai') {
        sideBody.classList.add('ai-drawer-body');
        if (!S.cid || !S.doc) { clear(sideBody).append(h('div', { class: 'muted', style: { padding: '12px' } }, 'Open a chapter to use the AI assistant.')); return; }
        if (S.aiPanel && S.aiPanel.cid === S.cid) { if (!sideBody.contains(S.aiPanel.el)) clear(sideBody).append(S.aiPanel.el); return; }
        S.aiPanel?.destroy();
        const c = chapters.find((x) => x.id === S.cid);
        const p = mountAiPanel({ app, editor: S.doc, ownerKind: 'chapter', ownerId: S.cid, title: () => S.titleIn?.value || c.title, getExtraContext: () => (story.synopsis ? `Story: ${story.title} (${TYPE_LABEL[story.type]}). Synopsis: ${story.synopsis}` : `Story: ${story.title} (${TYPE_LABEL[story.type]}).`), onClose: () => { S.side = 'entries'; drawSide(); } });
        p.cid = S.cid; S.aiPanel = p; clear(sideBody).append(p.el);
        return;
      }
      sideBody.classList.remove('ai-drawer-body');
      drawEntries(refreshOnly);
    }
    let scopeAll = false;
    async function drawEntries() {
      const q = scopeAll || !S.cid ? '' : `?chapterId=${S.cid}`;
      const { items } = await app.api.get(`/stories/${sid}/entries${q}`);
      if (S.destroyed || S.side !== 'entries') return;
      const picker = entryPicker({ app, value: null, placeholder: 'Link an entry into the text…', onSelect: (it) => { if (!it || !S.doc) return; S.doc.links().set(it.id, { id: it.id, title: it.title, type: it.type, exists: true }); S.doc.insertAtCursor(linkMarkup(it.title, it.id)); refreshSoon(); } });
      clear(sideBody).append(h('div', { style: { padding: '10px' } },
        h('label', { class: 'field' }, h('span', {}, 'Insert a link to an entry'), picker),
        h('div', { class: 'row', style: { margin: '10px 0 6px' } }, h('strong', { class: 'grow' }, single() || scopeAll ? 'Entries used in this story' : 'Entries used in this section'),
          !single() && h('button', { class: 'btn ghost', onclick: () => { scopeAll = !scopeAll; drawEntries(); } }, scopeAll ? 'This section' : 'Whole story')),
        items.length ? h('div', { class: 'stack', style: { gap: '2px' } }, items.map((it) => h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openEntry(it.id, { newTab: true }); } }, `${it.icon} ${it.title}`, h('span', { class: 'muted' }, scopeAll && !single() ? `  ·  ${it.chapters} section${it.chapters > 1 ? 's' : ''}` : ''))))
          : h('div', { class: 'muted' }, 'Nothing linked yet. Type [[ in the text to link characters, places and more.')));
    }

    // keep inline link titles fresh when entries are renamed or deleted elsewhere
    const onUpd = (ev) => { const d = ev.detail || {}; if (d.id && d.title) S.doc?.refreshLinkTitle(d.id, d.title); };
    const onDel = (ev) => { const d = ev.detail?.id; if (d) { S.doc?.markLinkBroken(d); refreshSoon(); } };
    app.bus.addEventListener('entry:updated', onUpd); app.bus.addEventListener('entry:deleted', onDel);

    drawOutline(); drawSide();
    const first = (S.cid && chapters.find((c) => c.id === S.cid)) ? S.cid : (flat().find((c) => !kids(c.id).length) || flat()[0])?.id;
    S.cid = null;
    if (first) await openChapter(first); else clear(centre).append(emptyState('✍️', 'No chapters yet', null, h('button', { class: 'btn primary', onclick: () => addChapter(null) }, `＋ Add a ${topWord.toLowerCase()}`)));

    return {
      isDirty: () => !!S.doc?.isDirty(), status: () => S.doc?.status() || 'saved',
      async flush() { await S.doc?.flush(); },
      undo: () => S.doc?.undo(), redo: () => S.doc?.redo(),
      unmount() { S.destroyed = true; S.doc?.destroy(); S.aiPanel?.destroy(); app.bus.removeEventListener('entry:updated', onUpd); app.bus.removeEventListener('entry:deleted', onDel); },
    };
  },
});

/* ---------------------------------------------------------------- entry inspector: "Appears in stories" */
import { registerInspectorSection } from '../registry.js';
registerInspectorSection({
  id: 'stories', appliesTo: () => true,
  async render(entry, app) {
    const { items } = await app.api.get(`/entries/${entry.id}/stories`);
    if (!items.length) return null;
    const byStory = new Map();
    for (const i of items) { if (!byStory.has(i.storyId)) byStory.set(i.storyId, { title: i.storyTitle, chapters: [] }); byStory.get(i.storyId).chapters.push(i); }
    return h('section', { class: 'insp-section' }, h('h4', {}, 'Appears in stories'),
      ...[...byStory].map(([storyId, s]) => h('div', { style: { marginBottom: '6px' } },
        h('a', { href: '#', onclick: (e) => { e.preventDefault(); app.openTab('story', { id: storyId }, { title: s.title }); } }, `📖 ${s.title}`),
        h('div', { class: 'stack', style: { gap: '1px', paddingLeft: '14px' } }, s.chapters.map((c) => h('a', { href: '#', class: 'muted', onclick: (e) => { e.preventDefault(); app.openTab('story', { id: storyId, chapterId: c.chapterId }, { title: s.title }); } }, c.chapterTitle))))));
  },
});
