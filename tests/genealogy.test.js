import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { wouldCreateCycle, siblings, derive, ancestors, descendants, lineOfSuccession } from '../server/domain/genealogy.js';
import { layout } from '../server/domain/familyLayout.js';
import { successionWarnings } from '../server/modules/dynasties.js';

const E = (from, to, type = 'biological_parent') => ({ id: `${from}>${to}`, from, to, type });

test('domain: cycle detection on parent edges', () => {
  const edges = [E('a', 'b'), E('b', 'c')];
  assert.equal(wouldCreateCycle(edges, 'c', 'a'), true, 'grandchild cannot be parent of grandparent');
  assert.equal(wouldCreateCycle(edges, 'a', 'a'), true);
  assert.equal(wouldCreateCycle(edges, 'a', 'c'), false, 'skip-generation parent is not a loop');
  assert.equal(wouldCreateCycle(edges, 'x', 'a'), false);
});

test('domain: full vs half siblings, ancestors, descendants, line of succession', () => {
  const edges = [E('p', 'c1'), E('q', 'c1'), E('p', 'c2'), E('q', 'c2'), E('p', 'c3'), E('r', 'c3'), E('c1', 'g1'), E('g1', 'gg1')];
  const s = siblings(edges, 'c1');
  assert.deepEqual(s.full, ['c2']);
  assert.deepEqual(s.half, ['c3']);
  assert.deepEqual(derive(edges, 'g1').grandparents.sort(), ['p', 'q']);
  assert.deepEqual(ancestors(edges, 'gg1').map((x) => x.id), ['g1', 'c1', 'p', 'q']);
  assert.equal(descendants(edges, 'p').length, 5);
  const birth = { c1: 1, c2: 2, c3: 3 };
  assert.deepEqual(lineOfSuccession(edges, 'p', (c) => birth[c] ?? null).slice(0, 3), ['c1', 'g1', 'gg1']);
});

test('layout: deterministic, parents above children, spouses adjacent', () => {
  const edges = [E('p', 'c1'), E('q', 'c1'), E('p', 'c2'), E('q', 'c2'), E('p', 'q', 'spouse')];
  const ids = ['c2', 'q', 'p', 'c1'];
  const a = layout({ ids, edges, type: 'vertical' });
  const b = layout({ ids: [...ids].reverse(), edges: [...edges].reverse(), type: 'vertical' });
  assert.deepEqual(a, b, 'input order does not change the result');
  const n = Object.fromEntries(a.nodes.map((x) => [x.id, x]));
  assert.ok(n.p.y < n.c1.y && n.q.y < n.c2.y);
  assert.equal(n.p.y, n.q.y);
  assert.equal(Math.abs(n.p.x - n.q.x), 170 + 40, 'spouses sit side by side');
  const h = layout({ ids, edges, type: 'horizontal' });
  assert.ok(h.nodes.find((x) => x.id === 'p').x < h.nodes.find((x) => x.id === 'c1').x, 'horizontal runs left to right');
});

const date = (cal, year, extra = {}) => ({ calendarId: cal, precision: 'year', year, ...extra });
const rec = (id, role, s, e, name = id) => ({ id, role, character: { title: name }, startDate: s, endDate: e });
const D = (year, span = 1) => ({ calendarId: 'c', sortKey: year * 365, range: { start: year * 365, end: year * 365 + span * 365 - 1 }, display: String(year) });

test('succession warnings: overlap, gap, unknown dates, co-ruler is fine', () => {
  const w1 = successionWarnings([rec('a', 'ruler', D(1000), D(1020)), rec('b', 'ruler', D(1010), D(1030))]);
  assert.ok(w1.some((w) => /overlaps/.test(w.message)));
  const w2 = successionWarnings([rec('a', 'ruler', D(1000), D(1020)), rec('b', 'co-ruler', D(1010), D(1030))]);
  assert.equal(w2.filter((w) => w.level === 'warning').length, 0);
  const w3 = successionWarnings([rec('a', 'ruler', D(1000), D(1010)), rec('b', 'ruler', D(1030), D(1040))]);
  assert.ok(w3.some((w) => /gap/.test(w.message)));
  const w4 = successionWarnings([rec('a', 'ruler', D(1000), D(1010)), rec('i', 'interregnum', D(1011), D(1029)), rec('b', 'ruler', D(1030), D(1040))]);
  assert.equal(w4.filter((w) => /gap/.test(w.message)).length, 0, 'interregnum explains the gap');
  const w5 = successionWarnings([rec('a', 'ruler', null, null)]);
  assert.ok(w5.some((w) => /unknown/.test(w.message)));
  const w6 = successionWarnings([rec('a', 'ruler', D(1000), D(1010)), rec('b', 'ruler', D(1010), D(1020))]);
  assert.equal(w6.filter((w) => w.level === 'warning').length, 0, 'coarse same-year handover is not flagged');
});

async function setup() {
  const t = await startTestServer();
  const w = (await t.post('/api/worlds', { name: 'Genea' })).data;
  const W = `/api/worlds/${w.id}`;
  const mk = async (title, type = 'character') => (await t.post(`${W}/entries`, { title, entryType: type })).data.id;
  return { t, W, cal: w.defaultCalendarId, mk };
}

test('family API: validation, cycles, duplicates, derived family, cascade', async () => {
  const { t, W, mk } = await setup();
  try {
    const [a, b, c, d] = [await mk('Aldric'), await mk('Brenna'), await mk('Cael'), await mk('Dara')];
    const place = await mk('Keep', 'location');
    const fam = (from, to, type, extra = {}) => t.post(`${W}/family/relationships`, { fromId: from, toId: to, type, ...extra });
    assert.equal((await fam(a, a, 'biological_parent')).status, 422, 'self');
    assert.equal((await fam(a, place, 'biological_parent')).status, 422, 'must be a character');
    assert.equal((await fam(a, b, 'cousin')).status, 400, 'unknown type');
    assert.equal((await fam(a, b, 'biological_parent')).status, 200);
    assert.equal((await fam(a, b, 'biological_parent')).status, 409, 'duplicate');
    assert.equal((await fam(b, c, 'biological_parent')).status, 200);
    assert.equal((await fam(c, a, 'adoptive_parent')).status, 422, 'ancestry cycle');
    assert.equal((await fam(c, a, 'biological_parent')).status, 422);
    assert.equal((await fam(c, a, 'guardian')).status, 200, 'guardianship is not ancestry');
    assert.equal((await fam(a, d, 'spouse')).status, 200);
    assert.equal((await fam(d, a, 'former_spouse')).status, 409, 'one marriage record per pair');
    const f = (await t.get(`${W}/family/characters/${c}`)).data;
    assert.equal(f.parents[0].other.title, 'Brenna');
    assert.equal(f.grandparents[0].title, 'Aldric');
    // deleting a character removes only the edges, never other characters
    await t.del(`${W}/entries/${b}`);
    const f2 = (await t.get(`${W}/family/characters/${c}`)).data;
    assert.equal(f2.parents.length, 0);
    assert.equal((await t.get(`${W}/entries/${a}`)).status, 200);
  } finally { await t.close(); }
});

test('family API: parent-born-after-child warning (same calendar only)', async () => {
  const { t, W, cal, mk } = await setup();
  try {
    const [gp, p, ch] = [await mk('Grand'), await mk('Parent'), await mk('Child')];
    const fam = (f, to, extra) => t.post(`${W}/family/relationships`, { fromId: f, toId: to, type: 'biological_parent', ...extra });
    await fam(gp, p, { startDate: date(cal, 1200) }); // Parent born 1200
    const r = await fam(p, ch, { startDate: date(cal, 1190) }); // Child born 1190: parent younger
    assert.equal(r.status, 200);
    assert.ok(r.data.warnings.some((x) => /born on or after/.test(x)));
    const ok = await fam(gp, ch, { startDate: date(cal, 1250) });
    assert.equal(ok.status, 200);
    assert.equal((await fam(p, ch, {})).status, 409);
  } finally { await t.close(); }
});

test('tree + layouts: manual positions never change relationships', async () => {
  const { t, W, mk } = await setup();
  try {
    const [a, b, c] = [await mk('A'), await mk('B'), await mk('C')];
    await t.post(`${W}/family/relationships`, { fromId: a, toId: b, type: 'biological_parent' });
    await t.post(`${W}/family/relationships`, { fromId: b, toId: c, type: 'biological_parent' });
    const id = (await t.post(`${W}/family/layouts`, { name: 'Main', rootId: b, type: 'vertical', settings: { depth: 3 } })).data.id;
    let tree = (await t.get(`${W}/family/layouts/${id}/tree`)).data;
    assert.equal(tree.nodes.length, 3);
    assert.equal(tree.edges.length, 2);
    await t.put(`${W}/family/layouts/${id}/positions`, { positions: [{ characterId: c, x: 500, y: 700 }] });
    tree = (await t.get(`${W}/family/layouts/${id}/tree`)).data;
    const nc = tree.nodes.find((n) => n.id === c);
    assert.deepEqual([nc.x, nc.y, nc.manual], [500, 700, true]);
    assert.equal((await t.get(`${W}/family/relationships?characterId=${c}`)).data.items.length, 1);
    await t.put(`${W}/family/layouts/${id}/positions`, { reset: true });
    assert.equal((await t.get(`${W}/family/layouts/${id}/tree`)).data.nodes.find((n) => n.id === c).manual, false);
    assert.equal((await t.post(`${W}/family/layouts`, { name: '' })).status, 400);
    await t.del(`${W}/family/layouts/${id}`);
    assert.equal((await t.get(`${W}/family/relationships`)).data.items.length, 2, 'layout delete leaves genealogy intact');
  } finally { await t.close(); }
});

test('dynasties + succession API', async () => {
  const { t, W, cal, mk } = await setup();
  try {
    const [k1, k2] = [await mk('King One'), await mk('King Two')];
    const dyn = (await t.post(`${W}/dynasties`, { name: 'House Vale', founderId: k1, originDate: date(cal, 900) })).data.id;
    assert.equal((await t.post(`${W}/dynasties`, { name: '' })).status, 400);
    assert.equal((await t.post(`${W}/dynasties/${dyn}/members`, { characterId: k1, membershipType: 'birth' })).status, 200);
    assert.equal((await t.post(`${W}/dynasties/${dyn}/members`, { characterId: k1, membershipType: 'birth' })).status, 409);
    const d = (await t.get(`${W}/dynasties/${dyn}`)).data;
    assert.equal(d.members.length, 1);
    assert.match(d.originDate.display, /900/);
    const title = (await t.post(`${W}/titles`, { name: 'King of Vale' })).data.id;
    assert.equal((await t.post(`${W}/succession`, { titleId: title, role: 'ruler' })).status, 422, 'ruler needs a character');
    const r1 = (await t.post(`${W}/succession`, { titleId: title, characterId: k1, dynastyId: dyn, startDate: date(cal, 1000), endDate: date(cal, 1020) })).data.id;
    assert.equal((await t.post(`${W}/succession`, { titleId: title, characterId: k2, startDate: date(cal, 1010), endDate: date(cal, 1000) })).status, 422, 'end before start');
    await t.post(`${W}/succession`, { titleId: title, characterId: k2, startDate: date(cal, 1010), endDate: date(cal, 1030) });
    const s = (await t.get(`${W}/titles/${title}/succession`)).data;
    assert.equal(s.records[0].character.title, 'King One');
    assert.ok(s.warnings.some((w) => /overlaps/.test(w.message)));
    await t.del(`${W}/succession/${r1}`);
    assert.equal((await t.get(`${W}/titles/${title}/succession`)).data.warnings.filter((w) => w.level === 'warning').length, 0);
    assert.equal((await t.del(`${W}/titles/${title}`)).status, 409, 'deleting a title with records needs force');
    // deleting dynasty keeps characters
    await t.del(`${W}/dynasties/${dyn}`);
    assert.equal((await t.get(`${W}/entries/${k1}`)).status, 200);
  } finally { await t.close(); }
});
