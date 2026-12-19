import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startTestServer } from './helpers.js';

/** Tiny fake OpenAI-compatible provider. Records every request it receives. */
async function fakeProvider({ key = 'sk-good-key-1234' } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : {};
      seen.push({ url: req.url, auth: req.headers.authorization, body: json });
      if (req.headers.authorization !== `Bearer ${key}`) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } })); }
      if (req.url === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'fake-1' }, { id: 'fake-2' }] })); }
      if (req.url !== '/v1/chat/completions') { res.writeHead(404); return res.end('nope'); }
      if (json.model === 'missing') { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'The model `missing` does not exist' } })); }
      if (json.model === 'limited') { res.writeHead(429, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Rate limit reached' } })); }
      if (json.stream === false) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { content: 'ready' }, finish_reason: 'stop' }] })); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const parts = ['The ', 'night ', 'falls.'];
      let i = 0;
      const tick = () => {
        if (i < parts.length) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: parts[i++] } }] })}\n\n`); setTimeout(tick, 5); }
        else { res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`); res.end('data: [DONE]\n\n'); }
      };
      tick();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { seen, key, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

async function sse(t, body) {
  const res = await fetch(`${t.origin}/api/ai/chat`, { method: 'POST', headers: { Cookie: `mythos_token=${t.token}`, 'X-Mythos': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  const events = text.split('\n\n').filter((b) => b.startsWith('data: ')).map((b) => JSON.parse(b.slice(6)));
  return { status: res.status, ct: res.headers.get('content-type'), events, text: events.filter((e) => e.delta).map((e) => e.delta).join('') };
}

test('ai config: key never returned, omit keeps, empty clears, validation', async () => {
  const t = await startTestServer();
  try {
    let c = (await t.get('/api/ai/config')).data;
    assert.equal(c.hasKey, false);
    assert.equal(c.isDefault, true);
    assert.ok(c.defaultSystemPrompt.length > 100);
    c = (await t.put('/api/ai/config', { baseUrl: 'http://localhost:11434/v1/', model: 'llama3', apiKey: 'sk-secret-abcd1234', temperature: 0.5, maxTokens: 500 })).data;
    assert.equal(c.baseUrl, 'http://localhost:11434/v1');
    assert.equal(c.hasKey, true); assert.equal(c.keyHint, '…1234');
    assert.ok(!JSON.stringify(c).includes('secret'));
    assert.ok(!JSON.stringify((await t.get('/api/settings')).data).includes('secret'), 'key is not in /api/settings');
    assert.ok(!JSON.stringify((await t.get('/api/app')).data).includes('secret'));
    c = (await t.put('/api/ai/config', { model: 'other' })).data;
    assert.equal(c.hasKey, true, 'omitting apiKey keeps it');
    c = (await t.put('/api/ai/config', { apiKey: '' })).data;
    assert.equal(c.hasKey, false);
    assert.equal((await t.put('/api/ai/config', { baseUrl: 'ftp://x' })).status, 400);
    assert.equal((await t.put('/api/ai/config', { temperature: 9 })).status, 400);
    assert.equal((await t.put('/api/ai/config', { maxTokens: 1 })).status, 400);
  } finally { await t.close(); }
});

test('ai system prompt: edit, isDefault, reset', async () => {
  const t = await startTestServer();
  try {
    let c = (await t.put('/api/ai/config', { systemPrompt: 'Be terse.' })).data;
    assert.equal(c.systemPrompt, 'Be terse.'); assert.equal(c.isDefault, false);
    assert.equal((await t.post('/api/ai/preview', { action: 'custom', instruction: 'hi' })).data.system, 'Be terse.');
    c = (await t.post('/api/ai/config/reset-prompt')).data;
    assert.equal(c.isDefault, true); assert.equal(c.systemPrompt, c.defaultSystemPrompt);
    c = (await t.put('/api/ai/config', { systemPrompt: '' })).data;
    assert.equal(c.isDefault, true, 'empty falls back to the default');
  } finally { await t.close(); }
});

test('ai test connection, errors mapped to friendly messages', async () => {
  const t = await startTestServer(), p = await fakeProvider();
  try {
    await t.put('/api/ai/config', { baseUrl: p.url, model: 'fake', apiKey: p.key });
    let r = (await t.post('/api/ai/test', {})).data;
    assert.equal(r.ok, true); assert.equal(r.reply, 'ready');
    assert.equal(p.seen.at(-1).auth, `Bearer ${p.key}`);
    r = (await t.post('/api/ai/test', { apiKey: 'wrong' })).data;
    assert.equal(r.ok, false); assert.match(r.error, /rejected the API key/); assert.match(r.error, /Incorrect API key/);
    r = (await t.post('/api/ai/test', { model: 'missing' })).data;
    assert.match(r.error, /model "missing" was not found/);
    r = (await t.post('/api/ai/test', { model: 'limited' })).data;
    assert.match(r.error, /too many requests/);
    r = (await t.post('/api/ai/test', { baseUrl: 'http://127.0.0.1:1/v1' })).data;
    assert.match(r.error, /connection refused|Could not/);
    r = (await t.post('/api/ai/models', {})).data;
    assert.deepEqual(r.models, ['fake-1', 'fake-2']);
    assert.ok(!JSON.stringify((await t.get('/api/ai/config')).data).includes(p.key));
  } finally { await t.close(); await p.close(); }
});

test('ai chat streams SSE deltas; provider errors arrive as error events', async () => {
  const t = await startTestServer(), p = await fakeProvider();
  try {
    const none = await t.post('/api/ai/chat', { action: 'custom', instruction: 'x' });
    assert.equal(none.status, 400); assert.equal(none.data.error.code, 'ai_not_configured');
    await t.put('/api/ai/config', { baseUrl: p.url, model: 'fake', apiKey: p.key, temperature: 0.3, maxTokens: 77 });
    const ok = await sse(t, { action: 'custom', instruction: 'Write a line about night.' });
    assert.match(ok.ct, /text\/event-stream/);
    assert.equal(ok.text, 'The night falls.');
    assert.equal(ok.events.at(-1).done, true);
    const sent = p.seen.at(-1).body;
    assert.equal(sent.stream, true); assert.equal(sent.temperature, 0.3); assert.equal(sent.max_tokens, 77);
    assert.equal(sent.messages[0].role, 'system'); assert.match(sent.messages[1].content, /Write a line about night\./);
    await t.put('/api/ai/config', { apiKey: 'bad' });
    const bad = await sse(t, { action: 'custom', instruction: 'x' });
    assert.equal(bad.text, ''); assert.match(bad.events.at(-1).error, /rejected the API key/);
    assert.ok(!JSON.stringify(bad.events).includes('bad"'), 'key not echoed');
  } finally { await t.close(); await p.close(); }
});

test('ai preview contains only the chosen context and honours caps', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'Ctx' })).data;
    const W = `/api/worlds/${w.id}`;
    const mk = async (title, type, markdown) => (await t.post(`${W}/entries`, { title, entryType: type, markdown })).data.id;
    const aldric = await mk('Aldric', 'character', 'A grim king who hates the sea.');
    const vale = await mk('Vale', 'kingdom', `Ruled by [[Aldric|${aldric}]]. ${'Long history. '.repeat(300)}`);
    const secret = await mk('Secret Cult', 'organization', 'TOPSECRETMARKER cult lore.');
    const bryn = await mk('Bryn', 'character', 'Aldric’s sister.');
    const types = (await t.get(`${W}/relationship-types`)).data.items;
    await t.post(`${W}/relationships`, { sourceId: aldric, targetId: vale, typeId: types.find((x) => x.name === 'Ruler of').id });
    assert.equal((await t.post(`${W}/family/relationships`, { fromId: aldric, toId: bryn, type: 'spouse' })).status, 200);
    await t.post(`${W}/relationships`, { sourceId: aldric, targetId: bryn, typeId: types.find((x) => x.name === 'Allied with').id });

    const prev = async (spec) => (await t.post('/api/ai/preview', { worldId: w.id, entryId: aldric, ownerKind: 'entry', title: 'Aldric', action: 'summarize', text: 'DOCTEXT here.', ...spec })).data;
    let r = await prev({ context: { text: 'document', linkedIds: [vale] } });
    assert.match(r.user, /DOCTEXT here\./);
    assert.match(r.user, /Linked entry: Vale \(Kingdom\)/);
    assert.match(r.user, /Ruled by Aldric/);
    assert.ok(!r.user.includes('TOPSECRETMARKER'), 'unchosen entries are not sent');
    assert.ok(!r.user.includes('Relationships'), 'relationships not ticked');
    const valeBlock = r.user.split('### Linked entry: Vale (Kingdom)\n')[1].split('\n\n')[0];
    assert.ok(valeBlock.length <= 1510, `excerpt capped (${valeBlock.length})`);
    assert.equal(r.system.length > 100, true);
    assert.deepEqual(r.messages.map((m) => m.role), ['system', 'user']);

    r = await prev({ action: 'custom', instruction: 'Go', context: { text: 'none', relationships: true, family: true, fields: true } });
    assert.ok(!r.user.includes('DOCTEXT'));
    assert.match(r.user, /### Relationships\n.*Ruler of Vale/s);
    assert.match(r.user, /Allied with Bryn/);
    assert.match(r.user, /### Family\n.*spouse of Bryn/s);

    r = await prev({ action: 'rewrite', tone: 'darker', selection: 'The hall was bright.', context: { text: 'none' } });
    assert.match(r.user, /darker/); assert.match(r.user, /The hall was bright\./);
    assert.equal((await t.post('/api/ai/preview', { worldId: w.id, action: 'rewrite', tone: 'darker', text: 'x' })).status, 400, 'rewrite needs a selection');

    r = await prev({ context: { text: 'document' }, text: 'x'.repeat(40000) });
    assert.ok(r.contextChars <= 24000, `context capped (${r.contextChars})`);
    assert.ok(r.truncated.some((n) => /shortened/.test(n)));
    assert.ok(r.approxTokens > 1000);

    r = await prev({ action: 'draft', context: { text: 'none' } });
    assert.match(r.user, /Draft a complete entry for "Aldric"/);
    r = await prev({ action: 'contradictions', context: { text: 'document', linkedIds: [vale] } });
    assert.match(r.user, /bulleted report/); assert.match(r.user, /do not rewrite/);
  } finally { await t.close(); }
});

test('ai name generator: examples from culture, avoid list, task', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'Names' })).data;
    const W = `/api/worlds/${w.id}`;
    const culture = (await t.post(`${W}/entries`, { title: 'Eldari', entryType: 'species', markdown: 'Tall forest folk with lyrical names.' })).data.id;
    const mk = async (title, md = '') => (await t.post(`${W}/entries`, { title, entryType: 'character', markdown: md })).data.id;
    await mk('Aelindra', `Born among the [[Eldari|${culture}]].`);
    const b = await mk('Thalion');
    await mk('Grok the Unlinked');
    const types = (await t.get(`${W}/relationship-types`)).data.items;
    await t.post(`${W}/relationships`, { sourceId: b, targetId: culture, typeId: types.find((x) => x.name === 'Member of').id });
    const ex = (await t.post(`${W}/ai/name-examples`, { cultureId: culture, types: ['character'] })).data.items.map((x) => x.title).sort();
    assert.deepEqual(ex, ['Aelindra', 'Thalion']);
    const r = (await t.post('/api/ai/preview', { worldId: w.id, action: 'names', context: { text: 'none' }, names: { cultureId: culture, kind: 'person', count: 7, types: ['character'] } })).data;
    assert.match(r.user, /Invent 7 new person names/);
    assert.match(r.user, /Example names in this style\nAelindra\nThalion/);
    assert.match(r.user, /Existing names to avoid[\s\S]*Grok the Unlinked/);
    assert.match(r.user, /Tall forest folk/);
  } finally { await t.close(); }
});
