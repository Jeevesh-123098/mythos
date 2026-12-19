import { toPlainText } from '../domain/document.js';
import { categoryAndDescendants } from './taxonomy.js';

/** FTS5 index is DERIVED data: it can always be rebuilt with rebuildIndex(). */
export function indexEntry(db, entryId) {
  const e = db.get('SELECT Title, Subtitle FROM Entries WHERE EntryId = ?', entryId);
  const map = db.get('SELECT Rid FROM SearchMap WHERE EntryId = ?', entryId);
  if (map) db.run('DELETE FROM EntrySearch WHERE rowid = ?', map.Rid);
  if (!e) { db.run('DELETE FROM SearchMap WHERE EntryId = ?', entryId); return; }
  const doc = db.get('SELECT MarkdownCache FROM EntryDocuments WHERE EntryId = ?', entryId);
  const tags = db.all('SELECT t.Name FROM EntryTags et JOIN Tags t ON t.TagId = et.TagId WHERE et.EntryId = ?', entryId).map((r) => r.Name).join(' ');
  const meta = db.all(
    `SELECT v.ValueText, v.ValueJson, f.FieldType FROM CustomFieldValues v JOIN CustomFields f ON f.CustomFieldId = v.CustomFieldId
     WHERE v.EntryId = ? AND f.IsSearchable = 1`, entryId)
    .map((r) => (r.FieldType === 'multiselect' ? safeArr(r.ValueJson).join(' ') : r.ValueText || '')).join(' ');
  const info = db.run('INSERT INTO EntrySearch (EntryId, Title, Subtitle, BodyText, Tags, Meta) VALUES (?,?,?,?,?,?)', entryId, e.Title, e.Subtitle, toPlainText(doc?.MarkdownCache || ''), tags, meta);
  db.run('INSERT INTO SearchMap (EntryId, Rid) VALUES (?, ?) ON CONFLICT(EntryId) DO UPDATE SET Rid = excluded.Rid', entryId, Number(info.lastInsertRowid));
}
const safeArr = (j) => { try { const a = JSON.parse(j); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };

export function removeFromIndex(db, entryId) {
  const map = db.get('SELECT Rid FROM SearchMap WHERE EntryId = ?', entryId);
  if (map) db.run('DELETE FROM EntrySearch WHERE rowid = ?', map.Rid);
  db.run('DELETE FROM SearchMap WHERE EntryId = ?', entryId);
}

export function rebuildIndex(db) {
  db.tx(() => {
    db.exec('DELETE FROM EntrySearch; DELETE FROM SearchMap;');
    for (const r of db.all('SELECT EntryId FROM Entries')) indexEntry(db, r.EntryId);
  });
  return db.value('SELECT COUNT(*) FROM SearchMap');
}

/** Build a safe FTS5 MATCH expression: "quoted phrases" stay phrases; other words become prefix terms. */
export function buildMatch(q) {
  const parts = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(q || ''))) {
    if (m[1]) { const p = m[1].replace(/"/g, ' ').trim(); if (p) parts.push(`"${p}"`); }
    else {
      const w = m[2].replace(/["*^():{}\[\]+\-~]/g, ' ').trim();
      for (const piece of w.split(/\s+/)) if (piece) parts.push(`"${piece}"*`);
    }
  }
  return parts.join(' ');
}

/**
 * Ranked search returning compact result rows (never full documents).
 * filters: { type, categoryId, folderId, tagId, includeArchived, limit }
 * snippet uses \u0001 / \u0002 as highlight markers (the client escapes then replaces them).
 */
export function searchEntries(db, q, filters = {}) {
  const limit = Math.min(Number(filters.limit) || 50, 200);
  const where = [];
  const params = [];
  if (filters.type) { where.push('e.EntryType = ?'); params.push(filters.type); }
  if (filters.categoryId) { const ids = categoryAndDescendants(db, filters.categoryId); where.push(`e.CategoryId IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
  if (filters.folderId) { where.push('e.FolderId = ?'); params.push(filters.folderId); }
  if (filters.tagId) { where.push('EXISTS (SELECT 1 FROM EntryTags et WHERE et.EntryId = e.EntryId AND et.TagId = ?)'); params.push(filters.tagId); }
  if (!filters.includeArchived) where.push("e.Status = 'active'");
  const filterSql = where.length ? ' AND ' + where.join(' AND ') : '';
  const cols = `e.EntryId AS id, e.Title AS title, e.Subtitle AS subtitle, e.EntryType AS type, e.CategoryId AS categoryId, e.FolderId AS folderId, e.UpdatedAt AS updatedAt, e.Status AS status`;
  const match = buildMatch(q);
  if (!match) {
    return db.all(`SELECT ${cols}, NULL AS snippet, 0 AS score FROM Entries e WHERE 1=1 ${filterSql} ORDER BY e.UpdatedAt DESC LIMIT ?`, ...params, limit);
  }
  const rows = db.all(
    `SELECT ${cols}, snippet(EntrySearch, 3, char(1), char(2), '…', 14) AS snippet, bm25(EntrySearch, 0, 10, 5, 1, 3, 2) AS score
     FROM EntrySearch JOIN SearchMap m ON m.Rid = EntrySearch.rowid JOIN Entries e ON e.EntryId = m.EntryId
     WHERE EntrySearch MATCH ? ${filterSql} ORDER BY score LIMIT ?`, match, ...params, limit);
  // Exact title matches always rank first.
  const needle = (q || '').trim().replace(/^"|"$/g, '').toLowerCase();
  rows.sort((a, b) => Number(b.title.toLowerCase() === needle) - Number(a.title.toLowerCase() === needle));
  return rows;
}
