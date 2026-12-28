import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('quick capture: notes are typeless, live in the Inbox, and convert to standard entries', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
    const types = (await t.get(`${W}/entry-types`)).data.items;
    assert.ok(types.some((x) => x.key === 'note'), 'note type exists in new worlds');

    const n = (await t.post(`${W}/entries`, { title: 'Idea', entryType: 'note', markdown: 'A city built on a sleeping giant.' })).data.id;
    // notes cannot carry a category
    const cat = (await t.post(`${W}/categories`, { name: 'Geography' })).data;
    const bad = await t.post(`${W}/entries`, { title: 'X', entryType: 'note', categoryId: cat.id });
    assert.equal(bad.status, 400);

    // Inbox = type filter; notes do not appear in the "other" nav group; dashboard counts them as inbox
    assert.equal((await t.get(`${W}/entries?type=note`)).data.items.length, 1);
    assert.equal((await t.get(`${W}/entries?group=other`)).data.items.length, 0);
    const dash = (await t.get(`${W}/dashboard`)).data;
    assert.equal(dash.stats.byType.find((x) => x.type === 'note').grp, 'inbox');

    // convert: errors first
    assert.equal((await t.post(`${W}/entries/${n}/convert`, { entryType: 'note' })).status, 400);
    assert.equal((await t.post(`${W}/entries/${n}/convert`, { entryType: 'nope' })).status, 400);

    // convert with a template: text kept, headings added once, type changed
    const tpl = (await t.get(`${W}/templates`)).data.items.find((x) => x.entryType === 'location');
    const r = await t.post(`${W}/entries/${n}/convert`, { entryType: 'location', templateId: tpl.id });
    assert.equal(r.status, 200);
    assert.equal(r.data.entry.type, 'location');
    const md = (await t.get(`${W}/entries/${n}`)).data.document.markdown;
    assert.match(md, /sleeping giant/);
    assert.match(md, /^## /m);
    assert.equal((await t.get(`${W}/entries?type=note`)).data.items.length, 0);
    assert.equal((await t.get(`${W}/entries?group=places`)).data.items.length, 1);

    // an already typed entry cannot be "converted" again
    assert.equal((await t.post(`${W}/entries/${n}/convert`, { entryType: 'item' })).status, 400);

    // plain convert (no template) keeps text only
    const n2 = (await t.post(`${W}/entries`, { title: 'Name', entryType: 'note', markdown: 'Sir Aldric' })).data.id;
    const r2 = await t.post(`${W}/entries/${n2}/convert`, { entryType: 'character' });
    assert.equal(r2.data.entry.type, 'character');
    assert.equal((await t.get(`${W}/entries/${n2}`)).data.document.markdown, 'Sir Aldric');
    // notes are ignored by the consistency checker
    await t.post(`${W}/entries`, { title: 'Dup', entryType: 'note' }); await t.post(`${W}/entries`, { title: 'Dup', entryType: 'note' });
    const c = (await t.get(`${W}/consistency`)).data;
    assert.ok(!c.items.some((i) => i.entries?.some((e) => e.title === 'Dup')));
  } finally { await t.close(); }
});

test('quick capture: existing worlds get the note type through migration', async () => {
  const { WORLD_MIGRATIONS } = await import('../server/infrastructure/migrate.js');
  assert.ok(WORLD_MIGRATIONS.some(m => m.version === 5));
});

test('quick capture: a v4 world gains the note type when opened', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const { openMigrated, WORLD_MIGRATIONS } = await import('../server/infrastructure/migrate.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-mig-')), file = path.join(dir, 'world.db');
  const old = openMigrated(file, WORLD_MIGRATIONS.slice(0, 4), { label: 'w', backupDir: path.join(dir, 'bk') });
  assert.equal(old.get("SELECT 1 FROM EntryTypes WHERE TypeKey = 'note'"), undefined);
  old.close?.();
  const db = openMigrated(file, WORLD_MIGRATIONS, { label: 'w', backupDir: path.join(dir, 'bk') });
  assert.equal(db.get("SELECT Label FROM EntryTypes WHERE TypeKey = 'note'").Label, 'Quick note');
  db.close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});
