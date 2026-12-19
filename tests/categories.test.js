import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers.js';
import { openMigrated, WORLD_MIGRATIONS } from '../server/infrastructure/migrate.js';

const byName = (items, n, parent = null) => items.find((c) => c.name === n && (c.parentId || null) === parent);

test('new worlds get subcategories, and categories are type-aware', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
    const { items } = (await t.get(`${W}/categories`)).data;
    const geo = byName(items, 'Geography');
    for (const n of ['Nation', 'Kingdom', 'Town', 'Village', 'Building']) assert.ok(byName(items, n, geo.id), `Geography has ${n}`);
    const castle = items.find((c) => c.name === 'Castle & Fortress');
    assert.equal(items.find((c) => c.id === castle.parentId).name, 'Building');

    const town = byName(items, 'Town', geo.id), prot = items.find((c) => c.name === 'Protagonists');
    // a character cannot go in Geography (or any subcategory of it)...
    let r = await t.post(`${W}/entries`, { title: 'Aria', entryType: 'character', categoryId: town.id });
    assert.equal(r.status, 400); assert.match(r.data.error?.message ?? JSON.stringify(r.data), /isn.t available for Character/);
    // ...but can go in Characters ▸ Protagonists, and a location in Geography ▸ Town
    const aria = (await t.post(`${W}/entries`, { title: 'Aria', entryType: 'character', categoryId: prot.id })).data.id;
    const oak = (await t.post(`${W}/entries`, { title: 'Oakvale', entryType: 'location', categoryId: town.id })).data.id;
    assert.equal((await t.post(`${W}/entries`, { title: 'X', entryType: 'location', categoryId: prot.id })).status, 400);
    assert.equal((await t.patch(`${W}/entries/${aria}`, { categoryId: town.id })).status, 400);
    assert.equal((await t.patch(`${W}/entries/${oak}`, { categoryId: geo.id })).status, 200, 'parent category is fine');

    // type filter on the listing, counts roll up, filtering by a parent includes subcategories
    const forChar = (await t.get(`${W}/categories?type=character`)).data.items;
    assert.equal(byName(forChar, 'Geography').allowed, false);
    assert.equal(byName(forChar, 'Characters').allowed, true);
    assert.equal(byName(forChar, 'Protagonists', byName(forChar, 'Characters').id).allowed, true);
    await t.patch(`${W}/entries/${oak}`, { categoryId: town.id });
    const after = (await t.get(`${W}/categories`)).data.items;
    assert.equal(byName(after, 'Geography').totalCount, 1);
    assert.equal(byName(after, 'Geography').count, 0);
    assert.equal((await t.get(`${W}/entries?categoryId=${geo.id}`)).data.items.length, 1);

    // changing type clears a category that no longer fits; bulk move is validated
    const chg = await t.patch(`${W}/entries/${oak}`, { entryType: 'character' });
    assert.equal(chg.status, 200);
    assert.equal((await t.get(`${W}/entries/${oak}`)).data.entry.categoryId, null);
    assert.equal((await t.post(`${W}/entries/bulk`, { ids: [oak], categoryId: town.id })).status, 400);

    // a custom type is covered through its navigation group; applicability is editable
    const ct = (await t.post(`${W}/entry-types`, { label: 'Hamlet', group: 'places' })).data;
    const ok = await t.post(`${W}/entries`, { title: 'Tiny', entryType: ct.key, categoryId: town.id });
    assert.ok([200, 201].includes(ok.status));
    assert.equal((await t.patch(`${W}/categories/${geo.id}`, { appliesTo: ['location'] })).status, 200);
    assert.equal((await t.post(`${W}/entries`, { title: 'Tiny 2', entryType: ct.key, categoryId: town.id })).status, 400, 'subcategory inherits the new rule');
    assert.equal((await t.patch(`${W}/categories/${geo.id}`, { appliesTo: ['nonsense'] })).status, 400);
    // a user-made subcategory under a restricted parent inherits it
    const mine = (await t.post(`${W}/categories`, { name: 'Hidden Vale', parentId: geo.id })).data.id;
    assert.equal((await t.post(`${W}/entries`, { title: 'Y', entryType: 'character', categoryId: mine })).status, 400);
    assert.ok([200, 201].includes((await t.post(`${W}/entries`, { title: 'Z', entryType: 'location', categoryId: mine })).status));
  } finally { await t.close(); }
});

test('upgrading a v3 world adds subcategories without touching user data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mythos-cat-'));
  const file = path.join(dir, 'world.db');
  const old = openMigrated(file, WORLD_MIGRATIONS.filter((m) => m.version <= 3), { label: 'world' });
  const ins = (id, parent, name, o) => old.run('INSERT INTO Categories (CategoryId, ParentCategoryId, Name, SortOrder) VALUES (?,?,?,?)', id, parent, name, o);
  ins('c-geo', null, 'Geography', 0); ins('c-town', 'c-geo', 'Town', 0); ins('c-mine', null, 'My Own Notes', 1); ins('c-hist', null, 'History', 2);
  old.close();

  const db = openMigrated(file, WORLD_MIGRATIONS, { label: 'world', backupDir: path.join(dir, 'Backups') });
  assert.equal(db.value('PRAGMA user_version'), WORLD_MIGRATIONS.at(-1).version);
  const names = (p) => db.all('SELECT Name FROM Categories WHERE ParentCategoryId IS ?', p).map((r) => r.Name);
  assert.equal(db.all("SELECT 1 FROM Categories WHERE Name = 'Town'").length, 1, 'existing Town not duplicated');
  assert.ok(['Nation', 'Kingdom', 'Village', 'Building'].every((n) => names('c-geo').includes(n)));
  assert.ok(names(null).includes('My Own Notes') && names(null).includes('Life & Creatures') && names(null).includes('Items & Equipment'));
  assert.ok(!names(null).includes('Characters'), 'a default category the user deleted stays deleted');
  assert.equal(db.get("SELECT AppliesTo a FROM Categories WHERE CategoryId = 'c-geo'").a, '@places');
  assert.equal(db.get("SELECT AppliesTo a FROM Categories WHERE CategoryId = 'c-mine'").a, '', 'user category stays unrestricted');
  assert.ok(fs.readdirSync(path.join(dir, 'Backups')).length >= 1, 'pre-migration backup written');
  db.close();
});
