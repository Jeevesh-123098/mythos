import { newId, nowIso } from '../core/ids.js';
import { badRequest, notFound, conflict, requireString } from '../core/errors.js';
import { placeholders } from '../core/sqlite.js';
import { makeDocumentJson, parseDocumentJson, extractLinkIds, extractAssetIds, refreshLinkTitles } from '../domain/document.js';
import { indexEntry, removeFromIndex } from '../infrastructure/search.js';
import { syncAssetRefs } from '../infrastructure/assets.js';
import { requireEntry, summaries } from '../infrastructure/entryQueries.js';
import { parseDefinition } from '../infrastructure/templates.js';
import { categoryProblem, categoryAndDescendants } from '../infrastructure/taxonomy.js';
import { recordVersion, deleteVersions } from '../infrastructure/versions.js';

const MAX_DOC = 5 * 1024 * 1024;

const SORTS = { title: 'e.Title COLLATE NOCASE', updated: 'e.UpdatedAt', created: 'e.CreatedAt', type: 'e.EntryType' };

export function listEntries(db, q = {}) {
  const where = [], p = [];
  if (q.type) { where.push('e.EntryType = ?'); p.push(q.type); }
  if (q.types) { const t = q.types.split(',').filter(Boolean); where.push(`e.EntryType IN (${placeholders(t.length)})`); p.push(...t); }
  if (q.group) { where.push("e.EntryType IN (SELECT TypeKey FROM EntryTypes WHERE NavGroup = ? AND TypeKey <> 'note')"); p.push(q.group); }
  if (q.categoryId === 'none') where.push('e.CategoryId IS NULL');
  else if (q.categoryId) { const ids = categoryAndDescendants(db, q.categoryId); where.push(`e.CategoryId IN (${ids.map(() => '?').join(',')})`); p.push(...ids); }
  if (q.folderId === 'none') where.push('e.FolderId IS NULL');
  else if (q.folderId) { where.push('e.FolderId = ?'); p.push(q.folderId); }
  if (q.tagId) { where.push('EXISTS (SELECT 1 FROM EntryTags et WHERE et.EntryId = e.EntryId AND et.TagId = ?)'); p.push(q.tagId); }
  if (q.q) { where.push("e.Title LIKE ? ESCAPE '\\'"); p.push(`%${String(q.q).replace(/[\\%_]/g, '\\$&')}%`); }
  if (q.favorite === '1') where.push('EXISTS (SELECT 1 FROM Favorites f WHERE f.EntryId = e.EntryId)');
  where.push(q.status === 'archived' ? "e.Status = 'archived'" : q.status === 'all' ? '1=1' : "e.Status = 'active'");
  const sort = SORTS[q.sort] || SORTS.title;
  const dir = q.order === 'desc' ? 'DESC' : 'ASC';
  const limit = Math.min(Number(q.limit) || 200, 1000), offset = Number(q.offset) || 0;
  const w = where.join(' AND ');
  const total = db.value(`SELECT COUNT(*) FROM Entries e WHERE ${w}`, ...p);
  const rows = db.all(
    `SELECT e.*, c.Name AS CategoryName, f.Name AS FolderName, t.Icon AS Icon, t.Label AS TypeLabel,
            EXISTS (SELECT 1 FROM Favorites fv WHERE fv.EntryId = e.EntryId) AS IsFavorite
     FROM Entries e LEFT JOIN Categories c ON c.CategoryId = e.CategoryId LEFT JOIN Folders f ON f.FolderId = e.FolderId JOIN EntryTypes t ON t.TypeKey = e.EntryType
     WHERE ${w} ORDER BY ${sort} ${dir}, e.Title COLLATE NOCASE LIMIT ? OFFSET ?`, ...p, limit, offset);
  const tags = new Map();
  if (rows.length) {
    for (const r of db.all(`SELECT et.EntryId, t.TagId, t.Name, t.Color FROM EntryTags et JOIN Tags t ON t.TagId = et.TagId WHERE et.EntryId IN (${placeholders(rows.length)}) ORDER BY t.Name`, ...rows.map((x) => x.EntryId))) {
      if (!tags.has(r.EntryId)) tags.set(r.EntryId, []);
      tags.get(r.EntryId).push({ id: r.TagId, name: r.Name, color: r.Color });
    }
  }
  return { total, items: rows.map((r) => ({ ...compact(r), tags: tags.get(r.EntryId) || [] })) };
}

export const compact = (r) => ({
  id: r.EntryId, title: r.Title, subtitle: r.Subtitle, type: r.EntryType, typeLabel: r.TypeLabel, icon: r.Icon,
  categoryId: r.CategoryId, categoryName: r.CategoryName ?? null, folderId: r.FolderId, folderName: r.FolderName ?? null,
  templateId: r.TemplateId, coverAssetId: r.CoverAssetId, status: r.Status, isDeceased: !!r.IsDeceased, isFavorite: !!r.IsFavorite,
  createdAt: r.CreatedAt, updatedAt: r.UpdatedAt,
});

function setTags(db, entryId, names) {
  const clean = [...new Set((names || []).map((n) => String(n).trim()).filter(Boolean))];
  db.run('DELETE FROM EntryTags WHERE EntryId = ?', entryId);
  for (const n of clean) {
    if (n.length > 60) throw badRequest('Tag names are limited to 60 characters');
    let t = db.get('SELECT TagId FROM Tags WHERE Name = ? COLLATE NOCASE', n);
    if (!t) { t = { TagId: newId() }; db.run('INSERT INTO Tags (TagId, Name) VALUES (?,?)', t.TagId, n); }
    db.run('INSERT OR IGNORE INTO EntryTags (EntryId, TagId) VALUES (?,?)', entryId, t.TagId);
  }
}
const tagsOf = (db, id) => db.all('SELECT t.TagId AS id, t.Name AS name, t.Color AS color FROM EntryTags et JOIN Tags t ON t.TagId = et.TagId WHERE et.EntryId = ? ORDER BY t.Name', id);

// ---- custom fields ----
function fieldsFor(db, entry) {
  const defs = db.all(
    `SELECT * FROM CustomFields WHERE (TemplateId IS NOT NULL AND TemplateId = ?) OR (TemplateId IS NULL AND (AppliesToEntryType IS NULL OR AppliesToEntryType = ?))
     ORDER BY (TemplateId IS NULL), SortOrder, Name`, entry.TemplateId, entry.EntryType);
  const vals = new Map(db.all('SELECT * FROM CustomFieldValues WHERE EntryId = ?', entry.EntryId).map((v) => [v.CustomFieldId, v]));
  return defs.map((d) => ({ id: d.CustomFieldId, name: d.Name, type: d.FieldType, options: safeJson(d.OptionsJson, []), searchable: !!d.IsSearchable, fromTemplate: !!d.TemplateId, value: readValue(d.FieldType, vals.get(d.CustomFieldId)) }));
}
const safeJson = (s, f) => { try { return JSON.parse(s); } catch { return f; } };
function readValue(type, v) {
  if (!v) return type === 'multiselect' ? [] : type === 'boolean' ? false : null;
  switch (type) {
    case 'number': return v.ValueNumber;
    case 'boolean': return !!v.ValueNumber;
    case 'multiselect': return safeJson(v.ValueJson, []);
    case 'date': return safeJson(v.ValueJson, null);
    default: return v.ValueText;
  }
}
function writeValue(db, entryId, def, value) {
  const empty = value == null || value === '' || (Array.isArray(value) && !value.length) || (def.FieldType === 'date' && !value?.precision);
  if (empty && def.FieldType !== 'boolean') { db.run('DELETE FROM CustomFieldValues WHERE EntryId = ? AND CustomFieldId = ?', entryId, def.CustomFieldId); return; }
  let text = null, num = null, json = null, date = null;
  switch (def.FieldType) {
    case 'number': num = Number(value); if (!Number.isFinite(num)) throw badRequest(`${def.Name} must be a number`); break;
    case 'boolean': num = value ? 1 : 0; break;
    case 'multiselect': json = JSON.stringify((Array.isArray(value) ? value : [value]).map(String)); break;
    case 'date': json = JSON.stringify(value); date = String(value.display || ''); break;
    case 'url': text = String(value).trim(); if (!/^https?:\/\//i.test(text)) throw badRequest(`${def.Name} must start with http:// or https://`); break;
    default: text = String(value).slice(0, 100000);
  }
  db.run(`INSERT INTO CustomFieldValues (EntryId, CustomFieldId, ValueText, ValueNumber, ValueDate, ValueJson) VALUES (?,?,?,?,?,?)
          ON CONFLICT(EntryId, CustomFieldId) DO UPDATE SET ValueText=excluded.ValueText, ValueNumber=excluded.ValueNumber, ValueDate=excluded.ValueDate, ValueJson=excluded.ValueJson`, entryId, def.CustomFieldId, text, num, date, json);
}

// ---- documents ----
function syncDocumentDerived(db, entryId, markdown) {
  db.run('DELETE FROM EntryLinks WHERE SourceEntryId = ? AND LinkType = ?', entryId, 'inline');
  for (const target of extractLinkIds(markdown)) {
    if (target === entryId.toLowerCase()) continue;
    if (db.get('SELECT 1 FROM Entries WHERE EntryId = ?', target)) db.run('INSERT OR IGNORE INTO EntryLinks (LinkId, SourceEntryId, TargetEntryId, LinkType) VALUES (?,?,?,?)', newId(), entryId, target, 'inline');
  }
  syncAssetRefs(db, 'entry', entryId, 'body', extractAssetIds(markdown));
}
function titleMapFor(db, md) {
  const ids = extractLinkIds(md);
  return new Map([...summaries(db, ids)].filter(([, v]) => v.exists).map(([k, v]) => [k, v.title]));
}

function checkCategory(db, categoryId, type) {
  if (!categoryId) return;
  if (!db.get('SELECT 1 FROM Categories WHERE CategoryId = ?', categoryId)) throw notFound('Category');
  const m = categoryProblem(db, categoryId, type);
  if (m) throw badRequest(m);
}

export function createEntry(db, { title, entryType, templateId = null, categoryId = null, folderId = null, tags = [], markdown = null }) {
  const t = requireString(title, 'Title', { max: 300 });
  if (!db.get('SELECT 1 FROM EntryTypes WHERE TypeKey = ?', entryType)) throw badRequest('Unknown entry type');
  const now = nowIso(), id = newId();
  return db.tx(() => {
    let tpl = null;
    if (templateId) {
      tpl = db.get('SELECT * FROM Templates WHERE TemplateId = ?', templateId);
      if (!tpl) throw notFound('Template');
      if (tpl.EntryType !== entryType) throw badRequest('That template belongs to a different entry type');
    }
    checkCategory(db, categoryId, entryType);
    if (folderId && !db.get('SELECT 1 FROM Folders WHERE FolderId = ?', folderId)) throw notFound('Folder');
    db.run('INSERT INTO Entries (EntryId, EntryType, Title, CategoryId, FolderId, TemplateId, CreatedAt, UpdatedAt) VALUES (?,?,?,?,?,?,?,?)', id, entryType, t, categoryId, folderId, tpl?.TemplateId ?? null, now, now);
    let body = markdown;
    if (body == null) { const def = tpl ? parseDefinition(tpl.TemplateDefinition) : { sections: [] }; body = def.sections.map((s) => `## ${s.heading}\n\n`).join(''); }
    db.run('INSERT INTO EntryDocuments (EntryId, DocumentJson, MarkdownCache, DocumentVersion, UpdatedAt) VALUES (?,?,?,?,?)', id, makeDocumentJson(body), body, 1, now);
    if (tpl) for (const f of parseDefinition(tpl.TemplateDefinition).fields) {
      if (f.default != null && f.default !== '') { const def = db.get('SELECT * FROM CustomFields WHERE CustomFieldId = ?', f.id); if (def) writeValue(db, id, def, f.default); }
    }
    setTags(db, id, tags);
    syncDocumentDerived(db, id, body);
    indexEntry(db, id);
    return id;
  });
}

export function loadFull(db, id) {
  const e = db.get(`SELECT e.*, c.Name AS CategoryName, f.Name AS FolderName, t.Icon AS Icon, t.Label AS TypeLabel,
      EXISTS (SELECT 1 FROM Favorites fv WHERE fv.EntryId = e.EntryId) AS IsFavorite
      FROM Entries e LEFT JOIN Categories c ON c.CategoryId = e.CategoryId LEFT JOIN Folders f ON f.FolderId = e.FolderId JOIN EntryTypes t ON t.TypeKey = e.EntryType WHERE e.EntryId = ?`, id);
  if (!e) throw notFound('Entry');
  const doc = db.get('SELECT * FROM EntryDocuments WHERE EntryId = ?', id);
  let md = parseDocumentJson(doc?.DocumentJson ?? '') || doc?.MarkdownCache || '';
  md = refreshLinkTitles(md, titleMapFor(db, md));
  const links = [...summaries(db, extractLinkIds(md)).values()];
  const template = e.TemplateId ? db.get('SELECT TemplateId, Name FROM Templates WHERE TemplateId = ?', e.TemplateId) : null;
  return {
    entry: { ...compact(e), templateName: template?.Name ?? null },
    document: { markdown: md, version: doc?.DocumentVersion ?? 1, updatedAt: doc?.UpdatedAt },
    tags: tagsOf(db, id), fields: fieldsFor(db, e), links,
    backlinkCount: db.value('SELECT COUNT(*) FROM EntryLinks WHERE TargetEntryId = ?', id),
  };
}

export function impactOf(db, id) {
  const c = (sql) => db.value(sql, id, id) || 0;
  return {
    backlinks: db.value('SELECT COUNT(*) FROM EntryLinks WHERE TargetEntryId = ?', id) || 0,
    relationships: c('SELECT COUNT(*) FROM Relationships WHERE SourceEntryId = ? OR TargetEntryId = ?'),
    familyRelationships: c('SELECT COUNT(*) FROM FamilyRelationships WHERE FromCharacterId = ? OR ToCharacterId = ?'),
    dynastyMemberships: db.value('SELECT COUNT(*) FROM DynastyMembers WHERE CharacterEntryId = ?', id) || 0,
    successionRecords: db.value('SELECT COUNT(*) FROM SuccessionRecords WHERE CharacterEntryId = ?', id) || 0,
    eventParticipations: db.value('SELECT COUNT(*) FROM EventParticipants WHERE EntryId = ?', id) || 0,
    mapMarkers: db.value('SELECT COUNT(*) FROM MapMarkerEntries WHERE EntryId = ?', id) || 0,
  };
}

export function saveEntryDocument(db, id, markdown, baseVersion = null) {
  if (typeof markdown !== 'string') throw badRequest('markdown must be text');
  if (markdown.length > MAX_DOC) throw badRequest('This entry is too large to save (limit 5 MB of text)');
  requireEntry(db, id);
  return db.tx(() => {
      const cur = db.get('SELECT * FROM EntryDocuments WHERE EntryId = ?', id);
      if (baseVersion != null && cur && cur.DocumentVersion !== baseVersion) throw conflict('This entry was changed somewhere else since you opened it.', { currentVersion: cur.DocumentVersion });
      const md = refreshLinkTitles(markdown, titleMapFor(db, markdown));
      const now = nowIso();
      if (cur && cur.MarkdownCache === md) return { version: cur.DocumentVersion, updatedAt: cur.UpdatedAt, markdown: md, changed: false };
      const version = (cur?.DocumentVersion ?? 0) + 1;
      if (cur) db.run('UPDATE EntryDocuments SET DocumentJson=?, MarkdownCache=?, DocumentVersion=?, UpdatedAt=? WHERE EntryId=?', makeDocumentJson(md), md, version, now, id);
      else db.run('INSERT INTO EntryDocuments (EntryId, DocumentJson, MarkdownCache, DocumentVersion, UpdatedAt) VALUES (?,?,?,?,?)', id, makeDocumentJson(md), md, version, now);
      db.run('UPDATE Entries SET UpdatedAt = ? WHERE EntryId = ?', now, id);
      const title = db.value('SELECT Title FROM Entries WHERE EntryId = ?', id);
      if (cur?.MarkdownCache && !db.get("SELECT 1 FROM DocumentVersions WHERE OwnerType='entry' AND OwnerId=?", id)) recordVersion(db, { ownerType: 'entry', ownerId: id, title, markdown: cur.MarkdownCache, source: 'manual', label: 'Before history started' });
      recordVersion(db, { ownerType: 'entry', ownerId: id, title, markdown: md });
      syncDocumentDerived(db, id, md);
      indexEntry(db, id);
      return { version, updatedAt: now, markdown: md, changed: true };
    });
}

export function register(router) {
  const base = '/api/worlds/:wid';

  router.get(`${base}/entries`, (ctx) => listEntries(ctx.db, ctx.query));
  router.post(`${base}/entries`, (ctx) => ({ id: createEntry(ctx.db, ctx.body) }));
  router.get(`${base}/entries/resolve`, (ctx) => ({ items: [...summaries(ctx.db, String(ctx.query.ids || '').split(',').filter(Boolean)).values()] }));
  // Quick title lookup for the [[ link popup, entry-reference fields and pickers.
  router.get(`${base}/entries/pick`, (ctx) => {
    const q = String(ctx.query.q || '').trim(), like = `${q.replace(/[\\%_]/g, '\\$&')}%`, contains = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const where = ["e.Status = 'active'", "(e.Title LIKE ? ESCAPE '\\' OR e.Title LIKE ? ESCAPE '\\')"], p = [like, contains];
    if (ctx.query.type) { where.push('e.EntryType = ?'); p.push(ctx.query.type); }
    if (ctx.query.types) { const t = ctx.query.types.split(','); where.push(`e.EntryType IN (${placeholders(t.length)})`); p.push(...t); }
    if (ctx.query.exclude) { where.push('e.EntryId <> ?'); p.push(ctx.query.exclude); }
    const rows = ctx.db.all(`SELECT e.EntryId AS id, e.Title AS title, e.EntryType AS type, t.Icon AS icon, t.Label AS typeLabel FROM Entries e JOIN EntryTypes t ON t.TypeKey = e.EntryType
      WHERE ${where.join(' AND ')} ORDER BY (e.Title LIKE ? ESCAPE '\\') DESC, e.Title COLLATE NOCASE LIMIT 15`, ...p, like);
    return { items: rows };
  });
  router.post(`${base}/entries/bulk`, (ctx) => {
    const { ids, addTags = [], removeTags = [], categoryId, folderId, status } = ctx.body;
    if (!Array.isArray(ids) || !ids.length) throw badRequest('Select at least one entry');
    const db = ctx.db, now = nowIso();
    db.tx(() => {
      for (const id of ids) {
        requireEntry(db, id);
        const cur = tagsOf(db, id).map((t) => t.name);
        const next = [...cur.filter((n) => !removeTags.some((r) => r.toLowerCase() === n.toLowerCase())), ...addTags];
        if (addTags.length || removeTags.length) setTags(db, id, next);
        if (categoryId) checkCategory(db, categoryId, requireEntry(db, id).EntryType);
        if (categoryId !== undefined) db.run('UPDATE Entries SET CategoryId = ? WHERE EntryId = ?', categoryId || null, id);
        if (folderId !== undefined) db.run('UPDATE Entries SET FolderId = ? WHERE EntryId = ?', folderId || null, id);
        if (status) db.run('UPDATE Entries SET Status = ? WHERE EntryId = ?', status, id);
        db.run('UPDATE Entries SET UpdatedAt = ? WHERE EntryId = ?', now, id);
        indexEntry(db, id);
      }
    });
    return { updated: ids.length };
  });
  router.get(`${base}/entries/recent`, (ctx) => {
    const rows = ctx.db.all(`SELECT e.EntryId FROM RecentEntries r JOIN Entries e ON e.EntryId = r.EntryId WHERE e.Status='active' ORDER BY r.LastOpenedAt DESC LIMIT ?`, Math.min(Number(ctx.query.limit) || 12, 50));
    return { items: [...summaries(ctx.db, rows.map((r) => r.EntryId)).values()] };
  });
  router.get(`${base}/entries/:id`, (ctx) => loadFull(ctx.db, ctx.params.id));

  router.patch(`${base}/entries/:id`, (ctx) => {
    const db = ctx.db, id = ctx.params.id, b = ctx.body;
    const cur = requireEntry(db, id);
    db.tx(() => {
      const sets = [], p = [];
      if ('title' in b) { sets.push('Title = ?'); p.push(requireString(b.title, 'Title', { max: 300 })); }
      if ('subtitle' in b) { sets.push('Subtitle = ?'); p.push(requireString(b.subtitle ?? '', 'Subtitle', { max: 500, allowEmpty: true })); }
      if ('entryType' in b) { if (!db.get('SELECT 1 FROM EntryTypes WHERE TypeKey = ?', b.entryType)) throw badRequest('Unknown entry type'); sets.push('EntryType = ?'); p.push(b.entryType); sets.push('TemplateId = NULL'); if (!('categoryId' in b) && cur.CategoryId && categoryProblem(db, cur.CategoryId, b.entryType)) sets.push('CategoryId = NULL'); }
      if ('categoryId' in b) { checkCategory(db, b.categoryId, 'entryType' in b ? b.entryType : cur.EntryType); sets.push('CategoryId = ?'); p.push(b.categoryId || null); }
      if ('folderId' in b) { if (b.folderId && !db.get('SELECT 1 FROM Folders WHERE FolderId = ?', b.folderId)) throw notFound('Folder'); sets.push('FolderId = ?'); p.push(b.folderId || null); }
      if ('coverAssetId' in b) {
        if (b.coverAssetId && !db.get('SELECT 1 FROM Assets WHERE AssetId = ?', b.coverAssetId)) throw notFound('Asset');
        sets.push('CoverAssetId = ?'); p.push(b.coverAssetId || null);
        syncAssetRefs(db, 'entry', id, 'cover', b.coverAssetId ? [b.coverAssetId] : []);
      }
      if ('status' in b) { if (!['active', 'archived'].includes(b.status)) throw badRequest('Invalid status'); sets.push('Status = ?'); p.push(b.status); }
      if ('isDeceased' in b) { sets.push('IsDeceased = ?'); p.push(b.isDeceased ? 1 : 0); }
      if (sets.length) { sets.push('UpdatedAt = ?'); p.push(nowIso()); db.run(`UPDATE Entries SET ${sets.join(', ')} WHERE EntryId = ?`, ...p, id); }
      indexEntry(db, id);
    });
    return loadFull(db, id);
  });

  // Quick-capture: turn a plain "Quick note" into a standard typed entry. Text, tags and links are kept;
  // a template (optional) adds its default field values and any section headings the note doesn't already have.
  router.post(`${base}/entries/:id/convert`, (ctx) => {
    const { db } = ctx, id = ctx.params.id, b = ctx.body || {};
    const cur = requireEntry(db, id);
    if (cur.EntryType !== 'note') throw badRequest('Only quick notes can be turned into entries');
    if (!b.entryType || b.entryType === 'note' || !db.get('SELECT 1 FROM EntryTypes WHERE TypeKey = ?', b.entryType)) throw badRequest('Choose an entry type');
    let tpl = null;
    if (b.templateId) {
      tpl = db.get('SELECT * FROM Templates WHERE TemplateId = ?', b.templateId);
      if (!tpl) throw notFound('Template');
      if (tpl.EntryType !== b.entryType) throw badRequest('That template belongs to a different entry type');
    }
    checkCategory(db, b.categoryId || null, b.entryType);
    db.tx(() => {
      db.run('UPDATE Entries SET EntryType = ?, TemplateId = ?, CategoryId = ?, UpdatedAt = ? WHERE EntryId = ?', b.entryType, tpl?.TemplateId ?? null, b.categoryId || null, nowIso(), id);
      if (tpl) {
        const def = parseDefinition(tpl.TemplateDefinition);
        const doc = db.get('SELECT MarkdownCache FROM EntryDocuments WHERE EntryId = ?', id);
        let md = doc?.MarkdownCache ?? '';
        const missing = def.sections.filter((sec) => !new RegExp(`^#{1,6}\\s+${sec.heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'mi').test(md));
        if (missing.length) saveEntryDocument(db, id, `${md.replace(/\s+$/, '')}${md.trim() ? '\n\n' : ''}${missing.map((sec) => `## ${sec.heading}\n\n`).join('')}`);
        for (const f of def.fields) {
          if (f.default != null && f.default !== '') { const fd = db.get('SELECT * FROM CustomFields WHERE CustomFieldId = ?', f.id); if (fd) writeValue(db, id, fd, f.default); }
        }
      }
      indexEntry(db, id);
    });
    return loadFull(db, id);
  });

  router.put(`${base}/entries/:id/document`, (ctx) => saveEntryDocument(ctx.db, ctx.params.id, ctx.body.markdown, ctx.body.baseVersion));

  router.put(`${base}/entries/:id/tags`, (ctx) => {
    const db = ctx.db, id = ctx.params.id;
    requireEntry(db, id);
    db.tx(() => { setTags(db, id, ctx.body.tags); db.run('UPDATE Entries SET UpdatedAt = ? WHERE EntryId = ?', nowIso(), id); indexEntry(db, id); });
    return { tags: tagsOf(db, id) };
  });

  router.put(`${base}/entries/:id/fields`, (ctx) => {
    const db = ctx.db, id = ctx.params.id;
    const e = requireEntry(db, id);
    db.tx(() => {
      for (const [fid, value] of Object.entries(ctx.body.values || {})) {
        const def = db.get('SELECT * FROM CustomFields WHERE CustomFieldId = ?', fid);
        if (!def) throw notFound('Custom field');
        writeValue(db, id, def, value);
      }
      db.run('UPDATE Entries SET UpdatedAt = ? WHERE EntryId = ?', nowIso(), id);
      indexEntry(db, id);
    });
    return { fields: fieldsFor(db, e) };
  });

  router.post(`${base}/entries/:id/favorite`, (ctx) => {
    const db = ctx.db, id = ctx.params.id;
    requireEntry(db, id);
    if (ctx.body.value === false) db.run('DELETE FROM Favorites WHERE EntryId = ?', id);
    else db.run('INSERT OR IGNORE INTO Favorites (EntryId, CreatedAt) VALUES (?,?)', id, nowIso());
    return { isFavorite: ctx.body.value !== false };
  });
  router.post(`${base}/entries/:id/opened`, (ctx) => {
    const db = ctx.db, id = ctx.params.id;
    requireEntry(db, id);
    db.run('INSERT INTO RecentEntries (EntryId, LastOpenedAt) VALUES (?,?) ON CONFLICT(EntryId) DO UPDATE SET LastOpenedAt = excluded.LastOpenedAt', id, nowIso());
    db.run('DELETE FROM RecentEntries WHERE EntryId NOT IN (SELECT EntryId FROM RecentEntries ORDER BY LastOpenedAt DESC LIMIT 100)');
    return {};
  });
  router.post(`${base}/entries/:id/duplicate`, (ctx) => {
    const db = ctx.db, src = loadFull(db, ctx.params.id);
    return db.tx(() => {
      const id = createEntry(db, { title: `${src.entry.title} (copy)`, entryType: src.entry.type, templateId: src.entry.templateId, categoryId: src.entry.categoryId, folderId: src.entry.folderId, tags: src.tags.map((t) => t.name), markdown: src.document.markdown });
      db.run('UPDATE Entries SET Subtitle = ?, CoverAssetId = ? WHERE EntryId = ?', src.entry.subtitle, src.entry.coverAssetId, id);
      for (const f of db.all('SELECT * FROM CustomFieldValues WHERE EntryId = ?', src.entry.id)) db.run('INSERT INTO CustomFieldValues (EntryId, CustomFieldId, ValueText, ValueNumber, ValueDate, ValueJson) VALUES (?,?,?,?,?,?)', id, f.CustomFieldId, f.ValueText, f.ValueNumber, f.ValueDate, f.ValueJson);
      indexEntry(db, id);
      return { id };
    });
  });
  router.get(`${base}/entries/:id/impact`, (ctx) => { requireEntry(ctx.db, ctx.params.id); return impactOf(ctx.db, ctx.params.id); });
  router.get(`${base}/entries/:id/backlinks`, (ctx) => {
    const rows = ctx.db.all(`SELECT e.EntryId AS id, e.Title AS title, e.EntryType AS type, t.Icon AS icon FROM EntryLinks l JOIN Entries e ON e.EntryId = l.SourceEntryId JOIN EntryTypes t ON t.TypeKey = e.EntryType WHERE l.TargetEntryId = ? ORDER BY e.Title COLLATE NOCASE`, ctx.params.id);
    return { items: rows };
  });
  router.delete(`${base}/entries/:id`, (ctx) => {
    const db = ctx.db, id = ctx.params.id;
    requireEntry(db, id);
    const impact = impactOf(db, id);
    db.tx(() => { removeFromIndex(db, id); deleteVersions(db, 'entry', id); db.run('DELETE FROM Entries WHERE EntryId = ?', id); });
    ctx.app.logger.info('entry deleted', { world: ctx.params.wid, id, impact });
    return { deleted: true, impact };
  });
}
