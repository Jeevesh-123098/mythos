import { newId, nowIso } from '../../core/ids.js';
import { makeDocumentJson } from '../../domain/document.js';
import { singleDocument } from '../../domain/manuscript.js';
import { recordVersion, wordCount } from '../versions.js';

export const version = 7;
export const sql = `
ALTER TABLE Stories ADD COLUMN UseVolumes INTEGER NOT NULL DEFAULT 0;
UPDATE Stories SET UseVolumes=1 WHERE StoryType='novel' AND StoryId IN
  (SELECT StoryId FROM StoryChapters WHERE ParentChapterId IS NOT NULL);
`;

export function apply(db) {
  for (const s of db.all("SELECT StoryId, Title FROM Stories WHERE StoryType='story'")) {
    const rows = db.all('SELECT * FROM StoryChapters WHERE StoryId=? ORDER BY SortOrder,CreatedAt,rowid', s.StoryId);
    const now = nowIso();
    if (!rows.length) {
      db.run('INSERT INTO StoryChapters (ChapterId,StoryId,Title,DocumentJson,CreatedAt,UpdatedAt) VALUES (?,?,?,?,?,?)',
        newId(), s.StoryId, s.Title, makeDocumentJson(''), now, now);
      continue;
    }
    const ordered = rows.filter(r => !r.ParentChapterId).flatMap(r => [r, ...rows.filter(x => x.ParentChapterId === r.ChapterId)]);
    if (ordered.length !== rows.length) throw Error('Cannot safely merge an invalid short story outline');
    const id = ordered[0].ChapterId;
    db.run('UPDATE StoryChapters SET Title=? WHERE ChapterId=?', s.Title, id);
    if (rows.length === 1) continue;
    const md = singleDocument(ordered.map(r => ({ title: r.Title, markdown: r.MarkdownCache, scene: !!r.ParentChapterId })));
    const notes = ordered.map(r => {
      const details = Object.entries(JSON.parse(r.PlanJson)).map(([k, v]) => k + ': ' + v);
      return r.Notes || details.length ? [r.Title, r.Notes, ...details].filter(Boolean).join('\n') : '';
    }).filter(Boolean).join('\n\n');
    for (const r of ordered) {
      db.run("UPDATE DocumentVersions SET OwnerId=?, Label=? || Label WHERE OwnerType='chapter' AND OwnerId=?",
        id, 'Before merge · ' + r.Title + ' · ', r.ChapterId);
      if (r.ChapterId !== id) db.run('INSERT OR IGNORE INTO StoryEntryLinks (ChapterId,EntryId) SELECT ?,EntryId FROM StoryEntryLinks WHERE ChapterId=?', id, r.ChapterId);
    }
    db.run('UPDATE StoryChapters SET DocumentJson=?, MarkdownCache=?, WordCount=?, Notes=?, DocumentVersion=DocumentVersion+1, UpdatedAt=? WHERE ChapterId=?',
      makeDocumentJson(md), md, wordCount(md), notes, now, id);
    db.run('DELETE FROM StoryChapters WHERE StoryId=? AND ChapterId<>?', s.StoryId, id);
    recordVersion(db, { ownerType: 'chapter', ownerId: id, title: s.Title, markdown: md, source: 'manual', label: 'Merged manuscript' });
  }
}
