import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer } from './helpers.js';
import { moveSection, splitSection } from '../web/js/lib/importOutline.js';
import { ZipWriter } from '../server/core/zip.js';
import { parseCsv, htmlToMarkdown, parseText, tableToItems } from '../server/infrastructure/importers.js';

const upload = async (t, W, name, buf, q = {}) => {
  const qs = new URLSearchParams({ name, ...q }).toString();
  const r = await fetch(`${t.origin}${W}/import/parse?${qs}`, { method: 'POST', headers: { Cookie: `mythos_token=${t.token}`, 'X-Mythos': '1', 'Content-Type': 'application/octet-stream' }, body: buf });
  return { status: r.status, data: await r.json() };
};
const zipOf = (files) => { const f = path.join(os.tmpdir(), `imp-${Date.now()}-${Math.random()}.zip`); const z = new ZipWriter(f); for (const [n, c] of Object.entries(files)) z.addBuffer(n, Buffer.from(c)); z.close(); const b = fs.readFileSync(f); fs.rmSync(f); return b; };

test('story preview moves whole chapters, reassigns scenes and splits without losing text', () => {
  const items = parseText('## A\n### First\nHello world\n## B\n### Last\nEnd', { split: 'h2h3' });
  moveSection(items, 0, 1);
  assert.deepEqual(items.map(i => i.title), ['B', 'Last', 'A', 'First']);
  moveSection(items, 3, -1);
  assert.deepEqual(items.map(i => i.title), ['B', 'Last', 'First', 'A']);
  assert.equal(splitSection(items, 2, 0, true), false);
  assert.equal(splitSection(items, 2, 6, true), true);
  assert.equal(items[2].markdown + items[3].markdown, 'Hello world');
  assert.equal(items[3].scene, true);
});

test('story import retains opening prose and saves scenes under their acts', async () => {
  const t = await startTestServer();
  try {
    const W = '/api/worlds/' + (await t.post('/api/worlds', { name: 'Outline' })).data.id;
    const text = '# A\nOpening\n## One\nStart\n## Two\nMiddle\n# B\n## Three\nEnd';
    const { items } = (await upload(t, W, 'book.md', Buffer.from(text), { split: 'h1h2' })).data;
    assert.deepEqual(items.map(i => i.markdown), ['Opening', 'Start', 'Middle', '', 'End']);
    const commit = items => t.post(W + '/import/commit', { mode: 'story', story: { title: 'Book', type: 'script' }, items });
    assert.equal((await commit(items.slice(1))).status, 400);
    const { storyId, chapters, scenes } = (await commit(items)).data;
    assert.deepEqual([chapters, scenes], [2, 3]);
    const saved = (await t.get(W + '/stories/' + storyId)).data.chapters;
    const byTitle = Object.fromEntries(saved.map(c => [c.title, c]));
    assert.equal(byTitle.One.parentId, byTitle.A.id);
    assert.equal(byTitle.Two.parentId, byTitle.A.id);
    assert.equal(byTitle.Three.parentId, byTitle.B.id);
  } finally { await t.close(); }
});

test('parsers: front matter, heading split, CSV quoting, HTML', () => {
  const a = parseText('---\ntitle: Elara\ntags: [queen, north]\ntype: character\n---\n# Elara\n\nSee [[Valdor]].', { name: 'x.md' });
  assert.deepEqual([a[0].title, a[0].type, a[0].tags, a[0].markdown], ['Elara', 'character', ['queen', 'north'], 'See [[Valdor]].']);
  const s = parseText('# Book\nintro\n## One\nfirst\n## Two\nsecond', { name: 'f.md', split: 'h2' });
  assert.deepEqual(s.map((i) => i.title), ['f (introduction)', 'One', 'Two']);
  assert.equal(parseText('## Code\n```\n## not a heading\n```', { name: 'c.md', split: 'h2' })[0].markdown.includes('## not a heading'), true);
  const csv = parseCsv('Name;Type;Description\n"Val, dor";Kingdom;"Cold ""north"" land"\n');
  assert.equal(csv.rows[0].Name, 'Val, dor'); assert.equal(csv.rows[0].Description, 'Cold "north" land');
  assert.equal(tableToItems(csv, {}, 's')[0].type, 'kingdom');
  assert.equal(htmlToMarkdown('<script>x()</script><h2>Hi</h2><p>a <b>b</b> &amp; c</p>'), '## Hi\n\na **b** & c');
});

test('import entries: preview flags duplicates, sorts by type hints, links become real links, bad files rejected', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
    await t.post(`${W}/entries`, { title: 'Valdor', entryType: 'kingdom' });
    // a vault zip: folders hint the entry type, [[wiki links]] between notes
    const zip = zipOf({
      'Vault/Characters/Elara.md': '---\ntags: [queen]\n---\nRules [[Ivory Keep]] and [[Valdor|the north]]. Also [[Nobody]].',
      'Vault/Places/Ivory Keep.md': 'A castle. Home of [[Elara]].',
      'Vault/.obsidian/app.json': '{}', 'Vault/pic.png': 'x',
    });
    const p = await upload(t, W, 'vault.zip', zip);
    assert.equal(p.status, 200);
    assert.deepEqual(p.data.items.map((i) => [i.title, i.type]).sort(), [['Elara', 'character'], ['Ivory Keep', 'location']]);
    assert.match(p.data.notes.join(' '), /skipped/);
    // duplicates are flagged in the preview
    const dupPrev = await upload(t, W, 'Valdor.md', Buffer.from('A kingdom.'));
    assert.equal(dupPrev.data.items[0].duplicate, true);

    const c = await t.post(`${W}/import/commit`, { mode: 'entries', defaultType: 'item', items: [...p.data.items, ...dupPrev.data.items] });
    assert.equal(c.status, 200);
    assert.equal(c.data.created, 2); assert.equal(c.data.skipped[0].title, 'Valdor');
    assert.equal(c.data.unresolvedLinks, 1, '[[Nobody]] has no entry');
    const list = (await t.get(`${W}/entries`)).data.items;
    const elara = list.find((e) => e.title === 'Elara'), keep = list.find((e) => e.title === 'Ivory Keep'), val = list.find((e) => e.title === 'Valdor');
    const full = (await t.get(`${W}/entries/${elara.id}`)).data;
    assert.ok(full.document.markdown.includes(`|${keep.id}]]`) && full.document.markdown.includes(`|${val.id}]]`), 'wiki links became Mythos links');
    assert.deepEqual(full.tags.map((x) => x.name), ['queen']);
    assert.equal(full.links.length, 2);
    assert.ok((await t.get(`${W}/entries/${keep.id}`)).data.backlinkCount >= 1);
    // rename strategy
    const again = await t.post(`${W}/import/commit`, { mode: 'entries', onDuplicate: 'rename', defaultType: 'item', items: [{ title: 'Elara', markdown: 'x' }] });
    assert.equal(again.data.created, 1);
    assert.ok((await t.get(`${W}/entries`)).data.items.some((e) => e.title === 'Elara (2)'));
    // unsupported file, empty selection
    assert.equal((await upload(t, W, 'scan.pdf', Buffer.from('%PDF'))).status, 400);
    assert.equal((await t.post(`${W}/import/commit`, { mode: 'entries', items: [] })).status, 400);
  } finally { await t.close(); }
});

test('import CSV with column mapping, categories honour the entry type', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
    const csv = Buffer.from('Who,Kind,Where,About\nElara,character,Geography,Queen of the Vale\nOakvale,location,Geography,A town\n');
    const p = await upload(t, W, 'cast.csv', csv, { mapping: JSON.stringify({ title: 'Who', type: 'Kind', category: 'Where', body: ['About'] }) });
    assert.equal(p.status, 200);
    assert.deepEqual(p.data.table.columns, ['Who', 'Kind', 'Where', 'About']);
    assert.ok(p.data.items.every((i) => i.categoryId), 'the Geography category was matched by name');
    const c = await t.post(`${W}/import/commit`, { mode: 'entries', defaultType: 'item', items: p.data.items });
    assert.equal(c.data.created, 2);
    assert.equal(c.data.warnings.length, 1, 'a character cannot be filed under Geography');
    const items = (await t.get(`${W}/entries`)).data.items;
    assert.equal(items.find((e) => e.title === 'Elara').categoryName ?? null, null);
    assert.equal(items.find((e) => e.title === 'Oakvale').categoryName, 'Geography');
    // JSON list of objects
    const j = await upload(t, W, 'x.json', Buffer.from(JSON.stringify([{ name: 'Sunless Guild', description: 'Thieves', tags: ['guild', 'city'] }])));
    assert.deepEqual([j.data.items[0].title, j.data.items[0].markdown, j.data.items[0].tags], ['Sunless Guild', 'Thieves', ['guild', 'city']]);
  } finally { await t.close(); }
});

test('Word documents import: headings split into chapters of a new story (round trip through our own export)', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
    await t.post(`${W}/entries`, { title: 'Queen Elara', entryType: 'character' });
    const sid = (await t.post(`${W}/stories`, { title: 'Source Tale', type: 'novel' })).data.id;
    const ch1 = (await t.get(`${W}/stories/${sid}`)).data.chapters[0].id;
    await t.put(`${W}/chapters/${ch1}/document`, { markdown: 'It was **cold**. See [[Queen Elara]].\n\n- one\n- two', baseVersion: 1 });
    const ch2 = (await t.post(`${W}/stories/${sid}/chapters`, { title: 'Second' })).data.id;
    await t.put(`${W}/chapters/${ch2}/document`, { markdown: 'Later *that* night.', baseVersion: 1 });
    const ex = await fetch(`${t.origin}${W}/stories/${sid}/export`, { method: 'POST', headers: { Cookie: `mythos_token=${t.token}`, 'X-Mythos': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ format: 'docx' }) });
    const docx = Buffer.from(await ex.arrayBuffer());
    const parsed = (await upload(t, W, 'tale.docx', docx, { split: 'h1' })).data;
    assert.ok(parsed.items.length >= 2, `split into ${parsed.items.length} parts`);
    const joined = parsed.items.map((i) => i.markdown).join('\n');
    assert.match(joined, /\*\*cold\*\*/); assert.match(joined, /- one\n- two/); assert.match(joined, /\*that\*/);
    const c = await t.post(`${W}/import/commit`, { mode: 'story', story: { title: 'Imported Tale', type: 'novel' }, items: parsed.items });
    assert.equal(c.status, 200); assert.equal(c.data.chapters, parsed.items.length);
    const st = (await t.get(`${W}/stories/${c.data.storyId}`)).data;
    assert.equal(st.story?.title ?? st.title, 'Imported Tale');
    assert.equal(st.chapters.length, parsed.items.length);
    assert.equal((await upload(t, W, 'broken.docx', Buffer.from('not a zip'))).status, 400);
  } finally { await t.close(); }
});
