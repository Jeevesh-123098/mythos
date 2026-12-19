import { newId, nowIso } from '../core/ids.js';
import { badRequest, notFound } from '../core/errors.js';
import { recordVersion, wordCount } from '../infrastructure/versions.js';
import { saveEntryDocument } from './entries.js';
import { saveChapterDocument } from './stories.js';

export const name = 'versions';
const OWNERS = ['entry', 'chapter'];
const out = (r) => ({ id: r.VersionId, source: r.Source, label: r.Label, wordCount: r.WordCount, createdAt: r.CreatedAt, title: r.Title });

function owner(db, type, id) {
  if (!OWNERS.includes(type)) throw badRequest('Unknown history type');
  if (type === 'entry') { const e = db.get('SELECT Title FROM Entries WHERE EntryId = ?', id); if (!e) throw notFound('Entry'); return { title: e.Title, markdown: db.value('SELECT MarkdownCache FROM EntryDocuments WHERE EntryId = ?', id) || '' }; }
  const c = db.get('SELECT Title, MarkdownCache FROM StoryChapters WHERE ChapterId = ?', id); if (!c) throw notFound('Chapter');
  return { title: c.Title, markdown: c.MarkdownCache };
}
const item = (db, vid) => { const v = db.get('SELECT * FROM DocumentVersions WHERE VersionId = ?', vid); if (!v) throw notFound('Version'); return v; };

export function register(router) {
  const base = '/api/worlds/:wid/versions';
  router.get(`${base}/item/:vid`, (ctx) => { const v = item(ctx.db, ctx.params.vid); return { ...out(v), markdown: v.Markdown }; });
  router.post(`${base}/item/:vid/restore`, (ctx) => {
    const db = ctx.db, v = item(db, ctx.params.vid);
    return db.tx(() => {
      const cur = owner(db, v.OwnerType, v.OwnerId);
      recordVersion(db, { ownerType: v.OwnerType, ownerId: v.OwnerId, title: cur.title, markdown: cur.markdown, source: 'restore', label: `Before restoring ${new Date(v.CreatedAt).toLocaleString('en-GB')}` });
      const r = v.OwnerType === 'entry' ? saveEntryDocument(db, v.OwnerId, v.Markdown) : saveChapterDocument(db, v.OwnerId, v.Markdown, { source: 'restore' });
      return { markdown: r.markdown, version: r.version };
    });
  });
  router.patch(`${base}/item/:vid`, (ctx) => { const v = item(ctx.db, ctx.params.vid); ctx.db.run('UPDATE DocumentVersions SET Label = ? WHERE VersionId = ?', String(ctx.body.label ?? '').slice(0, 120), v.VersionId); return out(item(ctx.db, v.VersionId)); });
  router.delete(`${base}/item/:vid`, (ctx) => { const v = item(ctx.db, ctx.params.vid); ctx.db.run('DELETE FROM DocumentVersions WHERE VersionId = ?', v.VersionId); return { deleted: true }; });
  router.get(`${base}/:type/:oid`, (ctx) => { owner(ctx.db, ctx.params.type, ctx.params.oid); return { items: ctx.db.all('SELECT * FROM DocumentVersions WHERE OwnerType=? AND OwnerId=? ORDER BY CreatedAt DESC, rowid DESC LIMIT 300', ctx.params.type, ctx.params.oid).map(out) }; });
  router.post(`${base}/:type/:oid`, (ctx) => {
    const cur = owner(ctx.db, ctx.params.type, ctx.params.oid);
    const id = recordVersion(ctx.db, { ownerType: ctx.params.type, ownerId: ctx.params.oid, title: cur.title, markdown: cur.markdown, source: 'manual', label: String(ctx.body.label || 'Snapshot').slice(0, 120) });
    return { id };
  });
}
