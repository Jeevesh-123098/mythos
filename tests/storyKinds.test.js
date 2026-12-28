import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { tempRoot, startTestServer } from './helpers.js';
import { openMigrated, WORLD_MIGRATIONS } from '../server/infrastructure/migrate.js';
import { recordVersion } from '../server/infrastructure/versions.js';
import { storyParts, storyMarkdown } from '../server/modules/export.js';

test('v6 upgrade combines short stories in outline order and keeps links, versions and a restorable backup', () => {
  const root = tempRoot(), file = path.join(root, 'world.db'), backupDir = path.join(root, 'Backups');
  const old = WORLD_MIGRATIONS.filter(m => m.version <= 6);
  let db = openMigrated(file, old);
  try {
    for (const type of ['story', 'novel', 'script']) {
      db.run("INSERT INTO Stories (StoryId,Title,StoryType,CreatedAt,UpdatedAt) VALUES (?,'Coat',?,'a','a')", type, type);
      for (const [title, parent, order] of [['A', null, 0], ['B', null, 1], ['D', 'A', 1], ['C', 'A', 0]]) {
        db.run("INSERT INTO StoryChapters (ChapterId,StoryId,ParentChapterId,SortOrder,Title,DocumentJson,MarkdownCache,CreatedAt,UpdatedAt) VALUES (?,?,?,?,?,'{}',?,'a','a')", type + title, type, parent && type + parent, order, title, title.toLowerCase());
      }
    }
    db.run("INSERT INTO Entries (EntryId,EntryType,Title,CreatedAt,UpdatedAt) VALUES ('e','note','Nell','a','a')");
    db.run("INSERT INTO StoryEntryLinks VALUES ('storyD','e')");
    recordVersion(db, { ownerType: 'chapter', ownerId: 'storyD', title: 'D', markdown: 'older' });
    db.close();
    db = openMigrated(file, WORLD_MIGRATIONS, { backupDir });
    const parts = storyParts(db, 'story');
    assert.equal(parts.length, 1);
    assert.equal(storyMarkdown({ Title: 'Coat' }, parts), '# Coat\n\n# A\n\na\n\n## C\n\nc\n\n## D\n\nd\n\n# B\n\nb\n');
    assert.equal(db.value('SELECT ChapterId FROM StoryEntryLinks'), 'storyA');
    assert.equal(db.value("SELECT OwnerId FROM DocumentVersions WHERE Markdown='older'"), 'storyA');
    assert.equal(db.value("SELECT UseVolumes FROM Stories WHERE StoryId='novel'"), 1);
    for (const type of ['novel', 'script']) assert.equal(storyParts(db, type).length, 4);
    db.close();
    db = openMigrated(path.join(backupDir, fs.readdirSync(backupDir)[0]), old);
    assert.equal(storyParts(db, 'story').length, 4);
  } finally { db.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('one short story document, optional novel volumes and script scenes', async () => {
  const t = await startTestServer();
  try {
    const w = '/api/worlds/' + (await t.post('/api/worlds', { name: 'Rill' })).data.id;
    const create = async (type, volumes = false) => w + '/stories/' + (await t.post(w + '/stories', { title: 'Coat', type, volumes })).data.id;
    const short = await create('story');
    const [doc] = (await t.get(short)).data.chapters;
    assert.equal(doc.title, 'Coat');
    assert.equal((await t.post(short + '/chapters', { title: 'Extra' })).status, 400);
    assert.equal((await t.del(w + '/chapters/' + doc.id)).status, 400);
    await t.patch(short, { title: 'Pear' });
    assert.equal((await t.get(short)).data.chapters[0].title, 'Pear');
    const novel = await create('novel');
    const [first] = (await t.get(novel)).data.chapters;
    assert.equal((await t.post(novel + '/chapters', { title: 'Nested', parentId: first.id })).status, 400);
    await t.patch(novel, { volumes: true });
    assert.ok((await t.get(novel)).data.chapters.find(c => c.id === first.id).parentId);
    assert.equal((await t.patch(novel, { volumes: false })).status, 400);
    assert.equal((await t.patch(novel, { volumes: false, flatten: true })).status, 200);
    assert.ok((await t.get(novel)).data.chapters.every(c => !c.parentId));
    const grouped = await create('novel', true);
    const { chapters } = (await t.get(grouped)).data;
    assert.equal(chapters.find(c => c.parentId).title, 'Chapter 1');
    assert.equal(chapters.find(c => !c.parentId).title, 'Volume 1');
    const script = await create('script');
    const [act] = (await t.get(script)).data.chapters;
    assert.equal((await t.post(script + '/chapters', { title: 'Scene 1', parentId: act.id })).status, 200);
  } finally { await t.close(); }
});
