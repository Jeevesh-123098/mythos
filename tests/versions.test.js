import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('version history: snapshots, restore with safety copy, chapters, delete cascade', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
    const e = (await t.post(`${W}/entries`, { title: 'Elara', entryType: 'character', markdown: 'first draft' })).data.id;
    let v = (await t.get(`${W}/entries/${e}`)).data.document.version;
    let r = await t.put(`${W}/entries/${e}/document`, { markdown: 'second draft', baseVersion: v });
    assert.equal(r.status, 200);
    let list = (await t.get(`${W}/versions/entry/${e}`)).data.items;
    assert.ok(list.length >= 1);
    const first = list[list.length - 1];
    assert.equal((await t.get(`${W}/versions/item/${first.id}`)).data.markdown, 'first draft');
    assert.equal((await t.post(`${W}/versions/entry/${e}`, { label: 'Keep' })).status, 200);
    r = await t.post(`${W}/versions/item/${first.id}/restore`);
    assert.equal(r.data.markdown, 'first draft');
    assert.equal((await t.get(`${W}/entries/${e}`)).data.document.markdown, 'first draft');
    list = (await t.get(`${W}/versions/entry/${e}`)).data.items;
    assert.ok(list.some((x) => x.source === 'restore'), 'safety copy recorded');
    // chapters
    const sid = (await t.post(`${W}/stories`, { title: 'S' })).data.id;
    const ch = (await t.get(`${W}/stories/${sid}`)).data.chapters[0].id;
    await t.put(`${W}/chapters/${ch}/document`, { markdown: 'one', baseVersion: 1 });
    await t.put(`${W}/chapters/${ch}/document`, { markdown: 'two', baseVersion: 2 });
    const cl = (await t.get(`${W}/versions/chapter/${ch}`)).data.items;
    assert.ok(cl.length >= 1);
    const oldest = cl[cl.length - 1];
    assert.equal((await t.post(`${W}/versions/item/${oldest.id}/restore`)).status, 200);
    assert.equal((await t.get(`${W}/chapters/${ch}`)).data.document.markdown, (await t.get(`${W}/versions/item/${oldest.id}`)).data.markdown);
    // deleting entry removes its history
    await t.del(`${W}/entries/${e}`);
    assert.equal((await t.get(`${W}/versions/entry/${e}`)).status, 404);
  } finally { await t.close(); }
});
