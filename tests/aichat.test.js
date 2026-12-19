import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestServer } from './helpers.js';

async function fake() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push(JSON.parse(body || '{}'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'author.' } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

test('ai chat: editable personality, resettable; whole world + story are sent as context', async () => {
  const t = await startTestServer(), f = await fake();
  try {
    let c = (await t.get('/api/ai/chat-config')).data;
    assert.equal(c.isDefault, true); assert.match(c.persona, /Lorekeeper/);
    c = (await t.put('/api/ai/chat-config', { persona: 'You are Grumpy Gus, a blunt editor.' })).data;
    assert.equal(c.isDefault, false); assert.equal(c.persona, 'You are Grumpy Gus, a blunt editor.');
    c = (await t.post('/api/ai/chat-config/reset-persona')).data;
    assert.equal(c.isDefault, true);
    assert.equal((await t.put('/api/ai/chat-config', { budgetChars: 10 })).status, 400);
    await t.put('/api/ai/chat-config', { persona: 'You are Grumpy Gus.' });
    await t.put('/api/ai/config', { baseUrl: f.url, apiKey: 'k', model: 'm' });

    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`;
    const e = (await t.post(`${W}/entries`, { title: 'Queen Elara', entryType: 'character', markdown: 'Elara fears the Winter Court.' })).data.id;
    const sid = (await t.post(`${W}/stories`, { title: 'Long Winter', type: 'novel' })).data.id;
    const ch = (await t.get(`${W}/stories/${sid}`)).data.chapters[0].id;
    await t.put(`${W}/chapters/${ch}/document`, { markdown: `The queen ([[Queen Elara|${e}]]) rode north.`, baseVersion: 1 });

    const prev = (await t.post(`${W}/ai/converse-preview`, { scope: { storyId: sid } })).data;
    assert.equal(prev.stats.stories, 1); assert.ok(prev.stats.entriesWithText >= 1);

    const res = await fetch(`${t.origin}${W}/ai/converse`, { method: 'POST', headers: { Cookie: `mythos_token=${t.token}`, 'X-Mythos': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ scope: { storyId: sid }, messages: [{ role: 'user', content: 'Who is Elara afraid of?' }] }) });
    const text = await res.text();
    assert.match(text, /Hello /); assert.match(text, /"done":true/);
    const sent = f.seen.at(-1).messages;
    assert.equal(sent[0].role, 'system');
    assert.match(sent[0].content, /Grumpy Gus/); assert.match(sent[0].content, /Winter Court/); assert.match(sent[0].content, /rode north/); assert.match(sent[0].content, /Queen Elara \(/);
    assert.doesNotMatch(sent[0].content, /apiKey|"k"/);
    assert.equal(sent.at(-1).content, 'Who is Elara afraid of?');
  } finally { await f.close(); await t.close(); }
});
