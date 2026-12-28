import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tempRoot } from './helpers.js';
import { connect } from '../scripts/mcp-client.js';

test('stdio tools enforce scope, read-only mode, validation and optimistic saves', async t => {
  const root = tempRoot();
  const env = { ...process.env, MYTHOS_DATA: root };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const writer = await connect(['--write', '--create'], env);
  let worldId;
  try {
    assert.equal(writer.hello.protocolVersion, '2025-11-25');
    const { call } = writer;
    await assert.rejects(call('create_world', { name: 'Test', location: '.' }), /Invalid/);
    worldId = (await call('create_world', { name: 'Test' })).id;
    const { first: id } = await call('create_entries', { worldId, items: [{ title: 'Ash', type: 'character', markdown: 'A baker.' }] });
    const { document } = await call('get_entry', { worldId, id });
    const edit = { worldId, id, markdown: 'A sailor.', baseVersion: document.version };
    await call('save_entry', edit);
    await assert.rejects(call('save_entry', edit), /changed/);
    assert.equal((await call('get_entry', { worldId, id })).document.markdown, edit.markdown);
    const { storyId } = await call('create_story', { worldId, title: 'Salt', type: 'script', items: [{ title: 'First', markdown: '[[Ash]]' }] });
    const [parent] = (await call('get_story', { worldId, id: storyId })).chapters;
    const scene = await call('add_chapter', { worldId, storyId, parentId: parent.id, title: 'Deck' });
    await call('save_chapter', { worldId, id: scene.id, markdown: 'Rain.', baseVersion: 1 });
    assert.equal((await call('get_chapter', { worldId, id: scene.id })).document.markdown, 'Rain.');
  } finally { await writer.close(); }
  const reader = await connect(['--world', worldId], env);
  try {
    assert.equal((await reader.call('list_worlds'))[0].id, worldId);
    assert.ok((await reader.request('tools/list')).tools.every(t => t.annotations.readOnlyHint));
    await assert.rejects(reader.call('create_entries'), /disabled/);
    await assert.rejects(reader.call('list_entries', { worldId: randomUUID() }), /scope/);
    await assert.rejects(reader.call('get_entry', { worldId, id: '../settings' }), /Invalid/);
  } finally { await reader.close(); }
});
