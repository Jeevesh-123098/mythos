import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startTestServer } from './helpers.js';
import { readZip } from '../server/core/zip.js';
import { findBrowser } from '../server/infrastructure/pdf.js';

async function seed(t) {
  const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
  const e = (await t.post(`${W}/entries`, { title: 'Queen Elara', entryType: 'character' })).data.id;
  const sid = (await t.post(`${W}/stories`, { title: 'The Long <Winter>', type: 'novel', author: 'A. Writer' })).data.id;
  const ch1 = (await t.get(`${W}/stories/${sid}`)).data.chapters[0].id;
  await t.put(`${W}/chapters/${ch1}/document`, { markdown: `The **bold** and *italic* text with [[Queen Elara|${e}]].\n\n- one\n- two\n\n1. first\n\n> quoted\n\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>`, baseVersion: 1 });
  const ch2 = (await t.post(`${W}/stories/${sid}/chapters`, { title: 'Chapter 2' })).data.id;
  await t.put(`${W}/chapters/${ch2}/document`, { markdown: 'Second chapter text.', baseVersion: 1 });
  return { W, sid, ch1, ch2 };
}
const raw = async (t, url, body) => { const r = await fetch(t.origin + url, { method: 'POST', headers: { Cookie: `mythos_token=${t.token}`, 'X-Mythos': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return r; };

test('export markdown + selected chapters', async () => {
  const t = await startTestServer();
  try {
    const { W, sid, ch2 } = await seed(t);
    const all = await (await raw(t, `${W}/stories/${sid}/export`, { format: 'md' })).text();
    assert.match(all, /^# The Long <Winter>/); assert.match(all, /Queen Elara/); assert.doesNotMatch(all, /\[\[/); assert.match(all, /## Chapter 2/);
    const one = await (await raw(t, `${W}/stories/${sid}/export`, { format: 'md', chapterIds: [ch2] })).text();
    assert.match(one, /Second chapter/); assert.doesNotMatch(one, /bold/);
  } finally { await t.close(); }
});

test('export docx is a valid OOXML package with headings, lists and escaped text', async () => {
  const t = await startTestServer();
  try {
    const { W, sid } = await seed(t);
    const r = await raw(t, `${W}/stories/${sid}/export`, { format: 'docx' });
    assert.equal(r.status, 200);
    const f = path.join(os.tmpdir(), `t-${Date.now()}.docx`); fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    const z = readZip(f), names = z.map((e) => e.name);
    for (const n of ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', '_rels/.rels']) assert.ok(names.includes(n), `${n} present`);
    const read = (n) => z.find((e) => e.name === n).read().toString('utf8');
    const doc = read('word/document.xml');
    assert.match(doc, /w:val="Heading1"/); assert.match(doc, /The Long &lt;Winter&gt;/); assert.match(doc, /<w:b\/>/); assert.match(doc, /<w:numId w:val="1"\/>/); assert.match(doc, /&lt;script&gt;/);
    const x = spawnSync('xmllint', ['--noout', '-'], { input: doc }); if (x.status !== null && !x.error) assert.equal(x.status, 0, String(x.stderr));
    fs.rmSync(f, { force: true });
  } finally { await t.close(); }
});

test('export pdf (needs Edge/Chrome) and print page', async (tc) => {
  const t = await startTestServer();
  try {
    const browser = findBrowser(); // look up first: a slow lookup between two requests lets the server's keep-alive socket expire (ECONNRESET)
    const { W, sid } = await seed(t);
    const pr = await fetch(`${t.origin}${W}/stories/${sid}/print`, { headers: { Cookie: `mythos_token=${t.token}` } });
    const html = await pr.text(); assert.equal(pr.status, 200); assert.match(html, /Print \/ Save as PDF/); assert.doesNotMatch(html, /<script>alert/);
    if (!browser) return tc.skip('no browser available');
    const r = await raw(t, `${W}/stories/${sid}/export`, { format: 'pdf' });
    assert.equal(r.status, 200); const buf = Buffer.from(await r.arrayBuffer()); assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
  } finally { await t.close(); }
});

test('static website export: pages, link rewriting, escaping, search data', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'My <World>' })).data, W = `/api/worlds/${w.id}`;
    const a = (await t.post(`${W}/entries`, { title: 'Queen Elara', entryType: 'character' })).data.id;
    const b = (await t.post(`${W}/entries`, { title: 'Silverhold', entryType: 'location' })).data.id;
    await t.put(`${W}/entries/${a}/document`, { markdown: `Rules [[Silverhold|${b}]] and <img src=x onerror=alert(1)>`, baseVersion: 1 });
    const r = await raw(t, `${W}/site/export`, { includeStories: true });
    assert.equal(r.status, 200);
    const f = path.join(os.tmpdir(), `site-${Date.now()}.zip`); fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    const z = readZip(f), get = (n) => z.find((e) => e.name === n)?.read().toString('utf8');
    for (const n of ['index.html', 'style.css', 'search.js', 'search-data.js', 'README.txt', 'entries/queen-elara.html', 'entries/silverhold.html']) assert.ok(get(n) !== undefined, n);
    const page = get('entries/queen-elara.html');
    assert.match(page, /href="\.\.\/entries\/silverhold\.html"/); assert.doesNotMatch(page, /<img src=x/); assert.match(page, /&lt;img/);
    assert.match(get('index.html'), /My &lt;World&gt;/); assert.match(get('search-data.js'), /Silverhold/);
    assert.match(get('entries/silverhold.html'), /Mentioned in/);
    // only chosen types
    const r2 = await raw(t, `${W}/site/export`, { entryTypes: ['location'] }); fs.writeFileSync(f, Buffer.from(await r2.arrayBuffer()));
    assert.ok(!readZip(f).some((e) => e.name === 'entries/queen-elara.html'));
    fs.rmSync(f, { force: true });
  } finally { await t.close(); }
});
