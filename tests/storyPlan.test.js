import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startTestServer, tempRoot } from './helpers.js';
import { WORLD_MIGRATIONS, openMigrated } from '../server/infrastructure/migrate.js';
import { moveCard, chronology, threads } from '../web/js/lib/storyPlan.js';

test('planning board moves chapter groups and reparents scenes without changing the source', () => {
  const rows = ['a', 'a1', 'a2', 'b', 'b1'].map(id => ({ id, parentId: id.length > 1 ? id[0] : null }));
  assert.deepEqual(moveCard(rows, 'a', 'b', true), [...rows.slice(3), ...rows.slice(0, 3)]);
  assert.deepEqual(moveCard(rows, 'b', 'a'), [...rows.slice(3), ...rows.slice(0, 3)]);
  assert.equal(moveCard(rows, 'a', 'b1'), null);
  assert.deepEqual(moveCard(rows, 'a1', 'b', true).at(-1), { id: 'a1', parentId: 'b' });
  assert.deepEqual(moveCard(rows, 'b1', 'a2')[2], { id: 'b1', parentId: 'a' });
  assert.equal(rows[1].parentId, 'a');
});

test('timeline preserves ties and places unscheduled scenes last', () => {
  const rows = [{}, { day: 0 }, { day: -1 }, { day: 0 }, {}].map((plan, id) => ({ id, plan }));
  assert.deepEqual(chronology(rows).map(c => c.id), [2, 1, 3, 0, 4]);
  assert.deepEqual(threads({ plan: { threads: 'Home, Sea, Home, ' } }), ['Home', 'Sea']);
});

test('planning saves metadata separately from prose and rejects invalid changes', async () => {
  const t = await startTestServer();
  try {
    const w = '/api/worlds/' + (await t.post('/api/worlds', { name: 'Rill' })).data.id;
    const { storyId } = (await t.post(w + '/import/commit', { mode: 'story', story: { title: 'Coat', type: 'script' },
      items: [{ title: 'I', markdown: 'Intro' }, { title: 'Kitchen', scene: true, markdown: 'Pear' }] })).data;
    const story = w + '/stories/' + storyId;
    const [top, scene] = (await t.get(story)).data.chapters.sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId));
    const url = w + '/chapters/' + scene.id;
    const plan = { day: -2, date: 'Spring ebb', pov: 'Nell', location: 'Rill', objective: 'Visit', conflict: 'Tide', outcome: 'Return', threads: 'Family, Sea' };
    assert.equal((await t.patch(url, { plan, status: 'revised' })).status, 200);
    assert.equal((await t.patch(url, { plan: { day: 0.2 }, title: 'Bad' })).status, 400);
    for (const order of [[top], [scene, scene]]) assert.equal((await t.post(story + '/chapters/reorder', { order })).status, 400);
    const saved = (await t.get(url)).data;
    assert.equal(saved.document.markdown, 'Pear');
    assert.equal(saved.chapter.title, 'Kitchen');
    assert.equal(saved.chapter.status, 'revised');
    assert.deepEqual((await t.get(story)).data.chapters.find(c => c.id === scene.id).plan, plan);
  } finally { await t.close(); }
});

test('schema 5 manuscript survives the planning upgrade with a backup', () => {
  const dir = tempRoot(), file = path.join(dir, 'world.db'), backupDir = path.join(dir, 'Backups');
  let db;
  try {
    db = openMigrated(file, WORLD_MIGRATIONS.slice(0, 5), { label: 'world' });
    db.run("INSERT INTO Stories (StoryId,Title,CreatedAt,UpdatedAt) VALUES ('s','Story','a','a')");
    db.run("INSERT INTO StoryChapters (ChapterId,StoryId,Title,DocumentJson,MarkdownCache,CreatedAt,UpdatedAt) VALUES ('c','s','One','{}','Original','a','a')");
    db.close();
    db = openMigrated(file, WORLD_MIGRATIONS, { label: 'world', backupDir });
    assert.equal(db.value('SELECT MarkdownCache FROM StoryChapters'), 'Original');
    assert.equal(db.value('SELECT PlanJson FROM StoryChapters'), '{}');
    assert.ok(fs.readdirSync(backupDir).length);
  } finally { db?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
