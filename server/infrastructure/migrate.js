import fs from 'node:fs';
import path from 'node:path';
import { Db } from '../core/sqlite.js';
import { HttpError } from '../core/errors.js';
import * as world001 from './migrations/world-001.js';
import * as world002 from './migrations/world-002.js';
import * as world003 from './migrations/world-003.js';
import * as world004 from './migrations/world-004.js';
import * as world005 from './migrations/world-005.js';
import * as world006 from './migrations/world-006.js';
import * as world007 from './migrations/world-007.js';
import * as global001 from './migrations/global-001.js';

export const WORLD_MIGRATIONS = [world001, world002, world003, world004, world005, world006, world007];
export const GLOBAL_MIGRATIONS = [global001];
export const WORLD_SCHEMA_VERSION = WORLD_MIGRATIONS.at(-1).version;

/**
 * Opens a database, refuses newer-than-supported schemas, backs up before upgrading an existing
 * database, and applies versioned migrations in a transaction. Never drops user data silently.
 */
export function openMigrated(file, migrations, { label, logger, backupDir } = {}) {
  const db = new Db(file);
  const latest = migrations.at(-1).version;
  const current = db.value('PRAGMA user_version') || 0;
  if (current > latest) {
    db.close();
    throw new HttpError(409, 'newer_schema', `This ${label} was created by a newer version of Mythos (schema ${current}; this app supports ${latest}). Update Mythos to open it.`);
  }
  if (current < latest) {
    if (current > 0 && backupDir) {
      fs.mkdirSync(backupDir, { recursive: true });
      const dest = path.join(backupDir, `pre-migration-v${current}-${Date.now()}.db`);
      db.snapshotTo(dest);
      logger?.info('pre-migration backup', { file, dest });
    }
    for (const m of migrations.filter((x) => x.version > current)) {
      if (m.rebuild) db.exec('PRAGMA foreign_keys = OFF');
      try {
        db.tx(() => {
          db.exec(m.sql);
          if (m.apply) m.apply(db);
          db.exec(`PRAGMA user_version = ${m.version}`);
          if (m.rebuild) { const bad = db.all('PRAGMA foreign_key_check'); if (bad.length) throw new Error(`migration ${m.version} would break ${bad.length} link(s)`); }
        });
      } finally { if (m.rebuild) db.exec('PRAGMA foreign_keys = ON'); }
      logger?.info('migration applied', { label, version: m.version });
    }
  }
  return db;
}

/** Integrity checks used on open, backup verification and restore. Returns a list of problems. */
export function checkIntegrity(db) {
  const problems = [];
  const ic = db.all('PRAGMA integrity_check').map((r) => Object.values(r)[0]);
  if (!(ic.length === 1 && ic[0] === 'ok')) problems.push(...ic.map((x) => `integrity: ${x}`));
  const fk = db.all('PRAGMA foreign_key_check');
  for (const r of fk) problems.push(`foreign key: ${r.table} row ${r.rowid} -> ${r.parent}`);
  return problems;
}
