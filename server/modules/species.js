import { badRequest, notFound, unprocessable } from '../core/errors.js';
import { requireEntry, summaries } from '../infrastructure/entryQueries.js';
import { createEntry } from './entries.js';

export const name = 'species';

const parentOf = (db, id) => db.value('SELECT ParentSpeciesId FROM Subspecies WHERE SubspeciesEntryId = ?', id) ?? null;
export function ancestors(db, id) { const out = []; let cur = parentOf(db, id), guard = 0; while (cur && guard++ < 100) { out.unshift(cur); cur = parentOf(db, cur); } return out; }
export function descendants(db, id, depth = 1, acc = []) {
  for (const r of db.all('SELECT SubspeciesEntryId AS id FROM Subspecies WHERE ParentSpeciesId = ?', id)) { acc.push({ id: r.id, depth, parentId: id }); descendants(db, r.id, depth + 1, acc); }
  return acc;
}
function attach(db, parentId, childId, notes = '') {
  requireEntry(db, parentId); requireEntry(db, childId);
  if (parentId === childId) throw unprocessable('A species cannot be a subspecies of itself.');
  if (ancestors(db, parentId).includes(childId)) throw unprocessable('That would make a loop: the chosen subspecies is already an ancestor of this species.');
  db.run('INSERT INTO Subspecies (SubspeciesEntryId, ParentSpeciesId, Notes) VALUES (?,?,?) ON CONFLICT(SubspeciesEntryId) DO UPDATE SET ParentSpeciesId = excluded.ParentSpeciesId, Notes = excluded.Notes', childId, parentId, notes);
}
const withSummary = (db, rows) => { const s = summaries(db, rows.map((r) => r.id)); return rows.map((r) => ({ ...s.get(r.id), ...r })).filter((r) => r.title); };

export function register(router) {
  const base = '/api/worlds/:wid';

  router.get(`${base}/species/tree`, (ctx) => {
    const db = ctx.db;
    const ids = new Set(db.all("SELECT EntryId AS id FROM Entries WHERE EntryType = 'species' AND Status = 'active'").map((r) => r.id));
    for (const r of db.all('SELECT SubspeciesEntryId AS c, ParentSpeciesId AS p FROM Subspecies')) { ids.add(r.c); ids.add(r.p); }
    const parents = new Map(db.all('SELECT SubspeciesEntryId AS c, ParentSpeciesId AS p FROM Subspecies').map((r) => [r.c, r.p]));
    const sums = summaries(db, [...ids]);
    const direct = new Map(db.all('SELECT SpeciesEntryId AS s, COUNT(*) AS n FROM CharacterSpecies GROUP BY SpeciesEntryId').map((r) => [r.s, r.n]));
    return { items: [...ids].filter((id) => sums.get(id)?.exists !== false && sums.get(id)).map((id) => ({ ...sums.get(id), parentId: parents.get(id) ?? null, members: direct.get(id) || 0 })) };
  });
  router.get(`${base}/species/:id/subspecies`, (ctx) => {
    const db = ctx.db; requireEntry(db, ctx.params.id);
    const rows = ctx.query.deep === '1' ? descendants(db, ctx.params.id) : db.all('SELECT SubspeciesEntryId AS id, 1 AS depth, ParentSpeciesId AS parentId FROM Subspecies WHERE ParentSpeciesId = ?', ctx.params.id);
    return { items: withSummary(db, rows) };
  });
  router.post(`${base}/species/:id/subspecies`, (ctx) => { if (!ctx.body.entryId) throw badRequest('Choose an entry'); ctx.db.tx(() => attach(ctx.db, ctx.params.id, ctx.body.entryId, ctx.body.notes || '')); return { ok: true }; });
  router.post(`${base}/species/:id/subspecies/new`, (ctx) => {
    const db = ctx.db, parent = requireEntry(db, ctx.params.id);
    return { id: db.tx(() => { const id = createEntry(db, { title: ctx.body.title, entryType: ctx.body.entryType || 'species' }); attach(db, parent.EntryId, id); return id; }) };
  });
  router.delete(`${base}/species/:id/subspecies/:cid`, (ctx) => { ctx.db.run('DELETE FROM Subspecies WHERE SubspeciesEntryId = ? AND ParentSpeciesId = ?', ctx.params.cid, ctx.params.id); return { ok: true }; });
  router.get(`${base}/species/:id/parent-chain`, (ctx) => { requireEntry(ctx.db, ctx.params.id); const chain = ancestors(ctx.db, ctx.params.id); const s = summaries(ctx.db, chain); return { items: chain.map((id) => s.get(id)).filter(Boolean) }; });

  // members
  router.get(`${base}/species/:id/members`, (ctx) => {
    const db = ctx.db; requireEntry(db, ctx.params.id);
    const ids = [{ id: ctx.params.id, depth: 0 }, ...(ctx.query.deep === '1' ? descendants(db, ctx.params.id) : [])];
    const out = [];
    for (const sp of ids) for (const r of db.all('SELECT CharacterId AS id, Notes AS notes FROM CharacterSpecies WHERE SpeciesEntryId = ?', sp.id)) out.push({ id: r.id, notes: r.notes, speciesId: sp.id });
    const s = summaries(db, [...out.map((x) => x.id), ...ids.map((x) => x.id)]);
    return { items: out.map((x) => ({ ...s.get(x.id), notes: x.notes, speciesId: x.speciesId, speciesTitle: s.get(x.speciesId)?.title })).filter((x) => x.title) };
  });
  // A character can have several species (hybrids). Each is listed with its full path (Elves › High Elves).
  const speciesOf = (db, id) => {
    const rows = db.all('SELECT SpeciesEntryId AS id, Notes AS notes FROM CharacterSpecies WHERE CharacterId = ? ORDER BY SortOrder, rowid', id);
    const s = summaries(db, rows.flatMap((r) => [r.id, ...ancestors(db, r.id)]));
    return rows.filter((r) => s.get(r.id)).map((r) => ({ ...s.get(r.id), notes: r.notes, path: [...ancestors(db, r.id), r.id].map((x) => s.get(x)?.title).filter(Boolean).join(' › ') }));
  };
  router.get(`${base}/entries/:id/species`, (ctx) => ({ items: speciesOf(ctx.db, ctx.params.id) }));
  router.post(`${base}/entries/:id/species`, (ctx) => {
    const db = ctx.db; requireEntry(db, ctx.params.id);
    const sid = ctx.body.speciesEntryId; if (!sid) throw badRequest('Choose a species');
    requireEntry(db, sid);
    if (sid === ctx.params.id) throw unprocessable('An entry cannot be its own species.');
    const order = (db.value('SELECT MAX(SortOrder) FROM CharacterSpecies WHERE CharacterId = ?', ctx.params.id) ?? -1) + 1;
    db.run('INSERT INTO CharacterSpecies (CharacterId, SpeciesEntryId, Notes, SortOrder) VALUES (?,?,?,?) ON CONFLICT(CharacterId, SpeciesEntryId) DO UPDATE SET Notes = excluded.Notes', ctx.params.id, sid, String(ctx.body.notes || ''), order);
    return { items: speciesOf(db, ctx.params.id) };
  });
  router.patch(`${base}/entries/:id/species/:sid`, (ctx) => { ctx.db.run('UPDATE CharacterSpecies SET Notes = ? WHERE CharacterId = ? AND SpeciesEntryId = ?', String(ctx.body.notes || ''), ctx.params.id, ctx.params.sid); return { ok: true }; });
  router.delete(`${base}/entries/:id/species/:sid`, (ctx) => { ctx.db.run('DELETE FROM CharacterSpecies WHERE CharacterId = ? AND SpeciesEntryId = ?', ctx.params.id, ctx.params.sid); return { items: speciesOf(ctx.db, ctx.params.id) }; });
  void notFound;
}
