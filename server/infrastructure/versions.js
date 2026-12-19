import { newId } from '../core/ids.js';

/** Shared helpers for the DocumentVersions table (history of entries and story chapters). */
const AUTOSAVE_GAP_MS = 10 * 60 * 1000; // autosave snapshots are taken at most every 10 minutes
const KEEP_AUTOSAVE = 60;                // older automatic snapshots beyond this are pruned (manual/ai/restore are kept)

export function wordCount(md) {
  const t = String(md || '').replace(/\[\[([^\]|]*)\|[0-9a-f-]{36}\]\]/gi, '$1').replace(/[#*_`>\[\]|~-]/g, ' ').trim();
  return t ? t.split(/\s+/).length : 0;
}

/**
 * Record a snapshot of `markdown` for (ownerType 'entry'|'chapter', ownerId).
 * Skips when identical to the newest snapshot; throttles source 'autosave'. Returns the VersionId or null.
 */
export function recordVersion(db, { ownerType, ownerId, title = '', markdown, source = 'autosave', label = '' }) {
  const last = db.get('SELECT Markdown, CreatedAt, Source FROM DocumentVersions WHERE OwnerType=? AND OwnerId=? ORDER BY CreatedAt DESC, rowid DESC LIMIT 1', ownerType, ownerId);
  if (last && last.Markdown === markdown && source === 'autosave') return null;
  if (source === 'autosave' && last && Date.now() - new Date(last.CreatedAt).getTime() < AUTOSAVE_GAP_MS) return null;
  const id = newId();
  db.run('INSERT INTO DocumentVersions (VersionId, OwnerType, OwnerId, Title, Markdown, Source, Label, WordCount, CreatedAt) VALUES (?,?,?,?,?,?,?,?,?)',
    id, ownerType, ownerId, title, markdown, source, label, wordCount(markdown), new Date().toISOString());
  db.run(`DELETE FROM DocumentVersions WHERE OwnerType=? AND OwnerId=? AND Source='autosave' AND VersionId NOT IN
    (SELECT VersionId FROM DocumentVersions WHERE OwnerType=? AND OwnerId=? AND Source='autosave' ORDER BY CreatedAt DESC, rowid DESC LIMIT ?)`, ownerType, ownerId, ownerType, ownerId, KEEP_AUTOSAVE);
  return id;
}

export function deleteVersions(db, ownerType, ownerId) { db.run('DELETE FROM DocumentVersions WHERE OwnerType=? AND OwnerId=?', ownerType, ownerId); }
