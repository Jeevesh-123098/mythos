import { summaries } from '../infrastructure/entryQueries.js';

export const name = 'dashboard';

export function register(router) {
  router.get('/api/worlds/:wid/dashboard', (ctx) => {
    const db = ctx.db;
    const meta = db.get('SELECT * FROM WorldMetadata');
    const byType = db.all(`SELECT t.TypeKey AS type, t.Label AS label, t.PluralLabel AS plural, t.Icon AS icon, CASE WHEN t.TypeKey = 'note' THEN 'inbox' ELSE t.NavGroup END AS grp, COUNT(e.EntryId) AS count
      FROM EntryTypes t LEFT JOIN Entries e ON e.EntryType = t.TypeKey AND e.Status = 'active' GROUP BY t.TypeKey ORDER BY t.SortOrder`);
    const total = db.value("SELECT COUNT(*) FROM Entries WHERE Status = 'active'");
    const compactRows = (sql, ...p) => db.all(sql, ...p).map((r) => ({ id: r.EntryId, title: r.Title, type: r.EntryType, icon: r.Icon, updatedAt: r.UpdatedAt, coverAssetId: r.CoverAssetId }));
    const base = `SELECT e.EntryId, e.Title, e.EntryType, e.UpdatedAt, e.CoverAssetId, t.Icon FROM Entries e JOIN EntryTypes t ON t.TypeKey = e.EntryType`;
    return {
      world: { id: meta.WorldId, name: meta.Name, description: meta.Description, coverAssetId: meta.CoverAssetId, createdAt: meta.CreatedAt },
      stats: { total, byType, relationships: db.value('SELECT COUNT(*) FROM Relationships') + db.value('SELECT COUNT(*) FROM FamilyRelationships'), assets: db.value('SELECT COUNT(*) FROM Assets'), events: db.value('SELECT COUNT(*) FROM HistoricalEvents') },
      recentlyOpened: [...summaries(db, db.all('SELECT r.EntryId FROM RecentEntries r JOIN Entries e ON e.EntryId = r.EntryId WHERE e.Status = \'active\' ORDER BY r.LastOpenedAt DESC LIMIT 10').map((r) => r.EntryId)).values()],
      recentlyModified: compactRows(`${base} WHERE e.Status = 'active' ORDER BY e.UpdatedAt DESC LIMIT 12`),
      favorites: compactRows(`${base} JOIN Favorites f ON f.EntryId = e.EntryId WHERE e.Status = 'active' ORDER BY f.CreatedAt DESC LIMIT 24`),
    };
  });
}
