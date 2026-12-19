import { nowIso } from '../core/ids.js';
import { badRequest } from '../core/errors.js';

export const name = 'worlds';

function overview(world) {
  const m = world.db.get('SELECT * FROM WorldMetadata');
  return { id: m.WorldId, name: m.Name, description: m.Description, coverAssetId: m.CoverAssetId, defaultCalendarId: m.DefaultCalendarId, createdAt: m.CreatedAt, updatedAt: m.UpdatedAt, path: world.dir };
}

export function register(router, app) {
  router.get('/api/settings', () => app.getSettings());
  router.put('/api/settings', (ctx) => app.updateSettings(ctx.body));
  router.post('/api/quit', (ctx) => {
    ctx.res.writeHead(200, { 'Content-Type': 'application/json' });
    ctx.res.end('{"ok":true}');
    setTimeout(() => (app.requestShutdown ? app.requestShutdown() : process.exit(0)), 150);
  });

  router.get('/api/worlds', () => ({ items: app.listWorlds() }));
  router.post('/api/worlds', (ctx) => {
    const w = app.createWorld(ctx.body);
    app.closeOthers(w.id);
    return { id: w.id, ...overview(w) };
  });
  router.post('/api/worlds/open-folder', (ctx) => {
    if (!ctx.body.path) throw badRequest('Enter the path of the world folder');
    const id = app.registerWorldFolder(ctx.body.path);
    return { id };
  });

  const base = '/api/worlds/:wid';
  router.post(`${base}/open`, (ctx) => { app.closeOthers(ctx.params.wid); return overview(app.openWorld(ctx.params.wid)); });
  router.get(`${base}/overview`, (ctx) => overview(ctx.world));
  router.patch(`${base}`, (ctx) => {
    const { wid } = ctx.params, b = ctx.body;
    if ('name' in b) app.renameWorld(wid, b.name);
    const w = app.openWorld(wid);
    if ('description' in b) w.db.run('UPDATE WorldMetadata SET Description = ?, UpdatedAt = ?', String(b.description ?? '').slice(0, 5000), nowIso());
    if ('coverAssetId' in b) w.db.run('UPDATE WorldMetadata SET CoverAssetId = ?, UpdatedAt = ?', b.coverAssetId || null, nowIso());
    if ('defaultCalendarId' in b) w.db.run('UPDATE WorldMetadata SET DefaultCalendarId = ?, UpdatedAt = ?', b.defaultCalendarId || null, nowIso());
    if ('archived' in b) app.setArchived(wid, !!b.archived);
    return overview(w);
  });
  router.post(`${base}/duplicate`, (ctx) => ({ id: app.duplicateWorld(ctx.params.wid, ctx.body.name) }));
  router.post(`${base}/relocate`, (ctx) => { const w = app.relocateWorld(ctx.params.wid, ctx.body.folder); return overview(w); });
  router.delete(`${base}`, (ctx) => { app.deleteWorld(ctx.params.wid, ctx.body); return { deleted: true }; });

  // Per-world UI state (open tabs, dashboard layout...). Keys are free-form but bounded.
  router.get(`${base}/ui-state/:key`, (ctx) => {
    const r = ctx.db.get('SELECT StateValue FROM UiState WHERE StateKey = ?', ctx.params.key);
    return { value: r ? JSON.parse(r.StateValue) : null };
  });
  router.put(`${base}/ui-state/:key`, (ctx) => {
    const s = JSON.stringify(ctx.body.value ?? null);
    if (s.length > 200000) throw badRequest('State is too large');
    ctx.db.run('INSERT INTO UiState (StateKey, StateValue, UpdatedAt) VALUES (?,?,?) ON CONFLICT(StateKey) DO UPDATE SET StateValue=excluded.StateValue, UpdatedAt=excluded.UpdatedAt', ctx.params.key, s, nowIso());
    return {};
  });
}
