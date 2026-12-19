import { DatabaseSync } from 'node:sqlite';

const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);

/**
 * Thin wrapper over node:sqlite. Every connection enables foreign keys, WAL,
 * FULL synchronous and a 5 s busy timeout (per the architecture spec).
 * All SQL is parameterized. Writes are synchronous, so they are naturally serialized.
 */
export class Db {
  constructor(file) {
    this.file = file;
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
    if (file !== ':memory:') this.raw.exec('PRAGMA journal_mode = WAL;');
    this._depth = 0;
    this.closed = false;
  }
  all(sql, ...p) { return this.raw.prepare(sql).all(...p.map(norm)); }
  get(sql, ...p) { return this.raw.prepare(sql).get(...p.map(norm)); }
  run(sql, ...p) { return this.raw.prepare(sql).run(...p.map(norm)); }
  exec(sql) { this.raw.exec(sql); }
  value(sql, ...p) { const r = this.get(sql, ...p); return r ? Object.values(r)[0] : undefined; }

  /** Transaction; nested calls become savepoints. Rolls back on any throw. */
  tx(fn) {
    const nested = this._depth > 0;
    const sp = `sp${this._depth}`;
    this.raw.exec(nested ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
    this._depth++;
    try {
      const r = fn(this);
      this._depth--;
      this.raw.exec(nested ? `RELEASE ${sp}` : 'COMMIT');
      return r;
    } catch (e) {
      this._depth--;
      try { this.raw.exec(nested ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK'); } catch { /* ignore */ }
      throw e;
    }
  }
  /** Consistent snapshot (safe with WAL) via VACUUM INTO. */
  snapshotTo(dest) {
    this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.raw.prepare('VACUUM INTO ?').run(dest);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    this.raw.close();
  }
}

export const placeholders = (n) => Array.from({ length: n }, () => '?').join(',');
