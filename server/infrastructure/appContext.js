import fs from 'node:fs';
import path from 'node:path';
import { newId, nowIso } from '../core/ids.js';
import { HttpError, badRequest, notFound, conflict } from '../core/errors.js';
import { createLogger } from '../core/logger.js';
import { openMigrated, GLOBAL_MIGRATIONS, WORLD_MIGRATIONS, checkIntegrity } from './migrate.js';
import { World } from './world.js';
import { seedWorld } from './seed.js';
import { rebuildIndex } from './search.js';

export const DEFAULT_SETTINGS = {
  theme: 'parchment', accent: 'theme', uiFont: 'sourcesans', editorFont: 'lora', headingFont: 'cardo', lineSpacing: 'normal', fontSize: 15, density: 'comfortable',
  editorDefaultMode: 'rich', autosave: true, autosaveDelayMs: 1500, spellcheck: true,
  showSidebar: true, showInspector: true, restoreTabs: true, startupPage: 'dashboard', openLastWorld: false,
  sidebarWidth: 230, inspectorWidth: 280,
  autoBackup: true, backupIntervalHours: 24, backupRetention: 10,
  searchDebounceMs: 200, shortcuts: {}, dashboardLayout: null,
};

const safeFolderName = (name) => name.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80) || 'World';

/** Application-wide coordinator: global DB (settings + world registry) and the cache of open worlds. */
export class AppContext {
  constructor(root) {
    this.root = path.resolve(root);
    this.worldsDir = path.join(this.root, 'Worlds');
    fs.mkdirSync(this.worldsDir, { recursive: true });
    this.logger = createLogger(path.join(this.root, 'Logs'));
    this.globalDb = openMigrated(path.join(this.root, 'mythos-app.db'), GLOBAL_MIGRATIONS, { label: 'application database', logger: this.logger, backupDir: path.join(this.root, 'Backups') });
    this.worlds = new Map();
    this.logger.info('startup', { root: this.root });
  }

  // ---------- settings ----------
  getSettings() {
    const s = { ...DEFAULT_SETTINGS };
    for (const r of this.globalDb.all('SELECT SettingKey, SettingValue FROM AppSettings')) {
      if (r.SettingKey in DEFAULT_SETTINGS) { try { s[r.SettingKey] = JSON.parse(r.SettingValue); } catch { /* keep default */ } }
    }
    return s;
  }
  updateSettings(patch) {
    for (const [k, v] of Object.entries(patch || {})) {
      if (!(k in DEFAULT_SETTINGS)) throw badRequest(`Unknown setting "${k}"`);
      this.globalDb.run('INSERT INTO AppSettings (SettingKey, SettingValue, UpdatedAt) VALUES (?,?,?) ON CONFLICT(SettingKey) DO UPDATE SET SettingValue=excluded.SettingValue, UpdatedAt=excluded.UpdatedAt', k, JSON.stringify(v), nowIso());
    }
    return this.getSettings();
  }

  // ---------- registry ----------
  listWorlds() {
    return this.globalDb.all('SELECT * FROM WorldRegistry ORDER BY IsArchived, COALESCE(LastOpenedAt, CreatedAt) DESC').map((r) => ({
      id: r.WorldId, name: r.Name, path: path.dirname(r.DatabasePath), createdAt: r.CreatedAt, lastOpenedAt: r.LastOpenedAt, archived: !!r.IsArchived,
      available: fs.existsSync(r.DatabasePath), open: this.worlds.has(r.WorldId),
    }));
  }
  registryRow(id) {
    const r = this.globalDb.get('SELECT * FROM WorldRegistry WHERE WorldId = ?', id);
    if (!r) throw notFound('World');
    return r;
  }
  uniqueFolder(parent, name) {
    const base = safeFolderName(name);
    let dir = path.join(parent, base), i = 2;
    while (fs.existsSync(dir)) dir = path.join(parent, `${base} ${i++}`);
    return dir;
  }

  createWorld({ name, description = '', location } = {}) {
    if (!name?.trim()) throw badRequest('A world name is required');
    const parent = location ? path.resolve(location) : this.worldsDir;
    fs.mkdirSync(parent, { recursive: true });
    const dir = this.uniqueFolder(parent, name.trim());
    fs.mkdirSync(dir, { recursive: true });
    const id = newId();
    const db = openMigrated(path.join(dir, 'world.db'), WORLD_MIGRATIONS, { label: 'world', logger: this.logger });
    try { seedWorld(db, { worldId: id, name: name.trim(), description }); } catch (e) { db.close(); fs.rmSync(dir, { recursive: true, force: true }); throw e; }
    const world = new World({ id, name: name.trim(), dir, db, logger: this.logger });
    this.globalDb.run('INSERT INTO WorldRegistry (WorldId, Name, DatabasePath, CreatedAt, LastOpenedAt, IsArchived) VALUES (?,?,?,?,?,0)', id, name.trim(), world.dbPath, nowIso(), nowIso());
    this.worlds.set(id, world);
    this.logger.info('world created', { id, dir });
    return world;
  }

  /** Register an existing world folder (movable/portable worlds). Returns the registry id. */
  registerWorldFolder(dir) {
    const dbPath = path.join(path.resolve(dir), 'world.db');
    if (!fs.existsSync(dbPath)) throw badRequest('That folder does not contain a Mythos world (world.db not found)');
    const db = openMigrated(dbPath, WORLD_MIGRATIONS, { label: 'world', logger: this.logger, backupDir: path.join(path.resolve(dir), 'Backups') });
    try {
      const meta = db.get('SELECT WorldId, Name FROM WorldMetadata');
      if (!meta) throw badRequest('This world database has no metadata and cannot be opened');
      const existing = this.globalDb.get('SELECT * FROM WorldRegistry WHERE WorldId = ?', meta.WorldId);
      if (existing) {
        if (path.resolve(existing.DatabasePath) !== dbPath) this.globalDb.run('UPDATE WorldRegistry SET DatabasePath = ? WHERE WorldId = ?', dbPath, meta.WorldId);
      } else this.globalDb.run('INSERT INTO WorldRegistry (WorldId, Name, DatabasePath, CreatedAt, IsArchived) VALUES (?,?,?,?,0)', meta.WorldId, meta.Name, dbPath, nowIso());
      return meta.WorldId;
    } finally { db.close(); }
  }

  openWorld(id) {
    const cached = this.worlds.get(id);
    if (cached && !cached.db.closed) return cached;
    const r = this.registryRow(id);
    if (!fs.existsSync(r.DatabasePath)) throw new HttpError(404, 'world_missing', `The world folder could not be found at ${path.dirname(r.DatabasePath)}. If you moved it, use "Locate folder" to point Mythos at the new location.`);
    const dir = path.dirname(r.DatabasePath);
    const db = openMigrated(r.DatabasePath, WORLD_MIGRATIONS, { label: 'world', logger: this.logger, backupDir: path.join(dir, 'Backups') });
    const problems = checkIntegrity(db);
    if (problems.length) { this.logger.error('integrity problems on open', { id, problems: problems.slice(0, 20) }); db.close(); throw new HttpError(500, 'integrity', 'This world database failed its integrity check. Restore a backup from the Backup screen or contact support with the log file.', problems.slice(0, 20)); }
    const meta = db.get('SELECT WorldId, Name FROM WorldMetadata');
    if (!meta || meta.WorldId !== id) { db.close(); throw new HttpError(409, 'world_mismatch', 'The database in this folder belongs to a different world.'); }
    const world = new World({ id, name: meta.Name, dir, db, logger: this.logger });
    if (!db.value('SELECT COUNT(*) FROM SearchMap') && db.value('SELECT COUNT(*) FROM Entries')) rebuildIndex(db);
    this.worlds.set(id, world);
    const now = nowIso();
    this.globalDb.run('UPDATE WorldRegistry SET LastOpenedAt = ? WHERE WorldId = ?', now, id);
    this.globalDb.run('INSERT INTO RecentWorlds (WorldId, OpenedAt) VALUES (?,?) ON CONFLICT(WorldId) DO UPDATE SET OpenedAt = excluded.OpenedAt', id, now);
    this.logger.info('world opened', { id });
    return world;
  }
  closeWorld(id) { const w = this.worlds.get(id); if (w) { w.close(); this.worlds.delete(id); this.logger.info('world closed', { id }); } }
  closeOthers(keepId) { for (const id of [...this.worlds.keys()]) if (id !== keepId) this.closeWorld(id); }

  renameWorld(id, name) {
    if (!name?.trim()) throw badRequest('A world name is required');
    const w = this.openWorld(id);
    w.db.run('UPDATE WorldMetadata SET Name = ?, UpdatedAt = ? WHERE WorldId = ?', name.trim(), nowIso(), id);
    this.globalDb.run('UPDATE WorldRegistry SET Name = ? WHERE WorldId = ?', name.trim(), id);
    w.name = name.trim();
  }
  setArchived(id, archived) { this.registryRow(id); this.globalDb.run('UPDATE WorldRegistry SET IsArchived = ? WHERE WorldId = ?', archived, id); }

  duplicateWorld(id, newName) {
    const src = this.openWorld(id);
    const name = (newName || `${src.name} (copy)`).trim();
    const dir = this.uniqueFolder(this.worldsDir, name);
    fs.mkdirSync(dir, { recursive: true });
    src.db.snapshotTo(path.join(dir, 'world.db'));
    fs.cpSync(src.assetsDir, path.join(dir, 'Assets'), { recursive: true });
    const newId_ = newId();
    const db = openMigrated(path.join(dir, 'world.db'), WORLD_MIGRATIONS, { label: 'world', logger: this.logger });
    db.run('UPDATE WorldMetadata SET WorldId = ?, Name = ?, CreatedAt = ?, UpdatedAt = ?', newId_, name, nowIso(), nowIso());
    db.close();
    this.globalDb.run('INSERT INTO WorldRegistry (WorldId, Name, DatabasePath, CreatedAt, IsArchived) VALUES (?,?,?,?,0)', newId_, name, path.join(dir, 'world.db'), nowIso());
    return newId_;
  }

  deleteWorld(id, { confirmName, deleteFiles = true } = {}) {
    const r = this.registryRow(id);
    if (confirmName !== r.Name) throw conflict('Type the world name exactly to confirm deletion');
    this.closeWorld(id);
    const dir = path.dirname(r.DatabasePath);
    this.globalDb.run('DELETE FROM WorldRegistry WHERE WorldId = ?', id);
    if (deleteFiles && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    this.logger.info('world deleted', { id, deleteFiles });
  }

  relocateWorld(id, folder) {
    this.registryRow(id);
    const dbPath = path.join(path.resolve(folder), 'world.db');
    if (!fs.existsSync(dbPath)) throw badRequest('world.db was not found in that folder');
    this.closeWorld(id);
    this.globalDb.run('UPDATE WorldRegistry SET DatabasePath = ? WHERE WorldId = ?', dbPath, id);
    return this.openWorld(id);
  }

  shutdown() {
    for (const id of [...this.worlds.keys()]) this.closeWorld(id);
    this.globalDb.close();
    this.logger.info('shutdown');
  }
}
