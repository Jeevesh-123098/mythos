import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ZipWriter, readZip, extractZip, isSafeRelativePath } from '../core/zip.js';
import { Db } from '../core/sqlite.js';
import { HttpError, badRequest, notFound } from '../core/errors.js';
import { newId, nowIso } from '../core/ids.js';
import { APP_VERSION } from '../config.js';
import { WORLD_SCHEMA_VERSION, WORLD_MIGRATIONS, checkIntegrity, openMigrated } from './migrate.js';

/**
 * Backup archive = zip { manifest.json, world.db (consistent VACUUM INTO snapshot), Assets/* }.
 * manifest.files lists every other entry with size + sha256, so tampering/corruption is detectable.
 */
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const safeName = (s) => (String(s).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'world');
const stamp = () => nowIso().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
export const BACKUP_NAME_RE = /^[A-Za-z0-9._-]+\.zip$/;

export function backupPath(world, name) {
  if (!BACKUP_NAME_RE.test(name || '') || name.includes('..')) throw badRequest('Invalid backup name');
  return path.join(world.backupsDir, name);
}

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

/** Writes the archive to destFile (via .tmp + rename). Returns the manifest. */
export function buildArchive(world, destFile, reason) {
  const work = tmpDir('mythos-snap-');
  try {
    const snap = path.join(work, 'world.db');
    world.db.snapshotTo(snap);
    const snapDb = new Db(snap);
    let counts, schemaVersion;
    try {
      schemaVersion = snapDb.value('PRAGMA user_version');
      const c = (t) => snapDb.value(`SELECT COUNT(*) FROM ${t}`);
      counts = { entries: c('Entries'), assets: c('Assets'), maps: c('Maps'), events: c('HistoricalEvents'), relationships: c('Relationships') + c('FamilyRelationships') };
    } finally { snapDb.close(); }
    const files = [{ path: 'world.db', buf: fs.readFileSync(snap) }];
    if (fs.existsSync(world.assetsDir)) {
      for (const f of fs.readdirSync(world.assetsDir)) {
        const abs = path.join(world.assetsDir, f);
        if (f.endsWith('.tmp') || !fs.statSync(abs).isFile()) continue;
        files.push({ path: `Assets/${f}`, buf: fs.readFileSync(abs) });
      }
    }
    const meta = world.db.get('SELECT WorldId, Name FROM WorldMetadata');
    const manifest = {
      app: 'Mythos', version: APP_VERSION, schemaVersion, worldId: meta.WorldId, worldName: meta.Name, createdAt: nowIso(), reason, counts,
      files: files.map((f) => ({ path: f.path, size: f.buf.length, sha256: sha256(f.buf) })),
    };
    const tmp = destFile + '.tmp';
    const zip = new ZipWriter(tmp);
    try {
      zip.addBuffer('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
      for (const f of files) zip.addBuffer(f.path, f.buf);
      zip.close();
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
    fs.renameSync(tmp, destFile);
    return manifest;
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

/** Full verification: zip structure, manifest, hashes, schema version, SQLite integrity + foreign keys. */
export function verifyArchive(file) {
  const problems = [];
  let manifest = null;
  let entries;
  try { entries = readZip(file); } catch (e) { return { ok: false, problems: [e.message || 'Not a valid zip archive'], manifest: null }; }
  const byName = new Map(entries.map((e) => [e.name, e]));
  for (const e of entries) if (!isSafeRelativePath(e.name)) problems.push(`Unsafe path in archive: ${e.name}`);
  try {
    const m = byName.get('manifest.json');
    if (!m) throw new Error('manifest.json is missing');
    manifest = JSON.parse(m.read().toString('utf8'));
  } catch (e) { return { ok: false, problems: [...problems, `Manifest problem: ${e.message}`], manifest: null }; }
  if (manifest.app !== 'Mythos') problems.push('This archive was not created by Mythos');
  if (!Number.isInteger(manifest.schemaVersion)) problems.push('Manifest has no schema version');
  else if (manifest.schemaVersion > WORLD_SCHEMA_VERSION) problems.push(`This backup was made by a newer Mythos (schema ${manifest.schemaVersion}; this app supports ${WORLD_SCHEMA_VERSION}). Update Mythos first.`);
  if (!Array.isArray(manifest.files) || !manifest.files.some((f) => f.path === 'world.db')) problems.push('The archive does not contain world.db');
  const listed = new Set();
  for (const f of manifest.files || []) {
    listed.add(f.path);
    const e = byName.get(f.path);
    if (!e) { problems.push(`Missing file: ${f.path}`); continue; }
    try {
      const buf = e.read();
      if (buf.length !== f.size) problems.push(`Size mismatch: ${f.path}`);
      else if (sha256(buf) !== f.sha256) problems.push(`Checksum mismatch: ${f.path}`);
    } catch (err) { problems.push(err.message); }
  }
  for (const e of entries) if (!e.isDir && e.name !== 'manifest.json' && !listed.has(e.name)) problems.push(`Unlisted file in archive: ${e.name}`);
  if (!problems.length) {
    const work = tmpDir('mythos-verify-');
    try {
      const dbFile = path.join(work, 'world.db');
      fs.writeFileSync(dbFile, byName.get('world.db').read());
      const db = new Db(dbFile);
      try {
        const v = db.value('PRAGMA user_version');
        if (v > WORLD_SCHEMA_VERSION) problems.push(`Database schema ${v} is newer than supported (${WORLD_SCHEMA_VERSION})`);
        problems.push(...checkIntegrity(db));
        if (!db.get('SELECT WorldId FROM WorldMetadata')) problems.push('Database has no world metadata');
      } catch (e) { problems.push(`Database cannot be read: ${e.message}`); } finally { db.close(); }
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }
  return { ok: problems.length === 0, problems, manifest };
}

const verifyCache = new Map();
export function cachedVerify(file) {
  const st = fs.statSync(file);
  const key = `${file}:${st.mtimeMs}:${st.size}`;
  return verifyCache.get(key) ?? null;
}

export function createBackup(app, world, reason = 'manual') {
  fs.mkdirSync(world.backupsDir, { recursive: true });
  let name = `${reason}-${safeName(world.name)}-${stamp()}.zip`, n = 2;
  while (fs.existsSync(path.join(world.backupsDir, name))) name = `${reason}-${safeName(world.name)}-${stamp()}-${n++}.zip`;
  const file = path.join(world.backupsDir, name);
  const manifest = buildArchive(world, file, reason);
  const v = verifyArchive(file);
  if (!v.ok) {
    fs.rmSync(file, { force: true });
    app.logger.error('backup failed verification', { world: world.id, problems: v.problems });
    throw new HttpError(500, 'backup_failed', 'The backup could not be verified and was discarded. Your data is unchanged.', v.problems);
  }
  const st = fs.statSync(file);
  verifyCache.set(`${file}:${st.mtimeMs}:${st.size}`, { ok: true, at: nowIso() });
  try { app.globalDb.run('INSERT INTO AppBackups (BackupId, WorldId, CreatedAt, Path, SizeBytes, Status) VALUES (?,?,?,?,?,?)', newId(), world.id, manifest.createdAt, file, st.size, 'verified'); } catch { /* informational only */ }
  app.logger.info('backup created', { world: world.id, name, reason, size: st.size });
  if (reason === 'auto') pruneAuto(app, world);
  return describe(file);
}

function describe(file) {
  const st = fs.statSync(file);
  let manifest = null;
  try { const m = readZip(file).find((e) => e.name === 'manifest.json'); manifest = m ? JSON.parse(m.read().toString('utf8')) : null; } catch { /* invalid */ }
  const cached = cachedVerify(file);
  const name = path.basename(file);
  return { name, size: st.size, createdAt: manifest?.createdAt || st.mtime.toISOString(), reason: manifest?.reason || name.split('-')[0], counts: manifest?.counts || null, worldName: manifest?.worldName || null, schemaVersion: manifest?.schemaVersion ?? null, readable: !!manifest, verified: cached ? cached.ok : null, verifiedAt: cached?.at ?? null };
}

export function listBackups(world) {
  if (!fs.existsSync(world.backupsDir)) return [];
  return fs.readdirSync(world.backupsDir).filter((f) => BACKUP_NAME_RE.test(f)).map((f) => describe(path.join(world.backupsDir, f))).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export function verifyBackup(world, name) {
  const file = backupPath(world, name);
  if (!fs.existsSync(file)) throw notFound('Backup');
  const r = verifyArchive(file);
  const st = fs.statSync(file);
  verifyCache.set(`${file}:${st.mtimeMs}:${st.size}`, { ok: r.ok, at: nowIso() });
  return { ok: r.ok, problems: r.problems };
}

export function pruneAuto(app, world) {
  const keep = Math.max(1, Number(app.getSettings().backupRetention) || 10);
  const autos = listBackups(world).filter((b) => b.name.startsWith('auto-'));
  for (const b of autos.slice(keep)) { try { fs.rmSync(path.join(world.backupsDir, b.name), { force: true }); } catch { /* ignore */ } }
}

export function deleteBackup(app, world, name) {
  const file = backupPath(world, name);
  if (!fs.existsSync(file)) throw notFound('Backup');
  fs.rmSync(file, { force: true });
  try { app.globalDb.run('DELETE FROM AppBackups WHERE Path = ?', file); } catch { /* ignore */ }
}

function assertVerified(file) {
  const v = verifyArchive(file);
  if (!v.ok) throw new HttpError(422, 'bad_backup', 'This archive failed verification and was not restored. Nothing was changed.', v.problems);
  return v.manifest;
}

/** Restore an archive as a brand-new world (fresh WorldId). Returns the new world id. */
export function restoreAsNew(app, file, { suffix = ' (restored)' } = {}) {
  const manifest = assertVerified(file);
  const tmp = path.join(app.worldsDir, `.restore-${Date.now()}-${newId().slice(0, 6)}`);
  let dir = null;
  try {
    fs.mkdirSync(tmp, { recursive: true });
    extractZip(file, tmp);
    fs.rmSync(path.join(tmp, 'manifest.json'), { force: true });
    for (const d of ['Assets', 'Backups', 'Exports']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
    const name = `${manifest.worldName || 'World'}${suffix}`.trim();
    dir = app.uniqueFolder(app.worldsDir, name);
    fs.renameSync(tmp, dir);
    const db = openMigrated(path.join(dir, 'world.db'), WORLD_MIGRATIONS, { label: 'world', logger: app.logger });
    try { db.run('UPDATE WorldMetadata SET WorldId = ?, Name = ?, UpdatedAt = ?', newId(), name, nowIso()); } finally { db.close(); }
    const id = app.registerWorldFolder(dir);
    app.logger.info('world restored as new', { id, dir });
    return id;
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/** Replace the current world with a backup of it. A safety backup is taken first; the swap never leaves a half-restored world. */
export function restoreReplace(app, world, file) {
  const manifest = assertVerified(file);
  if (manifest.worldId !== world.id) throw new HttpError(409, 'wrong_world', 'This backup belongs to a different world. Restore it as a new world instead.');
  const safety = createBackup(app, world, 'safety');
  const parent = path.dirname(world.dir);
  const tmp = path.join(parent, `.restore-${Date.now()}`);
  const old = `${world.dir}.replaced-${Date.now()}`;
  const dir = world.dir, id = world.id;
  try {
    fs.mkdirSync(tmp, { recursive: true });
    extractZip(file, tmp);
    fs.rmSync(path.join(tmp, 'manifest.json'), { force: true });
    fs.mkdirSync(path.join(tmp, 'Assets'), { recursive: true });
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
  app.closeWorld(id);
  try {
    fs.renameSync(dir, old);
    try { fs.renameSync(tmp, dir); } catch (e) { fs.renameSync(old, dir); throw e; }
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); app.openWorld(id); throw e; }
  for (const d of ['Backups', 'Exports']) {
    const from = path.join(old, d), to = path.join(dir, d);
    try { fs.rmSync(to, { recursive: true, force: true }); if (fs.existsSync(from)) fs.renameSync(from, to); else fs.mkdirSync(to, { recursive: true }); } catch { fs.cpSync(from, to, { recursive: true }); }
  }
  fs.rmSync(old, { recursive: true, force: true });
  app.openWorld(id);
  app.logger.info('world restored in place', { id, safety: safety.name });
  return { safetyBackup: safety.name };
}

export function importWorldBuffer(app, buffer) {
  if (!buffer?.length) throw badRequest('Choose a Mythos export or backup (.zip) file');
  const tmp = path.join(os.tmpdir(), `mythos-import-${Date.now()}-${newId().slice(0, 6)}.zip`);
  fs.writeFileSync(tmp, buffer);
  try { return restoreAsNew(app, tmp, { suffix: '' }); } finally { fs.rmSync(tmp, { force: true }); }
}

export function createExport(world) {
  fs.mkdirSync(world.exportsDir, { recursive: true });
  const name = `export-${safeName(world.name)}-${stamp()}.zip`;
  const file = path.join(world.exportsDir, name);
  buildArchive(world, file, 'export');
  return { file, name };
}

export function integrityReport(world) {
  const problems = checkIntegrity(world.db);
  const missingAssets = world.db.all('SELECT AssetId, OriginalName, RelativePath FROM Assets')
    .filter((a) => !fs.existsSync(path.join(world.dir, a.RelativePath))).map((a) => ({ id: a.AssetId, name: a.OriginalName }));
  return { ok: !problems.length && !missingAssets.length, problems, missingAssets };
}

export function tailLog(app, lines = 200) {
  const n = Math.min(Math.max(Number(lines) || 200, 1), 2000);
  try { return fs.readFileSync(app.logger.file, 'utf8').split('\n').filter(Boolean).slice(-n); } catch { return []; }
}

// ---------- scheduler ----------
export function startScheduler(app) {
  const check = () => {
    try {
      const s = app.getSettings();
      if (!s.autoBackup) return;
      const every = Math.max(1, Number(s.backupIntervalHours) || 24) * 3600e3;
      for (const world of app.worlds.values()) {
        if (world.db.closed) continue;
        const newest = listBackups(world)[0];
        if (!newest || Date.now() - new Date(newest.createdAt).getTime() >= every) createBackup(app, world, 'auto');
      }
    } catch (e) { app.logger.error('auto backup failed', { message: e.message }); }
  };
  const first = setTimeout(check, 30000); first.unref?.();
  const timer = setInterval(check, 10 * 60 * 1000); timer.unref?.();
  return { timer, first, check };
}
