import { newId, nowIso } from '../core/ids.js';
import { badRequest, notFound, conflict, requireString } from '../core/errors.js';
import { placeholders } from '../core/sqlite.js';
import { makeDocumentJson, parseDocumentJson, extractLinkIds, refreshLinkTitles } from '../domain/document.js';
import { summaries } from '../infrastructure/entryQueries.js';
import { recordVersion, deleteVersions, wordCount } from '../infrastructure/versions.js';

export const name = 'stories';
const MAX_DOC = 5 * 1024 * 1024;
const TYPES = ['story', 'novel', 'script'], STATUSES = ['draft', 'revised', 'final'];

const titleMapFor = (db, md) => new Map([...summaries(db, extractLinkIds(md))].filter(([, v]) => v.exists).map(([k, v]) => [k, v.title]));

function requireStory(db, id) { const s = db.get('SELECT * FROM Stories WHERE StoryId = ?', id); if (!s) throw notFound('Story'); return s; }
function requireChapter(db, id) { const c = db.get('SELECT * FROM StoryChapters WHERE ChapterId = ?', id); if (!c) throw notFound('Chapter'); return c; }

const storyOut = (s, extra = {}) => ({ id: s.StoryId, title: s.Title, type: s.StoryType, volumes: !!s.UseVolumes, synopsis: s.Synopsis, author: s.Author, wordGoal: s.WordGoal, coverAssetId: s.CoverAssetId, createdAt: s.CreatedAt, updatedAt: s.UpdatedAt, ...extra });
const chapterOut = (c) => ({ id: c.ChapterId, storyId: c.StoryId, parentId: c.ParentChapterId, title: c.Title, order: c.SortOrder, status: c.Status, notes: c.Notes, plan: JSON.parse(c.PlanJson), wordCount: c.WordCount, updatedAt: c.UpdatedAt });

function parsePlan(input) {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw badRequest('Invalid plan');
  const plan = {};
  for (const key of ['pov', 'location', 'date', 'threads', 'objective', 'conflict', 'outcome']) {
    if (key in input) {
      const value = requireString(input[key], key, { max: 3000, allowEmpty: true });
      if (value) plan[key] = value;
    }
  }
  if (input.day != null) {
    if (!Number.isSafeInteger(input.day)) throw badRequest('Story day must be a whole number');
    plan.day = input.day;
  }
  return JSON.stringify(plan);
}

function totals(db, sid) { return db.get('SELECT COUNT(*) AS chapters, COALESCE(SUM(WordCount),0) AS words FROM StoryChapters WHERE StoryId = ?', sid); }

/** Replace the entry links of a chapter (drives "appears in stories" and the entries-used panel). */
function syncChapterLinks(db, chapterId, md) {
  db.run('DELETE FROM StoryEntryLinks WHERE ChapterId = ?', chapterId);
  for (const t of extractLinkIds(md)) if (db.get('SELECT 1 FROM Entries WHERE EntryId = ?', t)) db.run('INSERT OR IGNORE INTO StoryEntryLinks (ChapterId, EntryId) VALUES (?,?)', chapterId, t);
}

/** Save a chapter's text with optimistic concurrency, history snapshot and link sync. Shared with the history/restore module. */
export function saveChapterDocument(db, chapterId, markdown, { baseVersion = null, source = 'autosave' } = {}) {
  if (typeof markdown !== 'string') throw badRequest('markdown must be text');
  if (markdown.length > MAX_DOC) throw badRequest('This chapter is too large to save (limit 5 MB of text)');
  return db.tx(() => {
    const cur = requireChapter(db, chapterId);
    if (baseVersion != null && cur.DocumentVersion !== baseVersion) throw conflict('This chapter was changed somewhere else since you opened it.', { currentVersion: cur.DocumentVersion });
    const md = refreshLinkTitles(markdown, titleMapFor(db, markdown));
    if (cur.MarkdownCache === md) return { version: cur.DocumentVersion, markdown: md, changed: false };
    const now = nowIso(), version = cur.DocumentVersion + 1, words = wordCount(md);
    if (cur.MarkdownCache && !db.get("SELECT 1 FROM DocumentVersions WHERE OwnerType='chapter' AND OwnerId=?", chapterId)) recordVersion(db, { ownerType: 'chapter', ownerId: chapterId, title: cur.Title, markdown: cur.MarkdownCache, source: 'manual', label: 'Before history started' });
    db.run('UPDATE StoryChapters SET DocumentJson=?, MarkdownCache=?, DocumentVersion=?, WordCount=?, UpdatedAt=? WHERE ChapterId=?', makeDocumentJson(md), md, version, words, now, chapterId);
    db.run('UPDATE Stories SET UpdatedAt = ? WHERE StoryId = ?', now, cur.StoryId);
    recordVersion(db, { ownerType: 'chapter', ownerId: chapterId, title: cur.Title, markdown: md, source: source === 'restore' ? 'autosave' : source });
    syncChapterLinks(db, chapterId, md);
    return { version, markdown: md, changed: true, wordCount: words };
  });
}

function loadChapter(db, id) {
  const c = requireChapter(db, id);
  let md = parseDocumentJson(c.DocumentJson) || c.MarkdownCache || '';
  md = refreshLinkTitles(md, titleMapFor(db, md));
  return { chapter: chapterOut(c), document: { markdown: md, version: c.DocumentVersion }, links: [...summaries(db, extractLinkIds(md)).values()] };
}

function deleteChapterTree(db, id) {
  for (const ch of db.all('SELECT ChapterId FROM StoryChapters WHERE ParentChapterId = ?', id)) deleteChapterTree(db, ch.ChapterId);
  deleteVersions(db, 'chapter', id);
  db.run('DELETE FROM StoryChapters WHERE ChapterId = ?', id);
}

export function addChapter(db, sid, parentId, title) {
  const story = requireStory(db, sid);
  if (story.StoryType === 'story' && (parentId || db.get('SELECT 1 FROM StoryChapters WHERE StoryId=?', sid))) throw badRequest('A short story has one document');
  if (parentId && story.StoryType === 'novel' && !story.UseVolumes) throw badRequest('Choose volumes to nest chapters');
  if (parentId) { const par = requireChapter(db, parentId); if (par.StoryId !== sid || par.ParentChapterId) throw badRequest('Choose a top-level parent from this manuscript'); }
  const id = newId(), now = nowIso();
  const order = (db.value('SELECT MAX(SortOrder) FROM StoryChapters WHERE StoryId = ? AND ParentChapterId IS ?', sid, parentId ?? null) ?? -1) + 1;
  db.run('INSERT INTO StoryChapters (ChapterId, StoryId, ParentChapterId, Title, SortOrder, DocumentJson, MarkdownCache, CreatedAt, UpdatedAt) VALUES (?,?,?,?,?,?,?,?,?)', id, sid, parentId ?? null, title, order, makeDocumentJson(''), '', now, now);
  return id;
}

export function register(router) {
  const base = '/api/worlds/:wid';

  router.get(`${base}/stories`, (ctx) => ({
    items: ctx.db.all('SELECT * FROM Stories ORDER BY UpdatedAt DESC').map((s) => storyOut(s, totals(ctx.db, s.StoryId))),
  }));
  router.post(`${base}/stories`, (ctx) => {
    const b = ctx.body, db = ctx.db, id = newId(), now = nowIso();
    const type = b.type || b.storyType || 'story';
    if (!TYPES.includes(type)) throw badRequest('Unknown story type');
    const goal = b.wordGoal ? Number(b.wordGoal) : null;
    if (goal != null && !(goal > 0)) throw badRequest('Word goal must be a positive number');
    db.tx(() => {
      db.run('INSERT INTO Stories (StoryId, Title, StoryType, Synopsis, Author, WordGoal, CreatedAt, UpdatedAt) VALUES (?,?,?,?,?,?,?,?)', id, requireString(b.title, 'Title', { max: 300 }), type, b.synopsis || '', b.author || '', goal, now, now);
      const volumes = type === 'novel' && b.volumes === true;
      if (volumes) db.run('UPDATE Stories SET UseVolumes=1 WHERE StoryId=?', id);
      if (type === 'story') addChapter(db, id, null, b.title.trim());
      else if (b.firstChapter !== false) {
        const first = addChapter(db, id, null, volumes ? 'Volume 1' : type === 'script' ? 'Act 1' : 'Chapter 1');
        if (volumes) addChapter(db, id, first, 'Chapter 1');
      }
    });
    return { id };
  });
  router.get(`${base}/stories/:sid`, (ctx) => {
    const s = requireStory(ctx.db, ctx.params.sid);
    const chapters = ctx.db.all('SELECT * FROM StoryChapters WHERE StoryId = ? ORDER BY SortOrder, CreatedAt', s.StoryId).map(chapterOut);
    return { story: storyOut(s, totals(ctx.db, s.StoryId)), chapters };
  });
  router.patch(`${base}/stories/:sid`, (ctx) => {
    const db = ctx.db, s = requireStory(db, ctx.params.sid), b = ctx.body, sets = [], p = [];
    if ('title' in b) { sets.push('Title=?'); p.push(requireString(b.title, 'Title', { max: 300 })); }
    if ('synopsis' in b) { sets.push('Synopsis=?'); p.push(String(b.synopsis ?? '')); }
    if ('author' in b) { sets.push('Author=?'); p.push(String(b.author ?? '')); }
    const type = b.type ?? s.StoryType;
    if (!TYPES.includes(type)) throw badRequest('Unknown story type');
    const nested = db.get('SELECT 1 FROM StoryChapters WHERE StoryId=? AND ParentChapterId IS NOT NULL', s.StoryId);
    const volumes = type === 'novel' && (b.volumes ?? (s.UseVolumes || !!nested));
    if (type === 'story' && totals(db, s.StoryId).chapters !== 1) throw badRequest('Only a single document can become a short story');
    if (type === 'novel' && !volumes && nested && !b.flatten) throw badRequest('Confirm flattening the manuscript first');
    sets.push('StoryType=?', 'UseVolumes=?'); p.push(type, volumes ? 1 : 0);
    if ('wordGoal' in b) { const g = b.wordGoal ? Number(b.wordGoal) : null; if (g != null && !(g > 0)) throw badRequest('Word goal must be a positive number'); sets.push('WordGoal=?'); p.push(g); }
    if ('coverAssetId' in b) { if (b.coverAssetId && !db.get('SELECT 1 FROM Assets WHERE AssetId=?', b.coverAssetId)) throw notFound('Asset'); sets.push('CoverAssetId=?'); p.push(b.coverAssetId || null); }
    db.tx(() => {
      db.run(`UPDATE Stories SET ${sets.join(',')}, UpdatedAt=? WHERE StoryId=?`, ...p, nowIso(), s.StoryId);
      if (type === 'story') db.run('UPDATE StoryChapters SET Title=? WHERE StoryId=?', b.title?.trim() || s.Title, s.StoryId);
      if (type === 'novel' && !volumes && nested) {
        const rows = db.all('SELECT ChapterId, ParentChapterId FROM StoryChapters WHERE StoryId=? ORDER BY SortOrder, CreatedAt, rowid', s.StoryId);
        const ordered = rows.filter(r => !r.ParentChapterId).flatMap(p => [p, ...rows.filter(r => r.ParentChapterId === p.ChapterId)]);
        ordered.forEach((r, i) => db.run('UPDATE StoryChapters SET ParentChapterId=NULL, SortOrder=? WHERE ChapterId=?', i, r.ChapterId));
      }
      if (volumes && !s.UseVolumes && !nested) {
        const volume = addChapter(db, s.StoryId, null, 'Volume 1');
        db.run('UPDATE StoryChapters SET ParentChapterId=? WHERE StoryId=? AND ChapterId<>?', volume, s.StoryId, volume);
      }
    });
    return { story: storyOut(requireStory(db, s.StoryId), totals(db, s.StoryId)) };
  });
  router.delete(`${base}/stories/:sid`, (ctx) => {
    const db = ctx.db, s = requireStory(db, ctx.params.sid);
    db.tx(() => {
      for (const c of db.all('SELECT ChapterId FROM StoryChapters WHERE StoryId = ?', s.StoryId)) deleteVersions(db, 'chapter', c.ChapterId);
      db.run('DELETE FROM Stories WHERE StoryId = ?', s.StoryId);
    });
    return { deleted: true };
  });

  router.post(`${base}/stories/:sid/chapters`, (ctx) => {
    const db = ctx.db, s = requireStory(db, ctx.params.sid), b = ctx.body;
    const title = requireString(b.title ?? 'Untitled', 'Title', { max: 300 });
    return { id: db.tx(() => addChapter(db, s.StoryId, b.parentId || null, title)) };
  });
  // body: { order: [{ id, parentId }] } — complete new arrangement of the story's chapters
  router.post(`${base}/stories/:sid/chapters/reorder`, (ctx) => {
    const db = ctx.db, s = requireStory(db, ctx.params.sid), list = ctx.body.order;
    if (!Array.isArray(list)) throw badRequest('order must be a list');
    if (s.StoryType === 'story') throw badRequest('A short story has one document');
    if (s.StoryType === 'novel' && !s.UseVolumes && list.some(x => x?.parentId)) throw badRequest('Chapters cannot be nested without volumes');
    const known = new Map(db.all('SELECT ChapterId, ParentChapterId FROM StoryChapters WHERE StoryId = ?', s.StoryId).map((c) => [c.ChapterId, c]));
    if (list.some(x => !x?.id)) throw badRequest('Invalid chapter order');
    const parents = new Map(list.map((x) => [x.id, x.parentId || null]));
    if (parents.size !== list.length || parents.size !== known.size) throw badRequest('Include every chapter and scene exactly once');
    for (const x of list) {
      if (!known.has(x.id)) throw notFound('Chapter');
      if (x.parentId && (!known.has(x.parentId) || parents.get(x.parentId))) throw badRequest('Choose a top-level parent from this manuscript');
      if (x.parentId === x.id) throw badRequest('A chapter cannot contain itself');
    }
    const counters = new Map();
    db.tx(() => {
      for (const x of list) { const k = x.parentId || ''; const n = counters.get(k) ?? 0; counters.set(k, n + 1); db.run('UPDATE StoryChapters SET ParentChapterId=?, SortOrder=? WHERE ChapterId=?', x.parentId || null, n, x.id); }
      db.run('UPDATE Stories SET UpdatedAt=? WHERE StoryId=?', nowIso(), s.StoryId);
    });
    return { ok: true };
  });
  router.get(`${base}/chapters/:cid`, (ctx) => loadChapter(ctx.db, ctx.params.cid));
  router.put(`${base}/chapters/:cid/document`, (ctx) => saveChapterDocument(ctx.db, ctx.params.cid, ctx.body.markdown, { baseVersion: ctx.body.baseVersion }));
  router.patch(`${base}/chapters/:cid`, (ctx) => {
    const db = ctx.db, c = requireChapter(db, ctx.params.cid), b = ctx.body, sets = [], p = [];
    if ('title' in b) { sets.push('Title=?'); p.push(requireString(b.title, 'Title', { max: 300 })); }
    if ('status' in b) { if (!STATUSES.includes(b.status)) throw badRequest('Invalid status'); sets.push('Status=?'); p.push(b.status); }
    if ('notes' in b) { sets.push('Notes=?'); p.push(String(b.notes ?? '')); }
    if ('title' in b && requireStory(db, c.StoryId).StoryType === 'story') throw badRequest('Rename the short story in story details');
    if ('plan' in b) { sets.push('PlanJson=?'); p.push(parsePlan(b.plan)); }
    if (sets.length) db.run(`UPDATE StoryChapters SET ${sets.join(',')}, UpdatedAt=? WHERE ChapterId=?`, ...p, nowIso(), c.ChapterId);
    return { chapter: chapterOut(requireChapter(db, c.ChapterId)) };
  });
  router.delete(`${base}/chapters/:cid`, (ctx) => {
    const db = ctx.db, c = requireChapter(db, ctx.params.cid);
    if (requireStory(db, c.StoryId).StoryType === 'story') throw badRequest('Delete the whole short story instead');
    db.tx(() => { deleteChapterTree(db, c.ChapterId); db.run('UPDATE Stories SET UpdatedAt=? WHERE StoryId=?', nowIso(), c.StoryId); });
    return { deleted: true };
  });

  // entries used in a story (optionally one chapter), with counts
  router.get(`${base}/stories/:sid/entries`, (ctx) => {
    const db = ctx.db; requireStory(db, ctx.params.sid);
    const rows = db.all(`SELECT l.EntryId, COUNT(*) AS chapters FROM StoryEntryLinks l JOIN StoryChapters c ON c.ChapterId = l.ChapterId WHERE c.StoryId = ? ${ctx.query.chapterId ? 'AND c.ChapterId = ?' : ''} GROUP BY l.EntryId`, ...[ctx.params.sid, ...(ctx.query.chapterId ? [ctx.query.chapterId] : [])]);
    const sums = summaries(db, rows.map((r) => r.EntryId));
    return { items: rows.map((r) => ({ ...sums.get(r.EntryId), chapters: r.chapters })).filter((x) => x.id).sort((a, b) => a.title.localeCompare(b.title)) };
  });
  // "Appears in stories" for an entry
  router.get(`${base}/entries/:id/stories`, (ctx) => ({
    items: ctx.db.all(`SELECT s.StoryId AS storyId, s.Title AS storyTitle, c.ChapterId AS chapterId, c.Title AS chapterTitle FROM StoryEntryLinks l JOIN StoryChapters c ON c.ChapterId = l.ChapterId JOIN Stories s ON s.StoryId = c.StoryId WHERE l.EntryId = ? ORDER BY s.Title, c.SortOrder`, ctx.params.id),
  }));
}
