import { newId } from '../core/ids.js';
import { badRequest, notFound, conflict, requireString } from '../core/errors.js';
import { indexEntry } from '../infrastructure/search.js';
import { effectiveApplies, categoryAllowsType, categoryAndDescendants } from '../infrastructure/taxonomy.js';

const cleanApplies = (db, v) => {
  const list = (Array.isArray(v) ? v : []).map(String);
  const keys = new Set(db.all('SELECT TypeKey, NavGroup FROM EntryTypes').flatMap((t) => [t.TypeKey, `@${t.NavGroup}`]));
  const bad = list.find((x) => !keys.has(x));
  if (bad) throw badRequest(`Unknown entry type “${bad}”`);
  return list.join(',');
};

export const name = 'organization';

/** Hierarchical sets share one implementation: categories and folders. */
function hierarchy(router, base, { table, idCol, parentCol, entryCol, label, path }) {
  router.get(`${base}/${path}`, (ctx) => {
    const rows = ctx.db.all(`SELECT h.${idCol} AS id, h.${parentCol} AS parentId, h.Name AS name, h.SortOrder AS sortOrder,
      (SELECT COUNT(*) FROM Entries e WHERE e.${entryCol} = h.${idCol} AND e.Status = 'active') AS count FROM ${table} h ORDER BY h.SortOrder, h.Name COLLATE NOCASE`);
    if (table === 'Categories') {
      const kids = new Map(); for (const r of rows) (kids.get(r.parentId) ?? kids.set(r.parentId, []).get(r.parentId)).push(r);
      const total = (r) => (r.total ??= r.count + (kids.get(r.id) ?? []).reduce((a, k) => a + total(k), 0));
      const type = ctx.query.type || null;
      for (const r of rows) {
        r.appliesTo = (ctx.db.value('SELECT AppliesTo FROM Categories WHERE CategoryId = ?', r.id) || '').split(',').filter(Boolean);
        r.effectiveApplies = effectiveApplies(ctx.db, r.id);
        r.totalCount = total(r);
        if (type) r.allowed = categoryAllowsType(ctx.db, r.id, type);
      }
      rows.forEach((r) => delete r.total);
    }
    return { items: rows };
  });
  router.post(`${base}/${path}`, (ctx) => {
    const db = ctx.db, nm = requireString(ctx.body.name, 'Name', { max: 120 }), parent = ctx.body.parentId || null;
    if (parent && !db.get(`SELECT 1 FROM ${table} WHERE ${idCol} = ?`, parent)) throw notFound(label);
    const id = newId();
    const order = (db.value(`SELECT COALESCE(MAX(SortOrder), -1) + 1 FROM ${table} WHERE ${parentCol} IS ?`, parent)) ?? 0;
    db.run(`INSERT INTO ${table} (${idCol}, ${parentCol}, Name, SortOrder) VALUES (?,?,?,?)`, id, parent, nm, order);
    if (table === 'Categories' && ctx.body.appliesTo) db.run('UPDATE Categories SET AppliesTo = ? WHERE CategoryId = ?', cleanApplies(db, ctx.body.appliesTo), id);
    return { id };
  });
  router.patch(`${base}/${path}/:id`, (ctx) => {
    const db = ctx.db, id = ctx.params.id, b = ctx.body;
    const row = db.get(`SELECT * FROM ${table} WHERE ${idCol} = ?`, id);
    if (!row) throw notFound(label);
    db.tx(() => {
      if ('name' in b) db.run(`UPDATE ${table} SET Name = ? WHERE ${idCol} = ?`, requireString(b.name, 'Name', { max: 120 }), id);
      if (table === 'Categories' && 'appliesTo' in b) db.run('UPDATE Categories SET AppliesTo = ? WHERE CategoryId = ?', cleanApplies(db, b.appliesTo), id);
      if ('sortOrder' in b) db.run(`UPDATE ${table} SET SortOrder = ? WHERE ${idCol} = ?`, Number(b.sortOrder) || 0, id);
      if ('parentId' in b) {
        const parent = b.parentId || null;
        // reject cycles: the new parent must not be this node or one of its descendants
        for (let cur = parent, guard = 0; cur && guard < 1000; guard++) {
          if (cur === id) throw badRequest(`A ${label.toLowerCase()} cannot be moved inside itself`);
          cur = db.get(`SELECT ${parentCol} AS p FROM ${table} WHERE ${idCol} = ?`, cur)?.p;
        }
        db.run(`UPDATE ${table} SET ${parentCol} = ? WHERE ${idCol} = ?`, parent, id);
      }
    });
    return {};
  });
  router.delete(`${base}/${path}/:id`, (ctx) => {
    const db = ctx.db, id = ctx.params.id;
    const row = db.get(`SELECT * FROM ${table} WHERE ${idCol} = ?`, id);
    if (!row) throw notFound(label);
    db.tx(() => {
      db.run(`UPDATE ${table} SET ${parentCol} = ? WHERE ${parentCol} = ?`, row[parentCol], id); // children move up one level
      db.run(`DELETE FROM ${table} WHERE ${idCol} = ?`, id); // entries become unassigned (FK: SET NULL), never deleted
    });
    return {};
  });
}

export function register(router) {
  const base = '/api/worlds/:wid';
  hierarchy(router, base, { table: 'Categories', idCol: 'CategoryId', parentCol: 'ParentCategoryId', entryCol: 'CategoryId', label: 'Category', path: 'categories' });
  hierarchy(router, base, { table: 'Folders', idCol: 'FolderId', parentCol: 'ParentFolderId', entryCol: 'FolderId', label: 'Folder', path: 'folders' });

  // ---- tags ----
  router.get(`${base}/tags`, (ctx) => ({
    items: ctx.db.all(`SELECT t.TagId AS id, t.Name AS name, t.Color AS color, (SELECT COUNT(*) FROM EntryTags et WHERE et.TagId = t.TagId) AS count FROM Tags t ORDER BY t.Name COLLATE NOCASE`),
  }));
  router.post(`${base}/tags`, (ctx) => {
    const nm = requireString(ctx.body.name, 'Tag name', { max: 60 });
    if (ctx.db.get('SELECT 1 FROM Tags WHERE Name = ? COLLATE NOCASE', nm)) throw conflict('A tag with that name already exists');
    const id = newId();
    ctx.db.run('INSERT INTO Tags (TagId, Name, Color) VALUES (?,?,?)', id, nm, ctx.body.color || '');
    return { id };
  });
  const reindexTag = (db, tagId) => { for (const r of db.all('SELECT EntryId FROM EntryTags WHERE TagId = ?', tagId)) indexEntry(db, r.EntryId); };
  router.patch(`${base}/tags/:id`, (ctx) => {
    const db = ctx.db, id = ctx.params.id;
    if (!db.get('SELECT 1 FROM Tags WHERE TagId = ?', id)) throw notFound('Tag');
    db.tx(() => {
      if ('name' in ctx.body) {
        const nm = requireString(ctx.body.name, 'Tag name', { max: 60 });
        if (db.get('SELECT 1 FROM Tags WHERE Name = ? COLLATE NOCASE AND TagId <> ?', nm, id)) throw conflict('A tag with that name already exists');
        db.run('UPDATE Tags SET Name = ? WHERE TagId = ?', nm, id);
      }
      if ('color' in ctx.body) db.run('UPDATE Tags SET Color = ? WHERE TagId = ?', String(ctx.body.color || ''), id);
      reindexTag(db, id);
    });
    return {};
  });
  router.post(`${base}/tags/:id/merge`, (ctx) => {
    const db = ctx.db, from = ctx.params.id, into = ctx.body.intoId;
    if (!db.get('SELECT 1 FROM Tags WHERE TagId = ?', from) || !db.get('SELECT 1 FROM Tags WHERE TagId = ?', into)) throw notFound('Tag');
    if (from === into) throw badRequest('Choose a different tag to merge into');
    db.tx(() => {
      db.run('INSERT OR IGNORE INTO EntryTags (EntryId, TagId) SELECT EntryId, ? FROM EntryTags WHERE TagId = ?', into, from);
      const affected = db.all('SELECT EntryId FROM EntryTags WHERE TagId = ?', from);
      db.run('DELETE FROM Tags WHERE TagId = ?', from);
      for (const r of affected) indexEntry(db, r.EntryId);
    });
    return {};
  });
  router.delete(`${base}/tags/:id`, (ctx) => {
    const db = ctx.db;
    if (!db.get('SELECT 1 FROM Tags WHERE TagId = ?', ctx.params.id)) throw notFound('Tag');
    db.tx(() => { const affected = db.all('SELECT EntryId FROM EntryTags WHERE TagId = ?', ctx.params.id); db.run('DELETE FROM Tags WHERE TagId = ?', ctx.params.id); for (const r of affected) indexEntry(db, r.EntryId); });
    return {};
  });

  // ---- entry types ----
  const typeRow = (r) => ({ key: r.TypeKey, label: r.Label, plural: r.PluralLabel, icon: r.Icon, group: r.NavGroup, builtIn: !!r.IsBuiltIn, count: r.Count });
  router.get(`${base}/entry-types`, (ctx) => ({
    items: ctx.db.all('SELECT t.*, (SELECT COUNT(*) FROM Entries e WHERE e.EntryType = t.TypeKey) AS Count FROM EntryTypes t ORDER BY t.SortOrder, t.Label').map(typeRow),
  }));
  router.post(`${base}/entry-types`, (ctx) => {
    const db = ctx.db, label = requireString(ctx.body.label, 'Name', { max: 60 });
    const key = 'custom-' + label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + newId().slice(0, 4);
    const group = ['characters', 'places', 'organizations', 'events', 'other'].includes(ctx.body.group) ? ctx.body.group : 'other';
    db.run('INSERT INTO EntryTypes (TypeKey, Label, PluralLabel, Icon, NavGroup, IsBuiltIn, SortOrder) VALUES (?,?,?,?,?,0,?)', key, label, (ctx.body.plural || `${label}s`).slice(0, 60), (ctx.body.icon || '📜').slice(0, 8), group, 100 + db.value('SELECT COUNT(*) FROM EntryTypes'));
    return { key };
  });
  router.patch(`${base}/entry-types/:key`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM EntryTypes WHERE TypeKey = ?', ctx.params.key);
    if (!r) throw notFound('Entry type');
    const b = ctx.body;
    db.run('UPDATE EntryTypes SET Label = ?, PluralLabel = ?, Icon = ? WHERE TypeKey = ?', b.label ? requireString(b.label, 'Name', { max: 60 }) : r.Label, b.plural ? String(b.plural).slice(0, 60) : r.PluralLabel, b.icon ? String(b.icon).slice(0, 8) : r.Icon, r.TypeKey);
    return {};
  });
  router.delete(`${base}/entry-types/:key`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM EntryTypes WHERE TypeKey = ?', ctx.params.key);
    if (!r) throw notFound('Entry type');
    if (r.IsBuiltIn) throw badRequest('Built-in entry types cannot be deleted');
    if (db.value('SELECT COUNT(*) FROM Entries WHERE EntryType = ?', r.TypeKey)) throw conflict('Move or delete the entries of this type first');
    db.run('DELETE FROM EntryTypes WHERE TypeKey = ?', r.TypeKey);
    return {};
  });
}
