import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

async function setup() {
  const t = await startTestServer();
  const w = (await t.post('/api/worlds', { name: 'Rel' })).data;
  const W = `/api/worlds/${w.id}`;
  const mk = async (title, type = 'character') => (await t.post(`${W}/entries`, { title, entryType: type })).data.id;
  const types = (await t.get(`${W}/relationship-types`)).data.items;
  const typeId = (n) => types.find((x) => x.name === n).id;
  return { t, W, mk, typeId, cal: w.defaultCalendarId };
}

test('relationships: labels, inverse, symmetric, duplicates, self, validation', async () => {
  const { t, W, mk, typeId } = await setup();
  try {
    const [king, realm, ally] = [await mk('Aldric'), await mk('Vale', 'kingdom'), await mk('Bryn')];
    const post = (s, g, ty, extra = {}) => t.post(`${W}/relationships`, { sourceId: s, targetId: g, typeId: ty, ...extra });
    assert.equal((await post(king, king, typeId('Ruler of'))).status, 422, 'self');
    assert.equal((await post(king, realm, 'missing')).status, 404);
    assert.equal((await post(king, realm, typeId('Ruler of'))).status, 200);
    assert.equal((await post(king, realm, typeId('Ruler of'))).status, 409, 'duplicate');
    const out = (await t.get(`${W}/relationships?entryId=${king}`)).data.items[0];
    assert.deepEqual([out.direction, out.label, out.other.title], ['out', 'Ruler of', 'Vale']);
    const inc = (await t.get(`${W}/relationships?entryId=${realm}`)).data.items[0];
    assert.deepEqual([inc.direction, inc.label, inc.other.title], ['in', 'Ruled by', 'Aldric']);
    assert.equal((await post(king, ally, typeId('Allied with'))).status, 200);
    assert.equal((await post(ally, king, typeId('Allied with'))).status, 409, 'symmetric reverse is a duplicate');
    const sym = (await t.get(`${W}/relationships?entryId=${ally}`)).data.items[0];
    assert.equal(sym.label, 'Allied with');
  } finally { await t.close(); }
});

test('relationships: custom types, dates, update, delete, type in use', async () => {
  const { t, W, mk, cal } = await setup();
  try {
    const [a, b] = [await mk('Mira'), await mk('Tobin')];
    assert.equal((await t.post(`${W}/relationship-types`, { name: '' })).status, 400);
    const ty = (await t.post(`${W}/relationship-types`, { name: 'Patron of', inverseName: 'Client of' })).data.id;
    const r = (await t.post(`${W}/relationships`, { sourceId: a, targetId: b, typeId: ty, description: 'Funds his work', startDate: { calendarId: cal, precision: 'year', year: 1100 } })).data.id;
    let item = (await t.get(`${W}/relationships?entryId=${b}`)).data.items[0];
    assert.equal(item.label, 'Client of');
    assert.match(item.startDate.display, /1100/);
    await t.patch(`${W}/relationships/${r}`, { description: 'Changed', endDate: { calendarId: cal, precision: 'year', year: 1120 } });
    item = (await t.get(`${W}/relationships?entryId=${a}`)).data.items[0];
    assert.equal(item.description, 'Changed');
    assert.match(item.endDate.display, /1120/);
    assert.equal((await t.post(`${W}/relationships`, { sourceId: b, targetId: a, typeId: ty, startDate: { calendarId: cal, precision: 'exact', year: 1, month: 2, day: 31 } })).status, 422, 'invalid calendar day rejected');
    assert.equal((await t.del(`${W}/relationship-types/${ty}`)).status, 409, 'in use');
    await t.del(`${W}/relationships/${r}`);
    assert.equal((await t.del(`${W}/relationship-types/${ty}`)).status, 200);
  } finally { await t.close(); }
});

test('graph: BFS depth, type filter, cap and truncation flag', async () => {
  const { t, W, mk, typeId } = await setup();
  try {
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(await mk(`N${i}`));
    for (let i = 0; i < 5; i++) await t.post(`${W}/relationships`, { sourceId: ids[i], targetId: ids[i + 1], typeId: typeId('Related to') });
    let g = (await t.get(`${W}/graph?root=${ids[0]}&depth=2`)).data;
    assert.deepEqual(g.nodes.map((n) => n.title).sort(), ['N0', 'N1', 'N2']);
    assert.equal(g.edges.length, 2);
    g = (await t.get(`${W}/graph?root=${ids[0]}&depth=4`)).data;
    assert.equal(g.nodes.length, 5);
    g = (await t.get(`${W}/graph?root=${ids[0]}&depth=4&limit=10&types=${typeId('Enemy of')}`)).data;
    assert.equal(g.nodes.length, 1, 'filtered out all edges');
    g = (await t.get(`${W}/graph?root=${ids[0]}&depth=4&limit=3`)).data.truncated;
    assert.equal(g, false, 'limit is clamped to a sensible minimum');
  } finally { await t.close(); }
});
