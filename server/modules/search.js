import { searchEntries, rebuildIndex } from '../infrastructure/search.js';

export const name = 'search';

export function register(router) {
  const base = '/api/worlds/:wid';
  router.get(`${base}/search`, (ctx) => {
    const t0 = performance.now();
    const items = searchEntries(ctx.db, ctx.query.q, ctx.query);
    return { items, tookMs: Math.round(performance.now() - t0) };
  });
  router.post(`${base}/search/rebuild`, (ctx) => ({ indexed: rebuildIndex(ctx.db) }));
}
