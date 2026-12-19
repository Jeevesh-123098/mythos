import { newId } from '../core/ids.js';
import { badRequest, notFound, requireString } from '../core/errors.js';
import { syncAssetRefs } from '../infrastructure/assets.js';
import { summaries } from '../infrastructure/entryQueries.js';

export const name = 'maps';
const MAP_TYPES = ['world', 'continent', 'kingdom', 'province', 'city', 'building', 'interior'];

const mapRow = (r) => ({ id: r.MapId, name: r.Name, assetId: r.AssetId, description: r.Description, mapType: r.MapType, width: r.OriginalWidth, height: r.OriginalHeight, markerCount: r.MarkerCount });

function markersOf(db, mapId) {
  const rows = db.all('SELECT * FROM MapMarkers WHERE MapId = ? ORDER BY Name COLLATE NOCASE', mapId);
  const links = db.all('SELECT * FROM MapMarkerEntries WHERE MarkerId IN (SELECT MarkerId FROM MapMarkers WHERE MapId = ?)', mapId);
  const sums = summaries(db, links.map((l) => l.EntryId));
  return rows.map((m) => ({
    id: m.MarkerId, name: m.Name, type: m.MarkerType, icon: m.Icon, x: m.NormalizedX, y: m.NormalizedY, description: m.Description,
    entries: links.filter((l) => l.MarkerId === m.MarkerId).map((l) => ({ ...sums.get(l.EntryId), role: l.LinkRole })),
  }));
}

function requireMap(db, id) {
  const r = db.get('SELECT m.*, (SELECT COUNT(*) FROM MapMarkers k WHERE k.MapId = m.MapId) AS MarkerCount FROM Maps m WHERE m.MapId = ?', id);
  if (!r) throw notFound('Map');
  return r;
}
function coord(v, label) {
  const n = Number(v);
  if (v === null || v === '' || !Number.isFinite(n) || n < 0 || n > 1) throw badRequest(`${label} must be a number between 0 and 1`);
  return n;
}
function dims(b, req = false) {
  const w = Number(b.width), h = Number(b.height);
  if (req || b.width != null || b.height != null) {
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw badRequest('The map image dimensions must be positive whole numbers');
  }
  return { w, h };
}
function requireImageAsset(db, assetId) {
  const a = db.get('SELECT * FROM Assets WHERE AssetId = ?', assetId);
  if (!a) throw notFound('Asset');
  if (!a.MimeType.startsWith('image/')) throw badRequest('A map must use an image file');
  return a;
}
function setMarkerEntries(db, markerId, entries) {
  db.run('DELETE FROM MapMarkerEntries WHERE MarkerId = ?', markerId);
  for (const e of entries || []) {
    if (!db.get('SELECT 1 FROM Entries WHERE EntryId = ?', e.entryId)) throw notFound('Linked entry');
    db.run('INSERT OR IGNORE INTO MapMarkerEntries (MarkerId, EntryId, LinkRole) VALUES (?,?,?)', markerId, e.entryId, String(e.role || '').slice(0, 80));
  }
}

export function register(router) {
  const base = '/api/worlds/:wid';

  router.get(`${base}/maps`, (ctx) => ({
    items: ctx.db.all('SELECT m.*, (SELECT COUNT(*) FROM MapMarkers k WHERE k.MapId = m.MapId) AS MarkerCount FROM Maps m ORDER BY m.Name COLLATE NOCASE').map(mapRow),
  }));

  router.post(`${base}/maps`, (ctx) => {
    const db = ctx.db, b = ctx.body;
    const nm = requireString(b.name, 'Map name', { max: 200 });
    const type = b.mapType || 'world';
    if (!MAP_TYPES.includes(type)) throw badRequest('Unknown map type');
    requireImageAsset(db, b.assetId);
    const { w, h } = dims(b, true);
    const id = newId();
    db.tx(() => {
      db.run('INSERT INTO Maps (MapId, Name, AssetId, Description, MapType, OriginalWidth, OriginalHeight) VALUES (?,?,?,?,?,?,?)', id, nm, b.assetId, String(b.description || '').slice(0, 5000), type, w, h);
      syncAssetRefs(db, 'map', id, 'image', [b.assetId]);
    });
    return { id };
  });

  router.get(`${base}/maps/:id`, (ctx) => ({ ...mapRow(requireMap(ctx.db, ctx.params.id)), markers: markersOf(ctx.db, ctx.params.id) }));

  router.patch(`${base}/maps/:id`, (ctx) => {
    const db = ctx.db, id = ctx.params.id, b = ctx.body, cur = requireMap(db, id);
    db.tx(() => {
      if ('name' in b) db.run('UPDATE Maps SET Name = ? WHERE MapId = ?', requireString(b.name, 'Map name', { max: 200 }), id);
      if ('description' in b) db.run('UPDATE Maps SET Description = ? WHERE MapId = ?', String(b.description || '').slice(0, 5000), id);
      if ('mapType' in b) { if (!MAP_TYPES.includes(b.mapType)) throw badRequest('Unknown map type'); db.run('UPDATE Maps SET MapType = ? WHERE MapId = ?', b.mapType, id); }
      if (b.assetId && b.assetId !== cur.AssetId) {
        requireImageAsset(db, b.assetId);
        const { w, h } = dims(b, true);
        db.run('UPDATE Maps SET AssetId = ?, OriginalWidth = ?, OriginalHeight = ? WHERE MapId = ?', b.assetId, w, h, id);
        syncAssetRefs(db, 'map', id, 'image', [b.assetId]);
      } else if (b.width != null || b.height != null) {
        const { w, h } = dims(b, true);
        db.run('UPDATE Maps SET OriginalWidth = ?, OriginalHeight = ? WHERE MapId = ?', w, h, id);
      }
    });
    return { ...mapRow(requireMap(db, id)), markers: markersOf(db, id) };
  });

  // Deleting a map removes its markers but keeps the image in the asset library.
  router.delete(`${base}/maps/:id`, (ctx) => {
    const db = ctx.db;
    requireMap(db, ctx.params.id);
    db.tx(() => { db.run("DELETE FROM AssetReferences WHERE OwnerType = 'map' AND OwnerId = ?", ctx.params.id); db.run('DELETE FROM Maps WHERE MapId = ?', ctx.params.id); });
    return { deleted: true };
  });

  router.post(`${base}/maps/:id/markers`, (ctx) => {
    const db = ctx.db, b = ctx.body;
    requireMap(db, ctx.params.id);
    const nm = requireString(b.name, 'Marker name', { max: 200 });
    const x = coord(b.x, 'X position'), y = coord(b.y, 'Y position');
    const id = newId();
    db.tx(() => {
      db.run('INSERT INTO MapMarkers (MarkerId, MapId, Name, MarkerType, Icon, NormalizedX, NormalizedY, Description) VALUES (?,?,?,?,?,?,?,?)', id, ctx.params.id, nm, String(b.markerType || 'place').slice(0, 40), String(b.icon || '📍').slice(0, 8), x, y, String(b.description || '').slice(0, 5000));
      setMarkerEntries(db, id, b.entries);
    });
    return { id };
  });

  router.patch(`${base}/maps/:id/markers/:mid`, (ctx) => {
    const db = ctx.db, b = ctx.body, { id, mid } = ctx.params;
    const m = db.get('SELECT * FROM MapMarkers WHERE MarkerId = ? AND MapId = ?', mid, id);
    if (!m) throw notFound('Marker');
    db.tx(() => {
      db.run('UPDATE MapMarkers SET Name=?, MarkerType=?, Icon=?, NormalizedX=?, NormalizedY=?, Description=? WHERE MarkerId=?',
        'name' in b ? requireString(b.name, 'Marker name', { max: 200 }) : m.Name,
        'markerType' in b ? String(b.markerType).slice(0, 40) : m.MarkerType,
        'icon' in b ? String(b.icon).slice(0, 8) : m.Icon,
        'x' in b ? coord(b.x, 'X position') : m.NormalizedX,
        'y' in b ? coord(b.y, 'Y position') : m.NormalizedY,
        'description' in b ? String(b.description || '').slice(0, 5000) : m.Description, mid);
      if ('entries' in b) setMarkerEntries(db, mid, b.entries);
    });
    return markersOf(db, id).find((x) => x.id === mid);
  });

  router.delete(`${base}/maps/:id/markers/:mid`, (ctx) => {
    if (!ctx.db.get('SELECT 1 FROM MapMarkers WHERE MarkerId = ? AND MapId = ?', ctx.params.mid, ctx.params.id)) throw notFound('Marker');
    ctx.db.run('DELETE FROM MapMarkers WHERE MarkerId = ?', ctx.params.mid);
    return { deleted: true };
  });

  // For the entry inspector: where does this entry appear on a map?
  router.get(`${base}/entries/:entryId/maps`, (ctx) => ({
    items: ctx.db.all(`SELECT m.MapId AS mapId, m.Name AS mapName, k.MarkerId AS markerId, k.Name AS markerName, l.LinkRole AS role
      FROM MapMarkerEntries l JOIN MapMarkers k ON k.MarkerId = l.MarkerId JOIN Maps m ON m.MapId = k.MapId WHERE l.EntryId = ? ORDER BY m.Name COLLATE NOCASE`, ctx.params.entryId),
  }));
}
