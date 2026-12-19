import { newId, nowIso } from '../core/ids.js';
import { badRequest, notFound, conflict, unprocessable } from '../core/errors.js';
import { requireEntry, summaries } from '../infrastructure/entryQueries.js';
import { saveDate, loadDate, deleteDate, rowToDate } from '../infrastructure/dates.js';
import { FAMILY_TYPES, PARENT_TYPES, SPOUSE_TYPES, wouldCreateCycle, derive, ancestors, descendants, siblings, spousesOf } from '../domain/genealogy.js';
import { layout, NODE_W, NODE_H } from '../domain/familyLayout.js';

export const name = 'family';

const LAYOUT_TYPES = ['vertical', 'horizontal', 'compact', 'ancestors', 'descendants'];
const MAX_NODES = 300;

export const loadEdges = (db) => db.all('SELECT FamilyRelationshipId AS id, FromCharacterId AS "from", ToCharacterId AS "to", RelationshipType AS type FROM FamilyRelationships');

function edgeOut(world, r, sum) {
  return { id: r.FamilyRelationshipId, fromId: r.FromCharacterId, toId: r.ToCharacterId, type: r.RelationshipType, from: sum?.get(r.FromCharacterId), to: sum?.get(r.ToCharacterId), startDate: loadDate(world, r.StartDateId), endDate: loadDate(world, r.EndDateId), notes: r.Notes };
}

/** A person's birth date = start date of their earliest biological-parent relationship (the "start" of a parent edge is the child's birth). */
export function birthOf(world, id) {
  const rows = world.db.all("SELECT StartDateId FROM FamilyRelationships WHERE ToCharacterId = ? AND RelationshipType = 'biological_parent' AND StartDateId IS NOT NULL", id);
  let best = null;
  for (const r of rows) { const d = loadDate(world, r.StartDateId); if (d?.sortKey != null && (!best || d.sortKey < best.sortKey)) best = d; }
  return best;
}

function parentAgeWarnings(world, parentId, childId, childBirth) {
  const pb = birthOf(world, parentId);
  const cb = childBirth ?? birthOf(world, childId);
  if (pb && cb && pb.calendarId === cb.calendarId && pb.sortKey >= cb.sortKey) return ['The parent appears to be born on or after the child (' + pb.display + ' vs ' + cb.display + ').'];
  return [];
}

function validateEdge(db, { fromId, toId, type }, ignoreId = null) {
  if (!FAMILY_TYPES.includes(type)) throw badRequest('Unknown family relationship type');
  if (!fromId || !toId) throw badRequest('Choose both characters');
  if (fromId === toId) throw unprocessable('A character cannot be related to themselves');
  requireEntry(db, fromId, 'character'); requireEntry(db, toId, 'character');
  const rows = db.all('SELECT * FROM FamilyRelationships WHERE FamilyRelationshipId <> ?', ignoreId || '');
  if (rows.some((r) => r.FromCharacterId === fromId && r.ToCharacterId === toId && r.RelationshipType === type)) throw conflict('That relationship already exists');
  if (SPOUSE_TYPES.includes(type) && rows.some((r) => SPOUSE_TYPES.includes(r.RelationshipType) && ((r.FromCharacterId === fromId && r.ToCharacterId === toId) || (r.FromCharacterId === toId && r.ToCharacterId === fromId)))) throw conflict('These two characters already have a marriage record. Edit it instead.');
  if (PARENT_TYPES.includes(type)) {
    if (rows.some((r) => PARENT_TYPES.includes(r.RelationshipType) && r.FromCharacterId === fromId && r.ToCharacterId === toId)) throw conflict('That parent relationship already exists');
    const edges = rows.map((r) => ({ from: r.FromCharacterId, to: r.ToCharacterId, type: r.RelationshipType }));
    if (wouldCreateCycle(edges, fromId, toId)) throw unprocessable('That would make someone their own ancestor. Parent relationships cannot form a loop.');
  }
  const warnings = [];
  if (type === 'biological_parent') {
    const n = new Set(rows.filter((r) => r.RelationshipType === 'biological_parent' && r.ToCharacterId === toId).map((r) => r.FromCharacterId));
    if (n.size >= 2) warnings.push('This character now has more than two biological parents.');
  }
  return warnings;
}

// ---------- tree building ----------
function selectIds(edges, { root, type, depth }) {
  const ids = new Set();
  if (root) {
    ids.add(root);
    const walkUp = type !== 'descendants', walkDown = type !== 'ancestors';
    if (walkUp) for (const a of ancestors(edges, root, depth)) ids.add(a.id);
    if (walkDown) for (const d of descendants(edges, root, depth)) ids.add(d.id);
    if (!['ancestors', 'descendants'].includes(type)) { const s = siblings(edges, root); [...s.full, ...s.half].forEach((x) => ids.add(x)); }
    for (const id of [...ids]) for (const sp of spousesOf(edges, id)) ids.add(sp);
  } else {
    for (const e of edges) { ids.add(e.from); ids.add(e.to); }
  }
  return ids;
}

function buildTree(ctx, { root = null, type = 'vertical', depth = 3, dynastyId = null, layoutId = null }) {
  const db = ctx.db, world = ctx.world;
  if (!LAYOUT_TYPES.includes(type)) type = 'vertical';
  depth = Math.min(Math.max(Number(depth) || 3, 1), 12);
  const edges = loadEdges(db);
  if (root) requireEntry(db, root, 'character');
  let ids = selectIds(edges, { root, type, depth });
  if (dynastyId) {
    // A dynasty's tree shows every member and the founder, even when they have no recorded family links yet.
    const members = new Set(db.all('SELECT CharacterEntryId AS id FROM DynastyMembers WHERE DynastyId = ?', dynastyId).map((r) => r.id));
    const founder = db.value('SELECT FounderEntryId FROM Dynasties WHERE DynastyId = ?', dynastyId);
    if (founder) members.add(founder);
    ids = root ? new Set([...ids].filter((i) => members.has(i))) : new Set(members);
  }
  const manual = new Map(), hidden = new Set();
  if (layoutId) {
    for (const n of db.all('SELECT * FROM FamilyTreeNodes WHERE LayoutId = ?', layoutId)) {
      if (!n.IsVisible) hidden.add(n.CharacterId);
      else if (n.PositionX != null && n.PositionY != null) manual.set(n.CharacterId, { x: n.PositionX, y: n.PositionY });
    }
    for (const h of hidden) if (h !== root) ids.delete(h);
  }
  const existing = new Set(db.all("SELECT EntryId FROM Entries WHERE EntryType = 'character'").map((r) => r.EntryId));
  let list = [...ids].filter((i) => existing.has(i)).sort();
  const total = list.length;
  if (list.length > MAX_NODES) list = (root ? [root, ...list.filter((i) => i !== root)] : list).slice(0, MAX_NODES);
  const keep = new Set(list);
  const lay = layout({ ids: list, edges, type });
  const sum = summaries(db, list);
  const dyn = new Map();
  if (list.length) for (const r of db.all('SELECT dm.CharacterEntryId AS cid, d.DynastyId AS id, d.Name AS name FROM DynastyMembers dm JOIN Dynasties d ON d.DynastyId = dm.DynastyId')) {
    if (!keep.has(r.cid)) continue;
    if (!dyn.has(r.cid)) dyn.set(r.cid, new Map());
    dyn.get(r.cid).set(r.id, r.name);
  }
  const nodes = lay.nodes.map((n) => {
    const m = manual.get(n.id);
    const b = birthOf(world, n.id);
    return { ...sum.get(n.id), gen: n.gen, x: m ? m.x : n.x, y: m ? m.y : n.y, manual: !!m, birth: b?.display || null, dynasties: [...(dyn.get(n.id) || [])].map(([id, nm]) => ({ id, name: nm })) };
  });
  const outEdges = edges.filter((e) => keep.has(e.from) && keep.has(e.to)).map((e) => ({ id: e.id, from: e.from, to: e.to, type: e.type }));
  const width = Math.max(0, ...nodes.map((n) => n.x + NODE_W)), height = Math.max(0, ...nodes.map((n) => n.y + NODE_H));
  const hiddenList = hidden.size ? [...summaries(db, [...hidden]).values()] : [];
  return { nodes, edges: outEdges, width, height, nodeW: NODE_W, nodeH: NODE_H, total, truncated: total > list.length, type, root, hidden: hiddenList };
}

const layoutOut = (db, r) => {
  let settings = {}; try { settings = JSON.parse(r.SettingsJson); } catch { /* ignore */ }
  const root = r.RootCharacterId ? requireEntrySafe(db, r.RootCharacterId) : null;
  return { id: r.LayoutId, name: r.Name, rootId: r.RootCharacterId, root, type: r.LayoutType, settings, createdAt: r.CreatedAt, updatedAt: r.UpdatedAt };
};
const requireEntrySafe = (db, id) => summaries(db, [id]).get(id);

export function register(router) {
  const base = '/api/worlds/:wid/family';

  // ---------- relationships ----------
  router.get(`${base}/relationships`, (ctx) => {
    const db = ctx.db, id = ctx.query.characterId;
    const rows = id ? db.all('SELECT * FROM FamilyRelationships WHERE FromCharacterId = ? OR ToCharacterId = ?', id, id) : db.all('SELECT * FROM FamilyRelationships LIMIT 3000');
    const sum = summaries(db, rows.flatMap((r) => [r.FromCharacterId, r.ToCharacterId]));
    return { items: rows.map((r) => edgeOut(ctx.world, r, sum)) };
  });

  router.post(`${base}/relationships`, (ctx) => {
    const db = ctx.db, world = ctx.world, b = ctx.body;
    const warnings = validateEdge(db, b);
    const id = newId();
    db.tx(() => {
      const s = saveDate(world, b.startDate || null), e = saveDate(world, b.endDate || null);
      db.run('INSERT INTO FamilyRelationships (FamilyRelationshipId, FromCharacterId, ToCharacterId, RelationshipType, StartDateId, EndDateId, Notes) VALUES (?,?,?,?,?,?,?)', id, b.fromId, b.toId, b.type, s, e, String(b.notes || '').slice(0, 2000));
    });
    if (b.type === 'biological_parent') warnings.push(...parentAgeWarnings(world, b.fromId, b.toId, null));
    return { id, warnings };
  });

  router.patch(`${base}/relationships/:id`, (ctx) => {
    const db = ctx.db, world = ctx.world, b = ctx.body;
    const r = db.get('SELECT * FROM FamilyRelationships WHERE FamilyRelationshipId = ?', ctx.params.id);
    if (!r) throw notFound('Family relationship');
    const type = b.type || r.RelationshipType;
    const group = (t) => (PARENT_TYPES.includes(t) ? 'parent' : SPOUSE_TYPES.includes(t) ? 'spouse' : t);
    if (group(type) !== group(r.RelationshipType)) throw badRequest('A relationship can only change within its group (parent kinds, or spouse kinds)');
    const warnings = type !== r.RelationshipType ? validateEdge(db, { fromId: r.FromCharacterId, toId: r.ToCharacterId, type }, r.FamilyRelationshipId) : [];
    db.tx(() => {
      let s = r.StartDateId, e = r.EndDateId;
      if ('startDate' in b) s = saveDate(world, b.startDate || null, r.StartDateId);
      if ('endDate' in b) e = saveDate(world, b.endDate || null, r.EndDateId);
      db.run('UPDATE FamilyRelationships SET RelationshipType=?, StartDateId=?, EndDateId=?, Notes=? WHERE FamilyRelationshipId=?', type, s, e, 'notes' in b ? String(b.notes || '').slice(0, 2000) : r.Notes, r.FamilyRelationshipId);
    });
    if (type === 'biological_parent') warnings.push(...parentAgeWarnings(world, r.FromCharacterId, r.ToCharacterId, null));
    return { warnings };
  });

  router.delete(`${base}/relationships/:id`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM FamilyRelationships WHERE FamilyRelationshipId = ?', ctx.params.id);
    if (!r) throw notFound('Family relationship');
    db.tx(() => { db.run('DELETE FROM FamilyRelationships WHERE FamilyRelationshipId = ?', r.FamilyRelationshipId); deleteDate(ctx.world, r.StartDateId); deleteDate(ctx.world, r.EndDateId); });
    return {};
  });

  // ---------- derived family of one character ----------
  router.get(`${base}/characters/:id`, (ctx) => {
    const db = ctx.db, id = ctx.params.id;
    requireEntry(db, id, 'character');
    const edges = loadEdges(db);
    const d = derive(edges, id);
    const mine = edges.filter((e) => e.from === id || e.to === id);
    const all = new Set([id, ...mine.flatMap((e) => [e.from, e.to]), ...d.grandparents, ...d.grandchildren, ...d.siblings.full, ...d.siblings.half]);
    const sum = summaries(db, [...all]);
    const withEdge = (pred, other) => mine.filter(pred).map((e) => ({ edgeId: e.id, type: e.type, other: sum.get(other(e)) }));
    const S = (arr) => arr.map((x) => sum.get(x));
    return {
      parents: withEdge((e) => PARENT_TYPES.includes(e.type) && e.to === id, (e) => e.from),
      children: withEdge((e) => PARENT_TYPES.includes(e.type) && e.from === id, (e) => e.to),
      spouses: withEdge((e) => SPOUSE_TYPES.includes(e.type), (e) => (e.from === id ? e.to : e.from)),
      guardians: withEdge((e) => e.type === 'guardian' && e.to === id, (e) => e.from),
      wards: withEdge((e) => e.type === 'guardian' && e.from === id, (e) => e.to),
      siblings: { full: S(d.siblings.full), half: S(d.siblings.half) },
      grandparents: S(d.grandparents), grandchildren: S(d.grandchildren),
      ancestorCount: d.ancestorCount, descendantCount: d.descendantCount,
      birth: birthOf(ctx.world, id),
    };
  });

  // ---------- tree + layouts ----------
  router.get(`${base}/tree`, (ctx) => buildTree(ctx, { root: ctx.query.root || null, type: ctx.query.type, depth: ctx.query.depth, dynastyId: ctx.query.dynastyId || null }));

  router.get(`${base}/layouts`, (ctx) => ({ items: ctx.db.all('SELECT * FROM FamilyTreeLayouts ORDER BY Name COLLATE NOCASE').map((r) => layoutOut(ctx.db, r)) }));
  router.post(`${base}/layouts`, (ctx) => {
    const db = ctx.db, b = ctx.body;
    if (!b.name?.trim()) throw badRequest('A layout name is required');
    if (b.type && !LAYOUT_TYPES.includes(b.type)) throw badRequest('Unknown layout type');
    if (b.rootId) requireEntry(db, b.rootId, 'character');
    const id = newId(), now = nowIso();
    db.run('INSERT INTO FamilyTreeLayouts (LayoutId, Name, RootCharacterId, LayoutType, SettingsJson, CreatedAt, UpdatedAt) VALUES (?,?,?,?,?,?,?)', id, b.name.trim().slice(0, 120), b.rootId || null, b.type || 'vertical', JSON.stringify(b.settings || {}), now, now);
    return { id };
  });
  router.patch(`${base}/layouts/:id`, (ctx) => {
    const db = ctx.db, b = ctx.body;
    const r = db.get('SELECT * FROM FamilyTreeLayouts WHERE LayoutId = ?', ctx.params.id);
    if (!r) throw notFound('Layout');
    if (b.type && !LAYOUT_TYPES.includes(b.type)) throw badRequest('Unknown layout type');
    if (b.rootId) requireEntry(db, b.rootId, 'character');
    db.run('UPDATE FamilyTreeLayouts SET Name=?, RootCharacterId=?, LayoutType=?, SettingsJson=?, UpdatedAt=? WHERE LayoutId=?',
      b.name?.trim() || r.Name, 'rootId' in b ? b.rootId || null : r.RootCharacterId, b.type || r.LayoutType, 'settings' in b ? JSON.stringify(b.settings || {}) : r.SettingsJson, nowIso(), r.LayoutId);
    return {};
  });
  router.delete(`${base}/layouts/:id`, (ctx) => {
    if (!ctx.db.get('SELECT 1 FROM FamilyTreeLayouts WHERE LayoutId = ?', ctx.params.id)) throw notFound('Layout');
    ctx.db.run('DELETE FROM FamilyTreeLayouts WHERE LayoutId = ?', ctx.params.id); // presentation only: never touches FamilyRelationships
    return {};
  });
  router.get(`${base}/layouts/:id/tree`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM FamilyTreeLayouts WHERE LayoutId = ?', ctx.params.id);
    if (!r) throw notFound('Layout');
    let s = {}; try { s = JSON.parse(r.SettingsJson); } catch { /* ignore */ }
    return buildTree(ctx, { root: r.RootCharacterId, type: r.LayoutType, depth: s.depth, dynastyId: ctx.query.dynastyId || s.dynastyId || null, layoutId: r.LayoutId });
  });
  // positions: [{characterId,x,y}]; reset:true clears manual positions; hide/show: character ids
  router.put(`${base}/layouts/:id/positions`, (ctx) => {
    const db = ctx.db, b = ctx.body, id = ctx.params.id;
    if (!db.get('SELECT 1 FROM FamilyTreeLayouts WHERE LayoutId = ?', id)) throw notFound('Layout');
    db.tx(() => {
      if (b.reset) db.run('UPDATE FamilyTreeNodes SET PositionX = NULL, PositionY = NULL WHERE LayoutId = ?', id);
      const up = (cid, x, y, vis) => {
        if (!db.get("SELECT 1 FROM Entries WHERE EntryId = ? AND EntryType = 'character'", cid)) return;
        db.run(`INSERT INTO FamilyTreeNodes (LayoutId, CharacterId, PositionX, PositionY, IsVisible) VALUES (?,?,?,?,?)
          ON CONFLICT(LayoutId, CharacterId) DO UPDATE SET PositionX = COALESCE(excluded.PositionX, PositionX), PositionY = COALESCE(excluded.PositionY, PositionY), IsVisible = excluded.IsVisible`, id, cid, x, y, vis);
      };
      for (const p of b.positions || []) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw badRequest('Positions must be numbers');
        const cur = db.get('SELECT IsVisible FROM FamilyTreeNodes WHERE LayoutId = ? AND CharacterId = ?', id, p.characterId);
        up(p.characterId, p.x, p.y, cur ? cur.IsVisible : 1);
      }
      for (const c of b.hide || []) { up(c, null, null, 0); db.run('UPDATE FamilyTreeNodes SET IsVisible = 0 WHERE LayoutId = ? AND CharacterId = ?', id, c); }
      for (const c of b.show || []) db.run('UPDATE FamilyTreeNodes SET IsVisible = 1 WHERE LayoutId = ? AND CharacterId = ?', id, c);
      db.run('UPDATE FamilyTreeLayouts SET UpdatedAt = ? WHERE LayoutId = ?', nowIso(), id);
    });
    return {};
  });
}
