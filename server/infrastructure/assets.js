import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { newId, nowIso } from '../core/ids.js';
import { badRequest, notFound } from '../core/errors.js';

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json', '.csv': 'text/csv',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.zip': 'application/zip',
};
export const MAX_ASSET_BYTES = 200 * 1024 * 1024;

export function safeExt(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}
export const mimeFor = (name) => MIME[safeExt(name)] || 'application/octet-stream';

/**
 * Stores a binary in <world>/Assets/<uuid><ext>. Identical content (SHA-256) is de-duplicated.
 * The registry keeps a stable AssetId and a world-RELATIVE path, so world folders can be moved.
 */
export function importAsset(world, { buffer, originalName, mime }) {
  if (!buffer?.length) throw badRequest('The file is empty');
  if (buffer.length > MAX_ASSET_BYTES) throw badRequest('The file is too large (limit 200 MB)');
  const hash = createHash('sha256').update(buffer).digest('hex');
  const existing = world.db.get('SELECT * FROM Assets WHERE Hash = ? AND SizeBytes = ?', hash, buffer.length);
  if (existing && fs.existsSync(path.join(world.dir, existing.RelativePath))) return { asset: assetRow(existing), deduplicated: true };
  const id = newId();
  const name = String(originalName || 'file').replace(/[\\/\0]/g, '_').slice(0, 200) || 'file';
  const rel = `Assets/${id}${safeExt(name)}`;
  const abs = path.join(world.dir, rel);
  const tmp = abs + '.tmp';
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, abs);
  const now = nowIso();
  try {
    world.db.run('INSERT INTO Assets (AssetId, OriginalName, RelativePath, MimeType, SizeBytes, Hash, CreatedAt, UpdatedAt) VALUES (?,?,?,?,?,?,?,?)', id, name, rel, mime && mime !== 'application/octet-stream' ? mime : mimeFor(name), buffer.length, hash, now, now);
  } catch (e) { fs.rmSync(abs, { force: true }); throw e; }
  return { asset: assetRow(world.db.get('SELECT * FROM Assets WHERE AssetId = ?', id)), deduplicated: false };
}

export const assetRow = (r) => ({ id: r.AssetId, name: r.OriginalName, path: r.RelativePath, mime: r.MimeType, size: r.SizeBytes, hash: r.Hash, createdAt: r.CreatedAt, updatedAt: r.UpdatedAt });

/** Resolve an asset to an absolute path, refusing anything outside <world>/Assets (path traversal guard). */
export function assetAbsPath(world, rel) {
  const abs = path.resolve(world.dir, rel);
  const root = path.resolve(world.assetsDir) + path.sep;
  if (!abs.startsWith(root)) throw badRequest('Invalid asset path');
  return abs;
}
export function requireAsset(world, id) {
  const r = world.db.get('SELECT * FROM Assets WHERE AssetId = ?', id);
  if (!r) throw notFound('Asset');
  return r;
}

/** Replace the set of references from one owner (e.g. an entry body) with the given asset ids. */
export function syncAssetRefs(db, ownerType, ownerId, role, assetIds) {
  db.run('DELETE FROM AssetReferences WHERE OwnerType = ? AND OwnerId = ? AND ReferenceRole = ?', ownerType, ownerId, role);
  for (const a of assetIds) if (db.get('SELECT 1 FROM Assets WHERE AssetId = ?', a)) db.run('INSERT OR IGNORE INTO AssetReferences (AssetId, OwnerType, OwnerId, ReferenceRole) VALUES (?,?,?,?)', a, ownerType, ownerId, role);
}
