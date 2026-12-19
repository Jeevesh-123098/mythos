import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { badRequest, notFound, conflict, requireString } from '../core/errors.js';
import { nowIso } from '../core/ids.js';
import { importAsset, assetAbsPath, requireAsset, assetRow, mimeFor, safeExt, MAX_ASSET_BYTES } from '../infrastructure/assets.js';

export const name = 'assets';

const TYPE_SQL = {
  image: "a.MimeType LIKE 'image/%'",
  audio: "(a.MimeType LIKE 'audio/%' OR a.MimeType LIKE 'video/%')",
  document: "(a.MimeType IN ('application/pdf','application/msword','application/json') OR a.MimeType LIKE 'text/%' OR a.MimeType LIKE 'application/vnd.openxmlformats%')",
};
TYPE_SQL.other = `NOT (${TYPE_SQL.image} OR ${TYPE_SQL.audio} OR ${TYPE_SQL.document})`;

/** Everything that points at an asset (polymorphic references + direct foreign keys), de-duplicated. */
export function usageOf(db, id) {
  const out = new Map();
  const add = (kind, ownerId, label, role = '') => out.set(`${kind}:${ownerId}:${role}`, { kind, id: ownerId, label, role });
  for (const r of db.all('SELECT OwnerType, OwnerId, ReferenceRole FROM AssetReferences WHERE AssetId = ?', id)) {
    let label = r.OwnerType;
    if (r.OwnerType === 'entry') label = db.get('SELECT Title FROM Entries WHERE EntryId = ?', r.OwnerId)?.Title ?? '(deleted entry)';
    else if (r.OwnerType === 'map') label = db.get('SELECT Name FROM Maps WHERE MapId = ?', r.OwnerId)?.Name ?? '(deleted map)';
    add(r.OwnerType, r.OwnerId, label, r.ReferenceRole);
  }
  for (const e of db.all('SELECT EntryId, Title FROM Entries WHERE CoverAssetId = ?', id)) add('entry', e.EntryId, e.Title, 'cover');
  for (const m of db.all('SELECT MapId, Name FROM Maps WHERE AssetId = ?', id)) add('map', m.MapId, m.Name, 'image');
  for (const w of db.all('SELECT WorldId, Name FROM WorldMetadata WHERE CoverAssetId = ?', id)) add('world', w.WorldId, w.Name, 'cover');
  for (const d of db.all('SELECT DynastyId, Name FROM Dynasties WHERE CoatOfArmsAssetId = ?', id)) add('dynasty', d.DynastyId, d.Name, 'coat of arms');
  return [...out.values()];
}

const USAGE_COUNT = `(
  (SELECT COUNT(*) FROM (
     SELECT OwnerType || OwnerId || ReferenceRole AS k FROM AssetReferences WHERE AssetId = a.AssetId
     UNION SELECT 'entry' || EntryId || 'cover' FROM Entries WHERE CoverAssetId = a.AssetId
     UNION SELECT 'map' || MapId || 'image' FROM Maps WHERE AssetId = a.AssetId
     UNION SELECT 'world' || WorldId || 'cover' FROM WorldMetadata WHERE CoverAssetId = a.AssetId
     UNION SELECT 'dynasty' || DynastyId || 'coat of arms' FROM Dynasties WHERE CoatOfArmsAssetId = a.AssetId)))`;

export function register(router) {
  const base = '/api/worlds/:wid/assets';

  // Raw upload: body = file bytes, header X-Filename = encodeURIComponent(original name)
  router.post(base, (ctx) => {
    if (!ctx.raw) throw badRequest('Send the file as the request body');
    const originalName = decodeURIComponent(ctx.req.headers['x-filename'] || 'file');
    const { asset, deduplicated } = importAsset(ctx.world, { buffer: ctx.raw, originalName, mime: ctx.req.headers['content-type'] });
    return { ...asset, deduplicated };
  });

  router.get(base, (ctx) => {
    const q = ctx.query, where = [], p = [];
    if (q.q) { where.push("a.OriginalName LIKE ? ESCAPE '\\'"); p.push(`%${String(q.q).replace(/[\\%_]/g, '\\$&')}%`); }
    if (q.type && TYPE_SQL[q.type]) where.push(TYPE_SQL[q.type]);
    if (q.unused === '1') where.push(`${USAGE_COUNT} = 0`);
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sort = { name: 'a.OriginalName COLLATE NOCASE', size: 'a.SizeBytes', date: 'a.CreatedAt' }[q.sort] || 'a.CreatedAt';
    const dir = q.order === 'asc' ? 'ASC' : q.order === 'desc' ? 'DESC' : (q.sort === 'name' ? 'ASC' : 'DESC');
    const limit = Math.min(Number(q.limit) || 60, 300), offset = Number(q.offset) || 0;
    const total = ctx.db.value(`SELECT COUNT(*) FROM Assets a ${w}`, ...p);
    const rows = ctx.db.all(`SELECT a.*, ${USAGE_COUNT} AS UseCount FROM Assets a ${w} ORDER BY ${sort} ${dir}, a.AssetId LIMIT ? OFFSET ?`, ...p, limit, offset);
    return { total, items: rows.map((r) => ({ ...assetRow(r), usageCount: r.UseCount })) };
  });

  // Consistency scan: unused assets, DB rows whose file is gone, and files on disk that no row knows about.
  router.get(`${base}/scan`, (ctx) => {
    const w = ctx.world, db = w.db;
    const rows = db.all(`SELECT a.*, ${USAGE_COUNT} AS UseCount FROM Assets a`);
    const known = new Set(rows.map((r) => path.basename(r.RelativePath)));
    const onDisk = fs.existsSync(w.assetsDir) ? fs.readdirSync(w.assetsDir) : [];
    return {
      unused: rows.filter((r) => !r.UseCount).map((r) => ({ ...assetRow(r), usageCount: 0 })),
      missingFiles: rows.filter((r) => !fs.existsSync(path.join(w.dir, r.RelativePath))).map(assetRow),
      untrackedFiles: onDisk.filter((f) => !known.has(f) && !f.endsWith('.tmp')),
    };
  });
  router.post(`${base}/scan/cleanup`, (ctx) => {
    const w = ctx.world, known = new Set(w.db.all('SELECT RelativePath FROM Assets').map((r) => path.basename(r.RelativePath)));
    let removed = 0;
    for (const f of fs.existsSync(w.assetsDir) ? fs.readdirSync(w.assetsDir) : []) {
      if (known.has(f)) continue;
      fs.rmSync(path.join(w.assetsDir, f), { force: true }); removed++;
    }
    return { removed };
  });

  router.get(`${base}/:id/file`, (ctx) => {
    const w = ctx.world, r = requireAsset(w, ctx.params.id);
    const abs = assetAbsPath(w, r.RelativePath);
    if (!fs.existsSync(abs)) throw badRequest('The asset file is missing from the world folder');
    return { __file: abs, type: r.MimeType, download: ctx.query.download ? r.OriginalName : undefined };
  });
  router.get(`${base}/:id/usage`, (ctx) => { requireAsset(ctx.world, ctx.params.id); return { items: usageOf(ctx.db, ctx.params.id) }; });
  router.get(`${base}/:id`, (ctx) => ({ ...assetRow(requireAsset(ctx.world, ctx.params.id)), usage: usageOf(ctx.db, ctx.params.id) }));

  router.patch(`${base}/:id`, (ctx) => {
    requireAsset(ctx.world, ctx.params.id);
    const nm = requireString(ctx.body.name, 'Name', { max: 200 });
    if (/[\\/\0]/.test(nm)) throw badRequest('A file name cannot contain slashes');
    ctx.db.run('UPDATE Assets SET OriginalName = ?, UpdatedAt = ? WHERE AssetId = ?', nm, nowIso(), ctx.params.id);
    return assetRow(requireAsset(ctx.world, ctx.params.id));
  });

  // Replace the file but keep the asset id, so every reference keeps working.
  router.post(`${base}/:id/replace`, (ctx) => {
    const w = ctx.world, cur = requireAsset(w, ctx.params.id);
    const buf = ctx.raw;
    if (!buf?.length) throw badRequest('Send the new file as the request body');
    if (buf.length > MAX_ASSET_BYTES) throw badRequest('The file is too large (limit 200 MB)');
    const newName = ctx.req.headers['x-filename'] ? decodeURIComponent(ctx.req.headers['x-filename']).replace(/[\\/\0]/g, '_').slice(0, 200) : cur.OriginalName;
    const ext = safeExt(newName) || safeExt(cur.OriginalName);
    const rel = `Assets/${cur.AssetId}${ext}`;
    const abs = assetAbsPath(w, rel), tmp = `${abs}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, abs);
    if (rel !== cur.RelativePath) fs.rmSync(assetAbsPath(w, cur.RelativePath), { force: true });
    const mime = ctx.req.headers['content-type'] && ctx.req.headers['content-type'] !== 'application/octet-stream' ? ctx.req.headers['content-type'] : mimeFor(newName);
    w.db.tx(() => {
      w.db.run('UPDATE Assets SET OriginalName=?, RelativePath=?, MimeType=?, SizeBytes=?, Hash=?, UpdatedAt=? WHERE AssetId=?', newName, rel, mime, buf.length, createHash('sha256').update(buf).digest('hex'), nowIso(), cur.AssetId);
      const wd = Number(ctx.req.headers['x-width']), ht = Number(ctx.req.headers['x-height']);
      if (wd > 0 && ht > 0) w.db.run('UPDATE Maps SET OriginalWidth = ?, OriginalHeight = ? WHERE AssetId = ?', Math.round(wd), Math.round(ht), cur.AssetId);
    });
    return assetRow(requireAsset(w, cur.AssetId));
  });

  // Delete: maps always block it; other references need force=1 (covers are cleared by the FK, references dropped).
  router.delete(`${base}/:id`, (ctx) => {
    const w = ctx.world, a = requireAsset(w, ctx.params.id);
    const usage = usageOf(w.db, a.AssetId);
    const maps = usage.filter((u) => u.kind === 'map');
    if (maps.length) throw conflict(`This asset is the image of ${maps.length === 1 ? 'the map' : 'maps'} "${maps.map((m) => m.label).join('", "')}". Delete the map first.`, { usage });
    const force = ctx.query.force === '1' || ctx.body?.force === true || ctx.body?.force === 1;
    if (usage.length && !force) throw conflict(`This asset is used in ${usage.length} place${usage.length === 1 ? '' : 's'}. Deleting it will remove those images/references.`, { usage });
    w.db.tx(() => { w.db.run('DELETE FROM Assets WHERE AssetId = ?', a.AssetId); });
    fs.rmSync(assetAbsPath(w, a.RelativePath), { force: true });
    return { deleted: true, affected: usage.length };
  });
}
