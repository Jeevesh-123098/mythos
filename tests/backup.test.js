import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { startTestServer } from './helpers.js';
import { ZipWriter, readZip } from '../server/core/zip.js';
import { verifyArchive } from '../server/infrastructure/backup.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
async function seed(t) {
  const w = (await t.post('/api/worlds', { name: 'Backup World' })).data, W = `/api/worlds/${w.id}`;
  const a = (await t.post(`${W}/entries`, { title: 'Queen Elara', entryType: 'character' })).data.id;
  await t.put(`${W}/entries/${a}/document`, { markdown: 'The dragon-slayer.', baseVersion: 1 });
  await t.post(`${W}/entries`, { title: 'Silverhold', entryType: 'location' });
  await t.call('POST', `${W}/assets`, PNG, { raw: true, headers: { 'X-Filename': 'm.png', 'Content-Type': 'image/png' } });
  return { w, W, a };
}
const titles = (t, W) => t.get(`${W}/entries?sort=title`).then((r) => r.data.items.map((i) => i.title));
const rawPost = (t, url, buf) => t.call('POST', url, buf, { raw: true, headers: { 'Content-Type': 'application/zip' } });
function rebuild(file, out, mutate) {
  const entries = readZip(file).map((e) => ({ name: e.name, buf: e.read() }));
  const z = new ZipWriter(out);
  for (const e of mutate(entries)) z.addBuffer(e.name, e.buf);
  z.close();
}

test('backup: create is verified; listing; download; delete', async () => {
  const t = await startTestServer();
  try {
    const { W } = await seed(t);
    const b = (await t.post(`${W}/backups`)).data;
    assert.equal(b.verified, true); assert.equal(b.counts.entries, 2); assert.equal(b.counts.assets, 1);
    const list = (await t.get(`${W}/backups`)).data.items;
    assert.equal(list.length, 1); assert.equal(list[0].name, b.name);
    assert.equal((await t.post(`${W}/backups/${b.name}/verify`)).data.ok, true);
    const dl = await fetch(`${t.origin}${W}/backups/${b.name}/download`, { headers: { Cookie: `mythos_token=${t.token}` } });
    assert.equal(dl.status, 200); assert.ok((await dl.arrayBuffer()).byteLength > 1000);
    assert.equal((await t.get(`${W}/backups/..%2Fworld.db/download`)).status, 400, 'bad name rejected');
    assert.equal((await t.del(`${W}/backups/${b.name}`)).status, 200);
    assert.equal((await t.get(`${W}/backups`)).data.items.length, 0);
  } finally { await t.close(); }
});

test('backup: corrupted, tampered and traversal archives are rejected without changing anything', async () => {
  const t = await startTestServer();
  try {
    const { W } = await seed(t);
    const b = (await t.post(`${W}/backups`)).data;
    const world = [...t.app.worlds.values()][0];
    const good = path.join(world.backupsDir, b.name);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));

    // corrupted bytes (flip bytes in the middle) -> checksum / structure failure
    const bytes = fs.readFileSync(good); for (let i = 200; i < 260; i++) bytes[i] ^= 0xff;
    const bad1 = path.join(tmp, 'corrupt.zip'); fs.writeFileSync(bad1, bytes);
    assert.equal(verifyArchive(bad1).ok, false);
    assert.equal((await rawPost(t, '/api/worlds/import', fs.readFileSync(bad1))).status, 422);
    assert.equal((await rawPost(t, '/api/worlds/import', Buffer.from('not a zip at all'))).status, 422);

    // tampered manifest hash
    const bad2 = path.join(tmp, 'tamper.zip');
    rebuild(good, bad2, (es) => es.map((e) => { if (e.name !== 'manifest.json') return e; const m = JSON.parse(e.buf); m.files.find((f) => f.path === 'world.db').sha256 = createHash('sha256').update('x').digest('hex'); return { name: e.name, buf: Buffer.from(JSON.stringify(m)) }; }));
    const v2 = verifyArchive(bad2); assert.equal(v2.ok, false); assert.match(v2.problems.join(' '), /Checksum mismatch: world\.db/);
    assert.equal((await rawPost(t, '/api/worlds/import', fs.readFileSync(bad2))).status, 422);

    // newer schema
    const bad3 = path.join(tmp, 'newer.zip');
    rebuild(good, bad3, (es) => es.map((e) => { if (e.name !== 'manifest.json') return e; const m = JSON.parse(e.buf); m.schemaVersion = 99; return { name: e.name, buf: Buffer.from(JSON.stringify(m)) }; }));
    assert.match(verifyArchive(bad3).problems.join(' '), /newer Mythos/);

    // path traversal entry (listed in manifest with valid hash, still refused)
    const bad4 = path.join(tmp, 'evil.zip');
    rebuild(good, bad4, (es) => { const evil = Buffer.from('pwned'); const out = es.map((e) => { if (e.name !== 'manifest.json') return e; const m = JSON.parse(e.buf); m.files.push({ path: '../evil.txt', size: 5, sha256: createHash('sha256').update(evil).digest('hex') }); return { name: e.name, buf: Buffer.from(JSON.stringify(m)) }; }); out.push({ name: '../evil.txt', buf: evil }); return out; });
    assert.equal(verifyArchive(bad4).ok, false);
    assert.equal((await rawPost(t, '/api/worlds/import', fs.readFileSync(bad4))).status, 422);
    assert.equal(fs.existsSync(path.join(t.root, 'evil.txt')) || fs.existsSync(path.join(t.root, 'Worlds', 'evil.txt')), false);

    assert.equal((await t.get('/api/worlds')).data.items.length, 1, 'no world was created by failed imports');
    assert.deepEqual(fs.readdirSync(path.join(t.root, 'Worlds')).filter((f) => f.startsWith('.restore')), [], 'no temp folders left behind');
  } finally { await t.close(); }
});

test('restore as new world yields identical entries; import/export round trip', async () => {
  const t = await startTestServer();
  try {
    const { W, a } = await seed(t);
    const b = (await t.post(`${W}/backups`)).data;
    await t.patch(`${W}/entries/${a}`, { title: 'Changed' });
    const r = (await t.post(`${W}/backups/${b.name}/restore`, { mode: 'new' })).data;
    const W2 = `/api/worlds/${r.id}`;
    assert.deepEqual(await titles(t, W2), ['Queen Elara', 'Silverhold']);
    assert.deepEqual(await titles(t, W), ['Changed', 'Silverhold'], 'original untouched');
    assert.equal((await t.get(`${W2}/search?q=dragon`)).data.items.length, 1);
    assert.equal((await t.get(`${W2}/assets`)).data.total, 1);
    assert.notEqual(r.id, W.split('/').pop());

    // export (download) -> import
    const ex = await fetch(`${t.origin}${W}/export`, { headers: { Cookie: `mythos_token=${t.token}` } });
    assert.equal(ex.status, 200);
    const imp = (await rawPost(t, '/api/worlds/import', Buffer.from(await ex.arrayBuffer()))).data;
    assert.deepEqual(await titles(t, `/api/worlds/${imp.id}`), ['Changed', 'Silverhold']);
    assert.equal((await t.get('/api/worlds')).data.items.length, 3);
  } finally { await t.close(); }
});

test('restore (replace) takes a safety backup first and brings back the old content', async () => {
  const t = await startTestServer();
  try {
    const { W, a } = await seed(t);
    const b = (await t.post(`${W}/backups`)).data;
    await t.patch(`${W}/entries/${a}`, { title: 'Changed' });
    await t.post(`${W}/entries`, { title: 'Extra', entryType: 'item' });
    assert.equal((await t.post(`${W}/backups/${b.name}/restore`, { mode: 'replace' })).status, 400, 'needs typed confirmation');
    const r = await t.post(`${W}/backups/${b.name}/restore`, { mode: 'replace', confirm: 'RESTORE' });
    assert.equal(r.status, 200);
    assert.match(r.data.safetyBackup, /^safety-/);
    assert.deepEqual(await titles(t, W), ['Queen Elara', 'Silverhold']);
    const names = (await t.get(`${W}/backups`)).data.items.map((i) => i.name);
    assert.ok(names.includes(r.data.safetyBackup) && names.includes(b.name), 'backups folder survives the swap');
    // the safety backup contains the pre-restore state
    const safe = (await t.post(`${W}/backups/${r.data.safetyBackup}/restore`, { mode: 'new' })).data;
    assert.deepEqual(await titles(t, `/api/worlds/${safe.id}`), ['Changed', 'Extra', 'Silverhold']);
    assert.deepEqual(fs.readdirSync(path.join(t.root, 'Worlds')).filter((f) => f.includes('.replaced-') || f.startsWith('.restore')), []);
  } finally { await t.close(); }
});

test('integrity check, log tail, auto-backup retention', async () => {
  const t = await startTestServer();
  try {
    const { W } = await seed(t);
    const ic = (await t.post(`${W}/integrity/check`)).data; assert.equal(ic.ok, true);
    assert.ok((await t.get('/api/logs/tail?lines=5')).data.lines.length > 0);
    t.app.updateSettings({ backupRetention: 2 });
    const { createBackup } = await import('../server/infrastructure/backup.js');
    const world = [...t.app.worlds.values()][0];
    for (let i = 0; i < 4; i++) createBackup(t.app, world, 'auto');
    await t.post(`${W}/backups`);
    const items = (await t.get(`${W}/backups`)).data.items;
    assert.equal(items.filter((i) => i.name.startsWith('auto-')).length, 2);
    assert.equal(items.filter((i) => i.name.startsWith('manual-')).length, 1, 'manual backups are never pruned');
  } finally { await t.close(); }
});
