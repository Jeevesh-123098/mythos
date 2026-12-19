import { newId, nowIso } from '../core/ids.js';
import { badRequest, notFound, conflict, requireString, unprocessable } from '../core/errors.js';
import { requireEntry, summaries } from '../infrastructure/entryQueries.js';
import { saveDate, loadDate, deleteDate } from '../infrastructure/dates.js';
import { placeholders } from '../core/sqlite.js';
import { FAMILY_TYPES } from '../domain/genealogy.js';

export const name = 'relationships';

const typeOut = (r) => ({ id: r.RelationshipTypeId, name: r.Name, inverseName: r.InverseName, symmetric: !!r.IsSymmetric, appliesTo: r.AppliesTo, builtIn: !!r.IsBuiltIn });

function relOut(world, r, forId, sum) {
  const out = r.SourceEntryId === forId;
  const t = world.db.get('SELECT * FROM RelationshipTypes WHERE RelationshipTypeId = ?', r.RelationshipTypeId);
  const otherId = out ? r.TargetEntryId : r.SourceEntryId;
  return {
    id: r.RelationshipId, direction: out ? 'out' : 'in', typeId: t.RelationshipTypeId,
    label: t.IsSymmetric || out ? t.Name : t.InverseName,
    other: sum.get(otherId), description: r.Description, startDate: loadDate(world, r.StartDateId), endDate: loadDate(world, r.EndDateId),
    sourceId: r.SourceEntryId, targetId: r.TargetEntryId,
  };
}

const FAMILY_LABEL = { biological_parent: 'Parent of', adoptive_parent: 'Adoptive parent of', guardian: 'Guardian of', spouse: 'Spouse of', former_spouse: 'Former spouse of' };
const FAMILY_INVERSE = { biological_parent: 'Child of', adoptive_parent: 'Adopted child of', guardian: 'Ward of', spouse: 'Spouse of', former_spouse: 'Former spouse of' };

export function register(router) {
  const base = '/api/worlds/:wid';

  // ---------- relationship types ----------
  router.get(`${base}/relationship-types`, (ctx) => ({ items: ctx.db.all('SELECT * FROM RelationshipTypes ORDER BY IsBuiltIn DESC, Name COLLATE NOCASE').map(typeOut) }));
  router.post(`${base}/relationship-types`, (ctx) => {
    const nm = requireString(ctx.body.name, 'Name', { max: 80 });
    const sym = !!ctx.body.symmetric;
    const inv = sym ? nm : requireString(ctx.body.inverseName ?? '', 'Inverse name', { max: 80 });
    const id = newId();
    ctx.db.run('INSERT INTO RelationshipTypes (RelationshipTypeId, Name, InverseName, IsSymmetric, AppliesTo, IsBuiltIn) VALUES (?,?,?,?,?,0)', id, nm, inv, sym, String(ctx.body.appliesTo || '').slice(0, 80));
    return { id };
  });
  router.patch(`${base}/relationship-types/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM RelationshipTypes WHERE RelationshipTypeId = ?', ctx.params.id);
    if (!r) throw notFound('Relationship type');
    if (r.IsBuiltIn) throw conflict('Built-in relationship types cannot be edited');
    const b = ctx.body;
    const sym = 'symmetric' in b ? !!b.symmetric : !!r.IsSymmetric;
    const nm = 'name' in b ? requireString(b.name, 'Name', { max: 80 }) : r.Name;
    ctx.db.run('UPDATE RelationshipTypes SET Name=?, InverseName=?, IsSymmetric=? WHERE RelationshipTypeId=?', nm, sym ? nm : requireString('inverseName' in b ? b.inverseName : r.InverseName, 'Inverse name', { max: 80 }), sym, r.RelationshipTypeId);
    return {};
  });
  router.delete(`${base}/relationship-types/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM RelationshipTypes WHERE RelationshipTypeId = ?', ctx.params.id);
    if (!r) throw notFound('Relationship type');
    if (r.IsBuiltIn) throw conflict('Built-in relationship types cannot be deleted');
    const used = ctx.db.value('SELECT COUNT(*) FROM Relationships WHERE RelationshipTypeId = ?', r.RelationshipTypeId);
    if (used) throw conflict(`This type is used by ${used} relationship(s). Remove them first.`);
    ctx.db.run('DELETE FROM RelationshipTypes WHERE RelationshipTypeId = ?', r.RelationshipTypeId);
    return {};
  });

  // ---------- relationships ----------
  router.get(`${base}/relationships`, (ctx) => {
    const db = ctx.db, id = ctx.query.entryId;
    if (!id) throw badRequest('entryId is required');
    requireEntry(db, id);
    const rows = db.all('SELECT * FROM Relationships WHERE SourceEntryId = ? OR TargetEntryId = ? ORDER BY CreatedAt', id, id);
    const sum = summaries(db, rows.flatMap((r) => [r.SourceEntryId, r.TargetEntryId]));
    return { items: rows.map((r) => relOut(ctx.world, r, id, sum)) };
  });

  router.post(`${base}/relationships`, (ctx) => {
    const db = ctx.db, world = ctx.world, b = ctx.body;
    if (!b.sourceId || !b.targetId) throw badRequest('Choose both entries');
    if (b.sourceId === b.targetId) throw unprocessable('An entry cannot be related to itself');
    requireEntry(db, b.sourceId); requireEntry(db, b.targetId);
    const t = db.get('SELECT * FROM RelationshipTypes WHERE RelationshipTypeId = ?', b.typeId);
    if (!t) throw notFound('Relationship type');
    const dup = db.get('SELECT 1 FROM Relationships WHERE SourceEntryId=? AND TargetEntryId=? AND RelationshipTypeId=?', b.sourceId, b.targetId, t.RelationshipTypeId)
      || (t.IsSymmetric && db.get('SELECT 1 FROM Relationships WHERE SourceEntryId=? AND TargetEntryId=? AND RelationshipTypeId=?', b.targetId, b.sourceId, t.RelationshipTypeId));
    if (dup) throw conflict('That relationship already exists');
    const id = newId();
    db.tx(() => {
      const s = saveDate(world, b.startDate || null), e = saveDate(world, b.endDate || null);
      db.run('INSERT INTO Relationships (RelationshipId, SourceEntryId, TargetEntryId, RelationshipTypeId, Description, StartDateId, EndDateId, CreatedAt) VALUES (?,?,?,?,?,?,?,?)',
        id, b.sourceId, b.targetId, t.RelationshipTypeId, String(b.description || '').slice(0, 2000), s, e, nowIso());
    });
    return { id };
  });

  router.patch(`${base}/relationships/:id`, (ctx) => {
    const db = ctx.db, world = ctx.world, b = ctx.body;
    const r = db.get('SELECT * FROM Relationships WHERE RelationshipId = ?', ctx.params.id);
    if (!r) throw notFound('Relationship');
    db.tx(() => {
      let s = r.StartDateId, e = r.EndDateId;
      if ('startDate' in b) s = saveDate(world, b.startDate || null, r.StartDateId);
      if ('endDate' in b) e = saveDate(world, b.endDate || null, r.EndDateId);
      db.run('UPDATE Relationships SET Description=?, StartDateId=?, EndDateId=? WHERE RelationshipId=?', 'description' in b ? String(b.description || '').slice(0, 2000) : r.Description, s, e, r.RelationshipId);
    });
    return {};
  });
  router.delete(`${base}/relationships/:id`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM Relationships WHERE RelationshipId = ?', ctx.params.id);
    if (!r) throw notFound('Relationship');
    db.tx(() => { db.run('DELETE FROM Relationships WHERE RelationshipId = ?', r.RelationshipId); deleteDate(ctx.world, r.StartDateId); deleteDate(ctx.world, r.EndDateId); });
    return {};
  });

  // ---------- graph ----------
  // GET /graph?root=<entryId>&depth=1..4&types=<relTypeIds csv>&entryTypes=<csv>&family=0|1&limit=<n>
  router.get(`${base}/graph`, (ctx) => {
    const db = ctx.db, q = ctx.query;
    const depth = Math.min(Math.max(Number(q.depth) || 2, 1), 4);
    const limit = Math.min(Math.max(Number(q.limit) || 150, 10), 1000);
    const typeFilter = q.types ? new Set(q.types.split(',').filter(Boolean)) : null;
    const entryTypeFilter = q.entryTypes ? new Set(q.entryTypes.split(',').filter(Boolean)) : null;
    const includeFamily = q.family !== '0';
    const labels = new Map(db.all('SELECT * FROM RelationshipTypes').map((t) => [t.RelationshipTypeId, t]));
    // edges: all relationships (+ family) so BFS can run in memory.
    let edges = db.all('SELECT RelationshipId AS id, SourceEntryId AS s, TargetEntryId AS t, RelationshipTypeId AS typeId FROM Relationships')
      .filter((e) => !typeFilter || typeFilter.has(e.typeId)).map((e) => ({ ...e, kind: 'rel', label: labels.get(e.typeId)?.Name || '' }));
    if (includeFamily && (!typeFilter || typeFilter.has('family'))) {
      edges = edges.concat(db.all('SELECT FamilyRelationshipId AS id, FromCharacterId AS s, ToCharacterId AS t, RelationshipType AS typeId FROM FamilyRelationships').map((e) => ({ ...e, kind: 'family', label: FAMILY_LABEL[e.typeId] })));
    }
    const adj = new Map();
    for (const e of edges) { for (const [a, b] of [[e.s, e.t], [e.t, e.s]]) { if (!adj.has(a)) adj.set(a, []); adj.get(a).push(b); } }
    const depthOf = new Map();
    if (q.root) {
      requireEntry(db, q.root);
      depthOf.set(q.root, 0);
      let frontier = [q.root];
      for (let d = 1; d <= depth; d++) {
        const next = [];
        for (const x of frontier) for (const y of adj.get(x) || []) if (!depthOf.has(y)) { depthOf.set(y, d); next.push(y); }
        frontier = next;
      }
    } else {
      const ranked = [...adj].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, limit);
      for (const [id] of ranked) depthOf.set(id, 1);
    }
    let ids = [...depthOf.keys()];
    const sum = summaries(db, ids);
    if (entryTypeFilter) ids = ids.filter((i) => i === q.root || entryTypeFilter.has(sum.get(i).type));
    ids = ids.filter((i) => sum.get(i).exists);
    ids.sort((a, b) => depthOf.get(a) - depthOf.get(b) || a.localeCompare(b));
    const total = ids.length;
    ids = ids.slice(0, limit);
    const keep = new Set(ids);
    const outEdges = edges.filter((e) => keep.has(e.s) && keep.has(e.t)).map((e) => ({ id: e.id, source: e.s, target: e.t, label: e.label, kind: e.kind, typeId: e.typeId }));
    return {
      nodes: ids.map((i) => ({ ...sum.get(i), depth: depthOf.get(i) })), edges: outEdges, total, truncated: total > ids.length, limit,
      types: [...labels.values()].map(typeOut), familyTypes: FAMILY_TYPES.map((t) => ({ id: t, name: FAMILY_LABEL[t], inverseName: FAMILY_INVERSE[t] })),
    };
  });
}
