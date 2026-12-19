import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('maps: CRUD, marker bounds validation, entry links, asset kept on map delete, asset delete blocked', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'M' })).data, W = `/api/worlds/${w.id}`;
    const asset = (await t.call('POST', `${W}/assets`, PNG, { raw: true, headers: { 'X-Filename': 'map.png', 'Content-Type': 'image/png' } })).data;
    const txt = (await t.call('POST', `${W}/assets`, Buffer.from('x'), { raw: true, headers: { 'X-Filename': 'n.txt', 'Content-Type': 'text/plain' } })).data;
    assert.equal((await t.post(`${W}/maps`, { name: 'Bad', assetId: txt.id, width: 10, height: 10 })).status, 400, 'non-image rejected');
    assert.equal((await t.post(`${W}/maps`, { name: 'Bad', assetId: asset.id, width: 0, height: 10 })).status, 400);
    assert.equal((await t.post(`${W}/maps`, { name: 'Bad', assetId: asset.id, width: 10, height: 10, mapType: 'galaxy' })).status, 400);
    const mapId = (await t.post(`${W}/maps`, { name: 'Arvandor', assetId: asset.id, width: 1000, height: 800, mapType: 'continent' })).data.id;

    const city = (await t.post(`${W}/entries`, { title: 'Silverhold', entryType: 'location' })).data.id;
    assert.equal((await t.post(`${W}/maps/${mapId}/markers`, { name: 'Out', x: 1.2, y: 0.5 })).status, 400, 'x > 1');
    assert.equal((await t.post(`${W}/maps/${mapId}/markers`, { name: 'Out', x: 0.5, y: -0.1 })).status, 400, 'y < 0');
    assert.equal((await t.post(`${W}/maps/${mapId}/markers`, { name: 'Out', x: 'abc', y: 0.1 })).status, 400);
    assert.equal((await t.post(`${W}/maps/${mapId}/markers`, { name: 'X', x: 0.5, y: 0.5, entries: [{ entryId: '00000000-0000-4000-8000-000000000000' }] })).status, 404);
    const mk = (await t.post(`${W}/maps/${mapId}/markers`, { name: 'Capital', x: 0.25, y: 0.75, icon: '🏰', entries: [{ entryId: city, role: 'capital' }] })).data.id;
    let map = (await t.get(`${W}/maps/${mapId}`)).data;
    assert.equal(map.markers[0].entries[0].title, 'Silverhold');
    assert.equal(map.markerCount, 1);
    assert.equal((await t.patch(`${W}/maps/${mapId}/markers/${mk}`, { x: 2 })).status, 400);
    assert.equal((await t.patch(`${W}/maps/${mapId}/markers/${mk}`, { x: 0.3, y: 0.6 })).data.x, 0.3);
    assert.equal((await t.get(`${W}/entries/${city}/maps`)).data.items[0].mapName, 'Arvandor');

    assert.equal((await t.del(`${W}/assets/${asset.id}?force=1`)).status, 409, 'map image cannot be deleted');
    assert.equal((await t.del(`${W}/entries/${city}`)).status, 200);
    assert.deepEqual((await t.get(`${W}/maps/${mapId}`)).data.markers[0].entries, [], 'link removed with entry');
    assert.equal((await t.del(`${W}/maps/${mapId}`)).status, 200);
    assert.equal((await t.get(`${W}/assets/${asset.id}`)).status, 200, 'asset survives map deletion');
  } finally { await t.close(); }
});
