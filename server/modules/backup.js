import fs from 'node:fs';
import { badRequest, notFound } from '../core/errors.js';
import { createBackup, listBackups, verifyBackup, deleteBackup, backupPath, restoreAsNew, restoreReplace, importWorldBuffer, createExport, integrityReport, tailLog, startScheduler } from '../infrastructure/backup.js';

export const name = 'backup';
let scheduler = null;

export function start(app) { scheduler = startScheduler(app); }
export function stop() { if (scheduler) { clearInterval(scheduler.timer); clearTimeout(scheduler.first); scheduler = null; } }

export function register(router, app) {
  const base = '/api/worlds/:wid';

  router.get(`${base}/backups`, (ctx) => {
    const s = app.getSettings();
    return { items: listBackups(ctx.world), settings: { autoBackup: s.autoBackup, intervalHours: s.backupIntervalHours, retention: s.backupRetention } };
  });
  router.post(`${base}/backups`, (ctx) => createBackup(app, ctx.world, 'manual'));
  router.post(`${base}/backups/:name/verify`, (ctx) => verifyBackup(ctx.world, ctx.params.name));
  router.delete(`${base}/backups/:name`, (ctx) => { deleteBackup(app, ctx.world, ctx.params.name); return { deleted: true }; });
  router.get(`${base}/backups/:name/download`, (ctx) => {
    const file = backupPath(ctx.world, ctx.params.name);
    if (!fs.existsSync(file)) throw notFound('Backup');
    return { __file: file, type: 'application/zip', download: ctx.params.name };
  });
  router.post(`${base}/backups/:name/restore`, (ctx) => {
    const w = ctx.world, file = backupPath(w, ctx.params.name);
    if (!fs.existsSync(file)) throw notFound('Backup');
    const mode = ctx.body.mode === 'replace' ? 'replace' : 'new';
    if (mode === 'replace') {
      if (ctx.body.confirm !== 'RESTORE') throw badRequest('Type RESTORE to confirm replacing the current world');
      return { mode, ...restoreReplace(app, w, file) };
    }
    return { mode, id: restoreAsNew(app, file) };
  });

  router.get(`${base}/export`, (ctx) => {
    const { file, name: n } = createExport(ctx.world);
    return { __file: file, type: 'application/zip', download: n };
  });
  router.post('/api/worlds/import', (ctx) => ({ id: importWorldBuffer(app, ctx.raw) }));

  router.post(`${base}/integrity/check`, (ctx) => integrityReport(ctx.world));
  router.get('/api/logs/tail', (ctx) => ({ lines: tailLog(app, ctx.query.lines), file: app.logger.file }));
}
