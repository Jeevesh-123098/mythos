import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('subspecies: nesting, cycle block, members roll-up, tree', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
    const mk = async (title, entryType = 'species') => (await t.post(`${W}/entries`, { title, entryType })).data.id;
    const elves = await mk('Elves'), high = (await t.post(`${W}/species/${elves}/subspecies/new`, { title: 'High Elves' })).data.id;
    const sun = (await t.post(`${W}/species/${high}/subspecies/new`, { title: 'Sun Elves' })).data.id;
    assert.equal((await t.post(`${W}/species/${sun}/subspecies`, { entryId: elves })).status, 422, 'cycle blocked');
    assert.equal((await t.post(`${W}/species/${elves}/subspecies`, { entryId: elves })).status, 422);
    assert.deepEqual((await t.get(`${W}/species/${sun}/parent-chain`)).data.items.map((x) => x.title), ['Elves', 'High Elves']);
    assert.equal((await t.get(`${W}/species/${elves}/subspecies?deep=1`)).data.items.length, 2);
    assert.equal((await t.get(`${W}/species/${elves}/subspecies`)).data.items.length, 1);
    const c = await mk('Aelwen', 'character');
    await t.post(`${W}/entries/${c}/species`, { speciesEntryId: sun, notes: 'by birth' });
    const human = await mk('Humans');
    await t.post(`${W}/entries/${c}/species`, { speciesEntryId: human });
    const sp = (await t.get(`${W}/entries/${c}/species`)).data.items;
    assert.deepEqual(sp.map((x) => x.path), ['Elves › High Elves › Sun Elves', 'Humans'], 'hybrid has two species');
    assert.equal((await t.del(`${W}/entries/${c}/species/${human}`)).data.items.length, 1);
    assert.equal((await t.get(`${W}/species/${elves}/members`)).data.items.length, 0);
    const deep = (await t.get(`${W}/species/${elves}/members?deep=1`)).data.items;
    assert.equal(deep.length, 1); assert.equal(deep[0].speciesTitle, 'Sun Elves');
    const tree = (await t.get(`${W}/species/tree`)).data.items;
    assert.equal(tree.find((x) => x.title === 'Sun Elves').parentId, high);
    await t.del(`${W}/species/${elves}/subspecies/${high}`);
    assert.equal((await t.get(`${W}/species/${elves}/subspecies`)).data.items.length, 0);
  } finally { await t.close(); }
});
