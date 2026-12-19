import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const up = (t, W, buf, name = 'a.png', type = 'image/png') => t.call('POST', `${W}/assets`, buf, { raw: true, headers: { 'X-Filename': encodeURIComponent(name), 'Content-Type': type } });

test('assets: dedupe, list filters, usage, rename, replace keeps id, delete blocking', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'A' })).data, W = `/api/worlds/${w.id}`;
    const a1 = (await up(t, W, PNG)).data;
    const a2 = (await up(t, W, PNG, 'copy.png')).data;
    assert.equal(a2.deduplicated, true); assert.equal(a2.id, a1.id);
    const doc = (await up(t, W, Buffer.from('hello'), 'notes.txt', 'text/plain')).data;
    assert.equal((await t.get(`${W}/assets`)).data.total, 2);
    assert.equal((await t.get(`${W}/assets?type=image`)).data.items.length, 1);
    assert.equal((await t.get(`${W}/assets?type=document`)).data.items[0].id, doc.id);
    assert.equal((await t.get(`${W}/assets?q=NOTE`)).data.items.length, 1);
    assert.equal((await t.get(`${W}/assets?unused=1`)).data.total, 2);

    const e = (await t.post(`${W}/entries`, { title: 'Hero', entryType: 'character' })).data.id;
    await t.patch(`${W}/entries/${e}`, { coverAssetId: a1.id });
    assert.equal((await t.get(`${W}/assets/${a1.id}/usage`)).data.items[0].label, 'Hero');
    assert.equal((await t.get(`${W}/assets?unused=1`)).data.total, 1);
    assert.equal((await t.patch(`${W}/assets/${a1.id}`, { name: 'portrait.png' })).data.name, 'portrait.png');
    assert.equal((await t.patch(`${W}/assets/${a1.id}`, { name: 'a/b.png' })).status, 400);

    // delete refused while used; force clears the cover
    assert.equal((await t.del(`${W}/assets/${a1.id}`)).status, 409);
    // replace keeps the id and updates hash/size
    const r = await t.call('POST', `${W}/assets/${a1.id}/replace`, Buffer.from('GIF89a-not-really'), { raw: true, headers: { 'X-Filename': 'x.gif', 'Content-Type': 'image/gif' } });
    assert.equal(r.data.id, a1.id); assert.equal(r.data.mime, 'image/gif'); assert.equal(r.data.size, 17);
    const file = await fetch(`${t.origin}${W}/assets/${a1.id}/file`, { headers: { Cookie: `mythos_token=${t.token}` } });
    assert.equal((await file.text()), 'GIF89a-not-really');
    assert.equal((await t.del(`${W}/assets/${a1.id}?force=1`)).status, 200);
    assert.equal((await t.get(`${W}/entries/${e}`)).data.entry.coverAssetId, null);
    assert.equal((await t.get(`${W}/assets/${a1.id}`)).status, 404);
    const scan = (await t.get(`${W}/assets/scan`)).data;
    assert.equal(scan.unused.length, 1); assert.deepEqual(scan.missingFiles, []);
  } finally { await t.close(); }
});
