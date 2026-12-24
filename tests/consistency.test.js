import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const date = (cal, year) => ({ calendarId: cal, precision: 'year', year });

test('consistency check: finds impossible dates, duplicate names, unlinked mentions; ignore and fix work', async () => {
  const t = await startTestServer();
  try {
    const w = (await t.post('/api/worlds', { name: 'W' })).data, W = `/api/worlds/${w.id}`, cal = w.defaultCalendarId;
    const mk = async (title, type = 'character') => (await t.post(`${W}/entries`, { title, entryType: type })).data.id;
    const check = async (q = '') => (await t.get(`${W}/consistency${q}`)).data;
    const empty = await check();
    assert.equal(empty.counts.warning, 0);

    // family: parent born after child
    const [gp, p, c] = [await mk('Grand'), await mk('Parent'), await mk('Child')];
    const fam = (f, to, extra) => t.post(`${W}/family/relationships`, { fromId: f, toId: to, type: 'biological_parent', ...extra });
    await fam(gp, p, { startDate: date(cal, 1200) }); await fam(p, c, { startDate: date(cal, 1190) });
    // ruling before birth + deceased still ruling
    const title = (await t.post(`${W}/titles`, { name: 'King of Vale' })).data.id;
    await t.post(`${W}/succession`, { titleId: title, characterId: c, startDate: date(cal, 1150) });
    // an event that predates a participant
    const battle = await mk('Battle of Ash', 'event');
    await t.put(`${W}/events/by-entry/${battle}`, { startDate: date(cal, 1195), participants: [{ entryId: c, role: 'soldier' }] }); // child (born 1190) is fine; use parent (born 1200)
    await t.put(`${W}/events/by-entry/${battle}`, { startDate: date(cal, 1195), participants: [{ entryId: p, role: 'soldier' }] });
    // duplicates, similar names, unlinked mention, empty entries
    await mk('Valdor', 'kingdom'); await mk('Valdor', 'kingdom'); await mk('The Ivory Keep', 'location'); await mk('Ivory Keep!', 'location');
    const bard = await mk('Bard');
    await t.put(`${W}/entries/${bard}/document`, { markdown: 'He sang of Grand and of the war in Valdor.', baseVersion: 1 });

    const r = await check();
    const kinds = new Set(r.items.map((i) => i.check));
    for (const k of ['parent-younger', 'rule-before-birth', 'event-before-birth', 'duplicate-title', 'similar-title', 'unlinked-mention', 'empty-entries']) assert.ok(kinds.has(k), `finds ${k} (got ${[...kinds]})`);
    assert.ok(r.counts.warning >= 4 && r.counts.info >= 2);
    const um = r.items.find((i) => i.check === 'unlinked-mention' && i.entries[0].id === bard);
    assert.match(um.message, /Grand/); assert.doesNotMatch(um.message, /Valdor/, 'ambiguous (duplicate) names are not suggested');
    assert.equal(r.items[0].severity, 'warning', 'warnings come first');

    // linking removes the unlinked-mention note
    await t.put(`${W}/entries/${bard}/document`, { markdown: `He sang of [[Grand|${gp}]].`, baseVersion: 2 });
    assert.ok(!(await check()).items.some((i) => i.check === 'unlinked-mention'));

    // ignoring hides an issue (and is remembered); showing ignored brings it back
    const first = r.items.find((i) => i.check === 'parent-younger');
    assert.equal((await t.post(`${W}/consistency/ignore`, { key: first.key })).status, 200);
    const after = await check();
    assert.ok(!after.items.some((i) => i.key === first.key)); assert.equal(after.counts.ignored, 1);
    assert.ok((await check('?ignored=1')).items.some((i) => i.key === first.key && i.ignored));
    await t.post(`${W}/consistency/ignore`, { key: first.key, ignore: false });
    assert.ok((await check()).items.some((i) => i.key === first.key));

    // a category that doesn't fit the type is reported and can be cleared
    const geo = (await t.get(`${W}/categories`)).data.items.find((x) => x.name === 'Geography').id;
    const loc = await mk('Hold', 'location'); await t.patch(`${W}/entries/${loc}`, { categoryId: geo });
    await t.patch(`${W}/categories/${geo}`, { appliesTo: ['kingdom'] });
    const mm = (await check()).items.find((i) => i.check === 'category-mismatch');
    assert.ok(mm && mm.fix.kind === 'clearCategory');
    assert.equal((await t.post(`${W}/consistency/fix`, mm.fix)).status, 200);
    assert.ok(!(await check()).items.some((i) => i.check === 'category-mismatch'));
    assert.equal((await t.post(`${W}/consistency/fix`, { kind: 'wipe', entryId: loc })).status, 400);
  } finally { await t.close(); }
});
