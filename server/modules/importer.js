import { singleDocument } from '../domain/manuscript.js';
import { newId, nowIso } from '../core/ids.js';
import { badRequest, requireString } from '../core/errors.js';
import { parseSource, SUPPORTED } from '../infrastructure/importers.js';
import { createEntry, saveEntryDocument } from './entries.js';
import { addChapter, saveChapterDocument } from './stories.js';
import { categoryAllowsType } from '../infrastructure/taxonomy.js';

export const name = 'importer';
const MAX_ITEMS = 5000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const norm = (s) => String(s).trim().toLowerCase();

/** [[Title]], [[Title|shown text]], [[Title#Heading]] -> Mythos links [[Title|entry-id]] when Title matches a known entry. */
export function relink(markdown, lookup) {
  let unresolved = 0;
  const out = markdown.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (full, target, alias) => {
    if (alias && UUID.test(alias.trim())) return full; // already a Mythos link
    const hit = lookup.get(norm(target));
    if (!hit) { unresolved++; return full; }
    return `[[${hit.title}|${hit.id}]]`;
  });
  return { markdown: out, unresolved };
}

export function register(router) {
  const base = '/api/worlds/:wid/import';

  // Parse one uploaded file (raw request body) or pasted text (JSON {text}) into preview items. Nothing is saved.
  router.post(`${base}/parse`, (ctx) => {
    const q = ctx.query, db = ctx.db;
    let opts = {};
    try { opts = { split: ['none', 'h1', 'h2', 'h3', 'h1h2', 'h2h3'].includes(q.split) ? q.split : 'none', mapping: q.mapping ? JSON.parse(q.mapping) : null, title: q.title }; } catch { throw badRequest('Bad column mapping'); }
    let file;
    if (ctx.raw && ctx.raw.length) file = { name: requireString(q.name || '', 'File name', { max: 300 }), buffer: ctx.raw };
    else if (typeof ctx.body?.text === 'string' && ctx.body.text.trim()) file = { name: 'pasted', text: ctx.body.text };
    else throw badRequest('Nothing to import: choose a file or paste some text');
    const parsed = parseSource(file, opts);
    if (parsed.items.length > MAX_ITEMS) throw badRequest(`That would create more than ${MAX_ITEMS} items`);
    // category hints -> existing categories (by name), and which titles already exist
    const cats = db.all('SELECT CategoryId, Name FROM Categories');
    const existing = new Map(db.all('SELECT EntryId, Title FROM Entries').map((e) => [norm(e.Title), e.EntryId]));
    const seen = new Set();
    const items = parsed.items.map((it) => {
      const cat = it.category ? cats.find((c) => norm(c.Name) === norm(it.category)) : null;
      const k = norm(it.title), dup = existing.has(k) || seen.has(k); seen.add(k);
      return { ...it, title: it.title.slice(0, 300), categoryId: cat?.CategoryId ?? null, duplicate: dup };
    });
    return { items, table: parsed.table, notes: parsed.notes, supported: SUPPORTED };
  });

  /**
   * Save the reviewed items. body: { mode: 'entries'|'story', items:[{title, markdown, type, categoryId, tags}], defaultType,
   * onDuplicate: 'skip'|'rename'|'add', story: {title, type, author} }.
   */
  router.post(`${base}/commit`, (ctx) => {
    const db = ctx.db, b = ctx.body;
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) throw badRequest('There is nothing selected to import');
    if (items.length > MAX_ITEMS) throw badRequest(`Import at most ${MAX_ITEMS} items at a time`);
    const existing = new Map(db.all('SELECT EntryId AS id, Title AS title FROM Entries').map((e) => [norm(e.title), { id: e.id, title: e.title }]));
    const unresolvedTotal = { n: 0 };

    if (b.mode === 'story') {
      const st = b.story || {};
      const type = ['story', 'novel', 'script'].includes(st.type) ? st.type : 'novel';
      const sid = newId(), now = nowIso();
      let parentId = null, chapters = 0, scenes = 0;
      db.tx(() => {
        db.run('INSERT INTO Stories (StoryId, Title, StoryType, Synopsis, Author, WordGoal, CreatedAt, UpdatedAt) VALUES (?,?,?,?,?,?,?,?)', sid, requireString(st.title, 'Story title', { max: 300 }), type, st.synopsis || '', st.author || '', null, now, now);
        const volumes = type === 'novel' && (st.volumes ?? items.some(it => it.scene));
        if (volumes) db.run('UPDATE Stories SET UseVolumes=1 WHERE StoryId=?', sid);
        const sections = type === 'story' ? [{ title: st.title, markdown: singleDocument(items) }] : items;
        sections.forEach((it) => {
          const scene = it.scene === true;
          if (scene && !parentId) throw badRequest('A nested section needs a preceding volume or act');
          if (scene) scenes++;
          else chapters++;
          const fallback = scene ? `${volumes ? 'Chapter' : 'Scene'} ${scenes}` : `${volumes ? 'Volume' : type === 'script' ? 'Act' : 'Chapter'} ${chapters}`;
          const cid = addChapter(db, sid, scene ? parentId : null, String(it.title || '').trim().slice(0, 300) || fallback);
          if (!scene) parentId = cid;
          const r = relink(String(it.markdown || ''), existing); unresolvedTotal.n += r.unresolved;
          saveChapterDocument(db, cid, r.markdown);
        });
      });
      return { mode: 'story', storyId: sid, chapters, scenes, unresolvedLinks: unresolvedTotal.n };
    }

    const defaultType = b.defaultType && db.get('SELECT 1 FROM EntryTypes WHERE TypeKey = ?', b.defaultType) ? b.defaultType : db.value('SELECT TypeKey FROM EntryTypes ORDER BY SortOrder LIMIT 1');
    const onDup = ['skip', 'rename', 'add'].includes(b.onDuplicate) ? b.onDuplicate : 'skip';
    const created = [], skipped = [], warnings = [];
    db.tx(() => {
      const taken = new Set(existing.keys());
      for (const it of items) {
        let title = String(it.title || '').trim().slice(0, 300);
        if (!title) { skipped.push({ title: '(untitled)', reason: 'no title' }); continue; }
        if (taken.has(norm(title)) && onDup !== 'add') {
          if (onDup === 'skip') { skipped.push({ title, reason: 'already exists' }); continue; }
          let n = 2; while (taken.has(norm(`${title} (${n})`))) n++; title = `${title} (${n})`;
        }
        const type = it.type && db.get('SELECT 1 FROM EntryTypes WHERE TypeKey = ?', it.type) ? it.type : defaultType;
        let categoryId = it.categoryId && db.get('SELECT 1 FROM Categories WHERE CategoryId = ?', it.categoryId) ? it.categoryId : null;
        if (categoryId && !categoryAllowsType(db, categoryId, type)) { warnings.push(`“${title}”: its category doesn’t fit the entry type, so it was left uncategorised`); categoryId = null; }
        const id = createEntry(db, { title, entryType: type, categoryId, tags: Array.isArray(it.tags) ? it.tags.slice(0, 30) : [], markdown: String(it.markdown || '') });
        taken.add(norm(title)); existing.set(norm(title), { id, title });
        created.push({ id, title });
      }
      // second pass: turn [[Wiki links]] between imported (and existing) entries into real Mythos links
      for (const c of created) {
        const md = db.get('SELECT MarkdownCache AS m FROM EntryDocuments WHERE EntryId = ?', c.id)?.m || '';
        if (!md.includes('[[')) continue;
        const r = relink(md, existing); unresolvedTotal.n += r.unresolved;
        if (r.markdown !== md) saveEntryDocument(db, c.id, r.markdown);
      }
    });
    return { mode: 'entries', created: created.length, skipped, warnings, unresolvedLinks: unresolvedTotal.n, first: created[0]?.id ?? null, ids: created.map((c) => c.id).slice(0, 200) };
  });
}
