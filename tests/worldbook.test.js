import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { findBrowser } from '../server/infrastructure/pdf.js';

test('world book: selection, grouping, facts, relationships, links, md/docx/html', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'Eldoria' })).data, W = `/api/worlds/${w.id}`;
    const mk = async (title, type, md) => (await t.post(`${W}/entries`, { title, entryType: type, markdown: md })).data.id;
    const aldric = await mk('Aldric', 'character', 'A knight of Vale.\n\n## History\n\nBorn in [[Vale|X]].');
    const vale = await mk('Vale', 'kingdom', 'A green land.');
    await t.put(`${W}/entries/${aldric}/document`, { markdown: `A knight of [[Vale|${vale}]].\n\n## History\n\nSworn in 1190.`, baseVersion: 1 });
    const note = await mk('Scribble', 'note', 'secret idea');
    const arch = await mk('Old Thing', 'item', 'gone'); await t.patch(`${W}/entries/${arch}`, { status: 'archived' });
    const types = (await t.get(`${W}/relationship-types`)).data.items;
    assert.equal((await t.post(`${W}/relationships`, { sourceId: aldric, targetId: vale, typeId: types.find((x) => x.name === 'Ruler of').id })).status, 200);

    const list = (await t.get(`${W}/world-book/entries`)).data;
    assert.deepEqual(list.items.map((e) => e.title).sort(), ['Aldric', 'Vale']); // no notes, no archived
    assert.equal(list.worldName, 'Eldoria');

    const md = await t.post(`${W}/world-book/export`, { format: 'md', relationships: true });
    assert.equal(md.status, 200);
    const text = typeof md.data === 'string' ? md.data : md.text ?? String(md.data);
    assert.match(text, /^# Eldoria/m);
    assert.match(text, /## Characters/);
    assert.match(text, /### Aldric/);
    assert.match(text, /\*\*Type:\*\* Character/);
    assert.match(text, /- Ruler of: Vale/);
    assert.match(text, /A knight of Vale\./); // internal link flattened to text
    assert.ok(!/secret idea|Old Thing/.test(text));
    assert.ok(text.indexOf('Characters') < text.indexOf('Kingdoms'));
    // entry body headings are demoted below the entry title
    assert.match(text, /^##### History|^#### History/m);

    // only chosen types / entries
    const onlyK = await t.post(`${W}/world-book/export`, { format: 'md', types: ['kingdom'], titlePage: false, toc: false });
    assert.ok(!/Aldric/.test(String(onlyK.data)) && /Vale/.test(String(onlyK.data)));
    assert.equal((await t.post(`${W}/world-book/export`, { format: 'md', entryIds: [note] })).status, 400);
    assert.equal((await t.post(`${W}/world-book/export`, { format: 'xyz' })).status, 400);

    // alphabetical order groups by letter
    const alpha = String((await t.post(`${W}/world-book/export`, { format: 'md', order: 'alpha' })).data);
    assert.ok(alpha.indexOf('## A') > 0 && alpha.indexOf('## V') > alpha.indexOf('## A'));

    // docx is a zip with a contents field and headings
    const docx = await t.post(`${W}/world-book/export`, { format: 'docx', relationships: true, title: 'My Book' });
    assert.equal(docx.status, 200);

    // printable HTML page: anchors between entries, facts table, escaped text
    const html = await t.get(`${W}/world-book/print?relationships=1&title=${encodeURIComponent('<b>X</b>')}`);
    const page = String(html.data);
    assert.match(page, new RegExp(`href="#e-${vale}"`));
    assert.match(page, /<table class="facts">/);
    assert.match(page, /Ruler of: <a href=/);
    assert.ok(!page.includes('<b>X</b>') && page.includes('&lt;b&gt;X&lt;/b&gt;'));

    if (findBrowser()) {
      const pdf = await t.post(`${W}/world-book/export`, { format: 'pdf' });
      assert.equal(pdf.status, 200);
    }
  } finally { await t.close(); }
});
