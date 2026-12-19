import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('security: API requires session cookie and custom header; foreign hosts rejected', async () => {
  const t = await startTestServer();
  try {
    let r = await fetch(`${t.origin}/api/app`); assert.equal(r.status, 403);
    r = await fetch(`${t.origin}/api/app`, { headers: { Cookie: `mythos_token=${t.token}` } }); assert.equal(r.status, 200);
    r = await fetch(`${t.origin}/api/worlds`, { method: 'POST', headers: { Cookie: `mythos_token=${t.token}`, 'Content-Type': 'application/json' }, body: '{"name":"x"}' });
    assert.equal(r.status, 403, 'POST without X-Mythos header is refused (CSRF)');
    r = await fetch(`${t.origin}/api/app`, { headers: { Cookie: `mythos_token=${t.token}`, Origin: 'http://evil.example' } }); assert.equal(r.status, 403);
  } finally { await t.close(); }
});

test('create world, entry, autosave document, search, rename-safe links', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'Arvandor' })).data;
    const W = `/api/worlds/${w.id}`;
    const a = (await t.post(`${W}/entries`, { title: 'Queen Elara', entryType: 'character' })).data.id;
    const b = (await t.post(`${W}/entries`, { title: 'Silverhold', entryType: 'location' })).data.id;
    let e = (await t.get(`${W}/entries/${a}`)).data;
    assert.equal(e.document.version, 1);
    let r = await t.put(`${W}/entries/${a}/document`, { markdown: `Rules from [[Silverhold|${b}]]. The dragon-slayer.`, baseVersion: 1 });
    assert.equal(r.data.version, 2);
    // stale save must not overwrite newer edits
    r = await t.put(`${W}/entries/${a}/document`, { markdown: 'stale', baseVersion: 1 });
    assert.equal(r.status, 409);
    assert.equal((await t.get(`${W}/entries/${b}/backlinks`)).data.items[0].title, 'Queen Elara');
    // rename target: link keeps working and shows new title
    await t.patch(`${W}/entries/${b}`, { title: 'Silverkeep' });
    e = (await t.get(`${W}/entries/${a}`)).data;
    assert.match(e.document.markdown, /\[\[Silverkeep\|/);
    assert.equal(e.links[0].title, 'Silverkeep');
    // search: body, title prefix, phrase
    assert.equal((await t.get(`${W}/search?q=dragon`)).data.items[0].id, a);
    assert.equal((await t.get(`${W}/search?q=Silverk`)).data.items[0].id, b);
    assert.equal((await t.get(`${W}/search?q=${encodeURIComponent('"dragon-slayer"')}`)).data.items.length, 1);
    assert.equal((await t.get(`${W}/search?q=${encodeURIComponent('"AND OR (" *')}`)).status, 200, 'hostile input never breaks FTS');
    // delete removes from index and backlinks, and reports impact
    const del = (await t.del(`${W}/entries/${b}`)).data;
    assert.equal(del.impact.backlinks, 1);
    assert.equal((await t.get(`${W}/search?q=Silverkeep`)).data.items.length, 0);
    assert.equal((await t.get(`${W}/entries/${a}`)).data.links[0].exists, false, 'broken link detected');
  } finally { await t.close(); }
});

test('basic entry needs only title and type; blank title rejected', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data;
    assert.equal((await t.post(`/api/worlds/${w.id}/entries`, { title: '  ', entryType: 'character' })).status, 400);
    assert.equal((await t.post(`/api/worlds/${w.id}/entries`, { title: 'Bob', entryType: 'nope' })).status, 400);
    assert.equal((await t.post(`/api/worlds/${w.id}/entries`, { title: 'Bob', entryType: 'character' })).status, 200);
  } finally { await t.close(); }
});
