import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('stories: chapters, scenes, reorder, versions, links, conflicts, delete', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'Arvandor' })).data, W = `/api/worlds/${w.id}`;
    const elara = (await t.post(`${W}/entries`, { title: 'Queen Elara', entryType: 'character' })).data.id;
    const sid = (await t.post(`${W}/stories`, { title: 'The Long Winter', type: 'script', wordGoal: 1000 })).data.id;
    let s = (await t.get(`${W}/stories/${sid}`)).data;
    assert.equal(s.chapters.length, 1); assert.equal(s.chapters[0].title, 'Act 1');
    const act = s.chapters[0].id;
    const sc1 = (await t.post(`${W}/stories/${sid}/chapters`, { title: 'Scene 1', parentId: act })).data.id;
    const sc2 = (await t.post(`${W}/stories/${sid}/chapters`, { title: 'Scene 2', parentId: act })).data.id;
    assert.equal((await t.post(`${W}/stories/${sid}/chapters`, { title: 'bad', parentId: sc1 })).status, 400, 'no nesting deeper than act/scene');
    let r = await t.put(`${W}/chapters/${sc1}/document`, { markdown: `**ELARA**\n\nWe hold. [[Queen Elara|${elara}]] one two three`, baseVersion: 1 });
    assert.equal(r.data.version, 2);
    assert.equal((await t.put(`${W}/chapters/${sc1}/document`, { markdown: 'stale', baseVersion: 1 })).status, 409);
    s = (await t.get(`${W}/stories/${sid}`)).data;
    assert.ok(s.story.words > 5);
    assert.equal((await t.get(`${W}/stories/${sid}/entries`)).data.items[0].title, 'Queen Elara');
    assert.equal((await t.get(`${W}/entries/${elara}/stories`)).data.items[0].chapterTitle, 'Scene 1');
    // reorder: swap scenes
    r = await t.post(`${W}/stories/${sid}/chapters/reorder`, { order: [{ id: act }, { id: sc2, parentId: act }, { id: sc1, parentId: act }] });
    assert.equal(r.status, 200);
    s = (await t.get(`${W}/stories/${sid}`)).data;
    assert.ok(s.chapters.find((c) => c.id === sc2).order < s.chapters.find((c) => c.id === sc1).order);
    assert.equal((await t.patch(`${W}/chapters/${sc1}`, { status: 'final' })).data.chapter.status, 'final');
    assert.equal((await t.patch(`${W}/chapters/${sc1}`, { status: 'nope' })).status, 400);
    // deleting the entry removes the link, deleting the story removes versions
    await t.del(`${W}/entries/${elara}`);
    assert.equal((await t.get(`${W}/stories/${sid}/entries`)).data.items.length, 0);
    await t.del(`${W}/stories/${sid}`);
    assert.equal((await t.get(`${W}/stories/${sid}`)).status, 404);
  } finally { await t.close(); }
});
