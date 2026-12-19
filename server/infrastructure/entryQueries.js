import { notFound, unprocessable } from '../core/errors.js';
import { placeholders } from '../core/sqlite.js';

/** Shared lookups used by many modules (kept here so modules never reach into each other). */
export function requireEntry(db, id, type = null) {
  const e = db.get('SELECT * FROM Entries WHERE EntryId = ?', id);
  if (!e) throw notFound('Entry');
  if (type && e.EntryType !== type) throw unprocessable(`That entry is not a ${type}`);
  return e;
}

/** Compact summary rows for ids (title, type, icon). Missing ids are returned with exists:false. */
export function summaries(db, ids) {
  const uniq = [...new Set(ids.filter(Boolean))];
  const out = new Map();
  if (uniq.length) {
    const rows = db.all(
      `SELECT e.EntryId, e.Title, e.EntryType, e.IsDeceased, e.CoverAssetId, t.Icon, t.Label FROM Entries e JOIN EntryTypes t ON t.TypeKey = e.EntryType WHERE e.EntryId IN (${placeholders(uniq.length)})`, ...uniq);
    for (const r of rows) out.set(r.EntryId, { id: r.EntryId, title: r.Title, type: r.EntryType, typeLabel: r.Label, icon: r.Icon, isDeceased: !!r.IsDeceased, coverAssetId: r.CoverAssetId, exists: true });
  }
  for (const id of uniq) if (!out.has(id)) out.set(id, { id, title: '(missing entry)', type: null, exists: false });
  return out;
}
export const summary = (db, id) => (id ? summaries(db, [id]).get(id) : null);

export function touchEntry(db, id, now) { db.run('UPDATE Entries SET UpdatedAt = ? WHERE EntryId = ?', now, id); }
