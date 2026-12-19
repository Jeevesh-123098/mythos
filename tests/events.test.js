import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

async function setup() {
  const t = await startTestServer();
  const w = (await t.post('/api/worlds', { name: 'Chronicle World' })).data, W = `/api/worlds/${w.id}`;
  const cals = (await t.get(`${W}/calendars`)).data;
  const g = cals.items[0], ce = g.eras[0].id;
  const ent = async (title, entryType) => (await t.post(`${W}/entries`, { title, entryType })).data.id;
  const date = (year, extra = {}) => ({ calendarId: g.id, eraId: ce, precision: 'year', year, ...extra });
  return { t, W, g, ce, ent, date };
}

test('events: lazy row, dates, participants, locations; invalid ranges rejected', async () => {
  const { t, W, g, ce, ent, date } = await setup();
  try {
    const battle = await ent('Battle of Ash', 'event'), hero = await ent('Hero', 'character'), place = await ent('Ashford', 'location');
    // plain list includes events that have no structured row yet
    let r = (await t.get(`${W}/events`)).data;
    assert.equal(r.items.length, 1); assert.equal(r.items[0].eventId, null); assert.equal(r.items[0].startDate, null);
    // non-event entries cannot be used as events
    assert.equal((await t.get(`${W}/events/by-entry/${hero}`)).status, 422);

    r = await t.put(`${W}/events/by-entry/${battle}`, {
      eventType: 'battle', dateDescription: 'at dawn',
      startDate: { calendarId: g.id, eraId: ce, precision: 'exact', year: 300, month: 4, day: 12 },
      endDate: { calendarId: g.id, eraId: ce, precision: 'exact', year: 300, month: 4, day: 14 },
      participants: [{ entryId: hero, role: 'commander' }], locations: [{ entryId: place, notes: 'the ford' }],
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.startDate.display, '12 April 300 CE');
    assert.equal(r.data.participants[0].title, 'Hero'); assert.equal(r.data.locations[0].notes, 'the ford');
    assert.ok(r.data.eventId);

    // end before start -> 422; end without start -> 422; mixed calendars -> 422
    r = await t.put(`${W}/events/by-entry/${battle}`, { endDate: { calendarId: g.id, eraId: ce, precision: 'exact', year: 300, month: 4, day: 1 } });
    assert.equal(r.status, 422);
    // the failed save changed nothing (transaction rolled back)
    assert.equal((await t.get(`${W}/events/by-entry/${battle}`)).data.endDate.display, '14 April 300 CE');
    r = await t.put(`${W}/events/by-entry/${battle}`, { startDate: null });
    assert.equal(r.status, 422);
    const other = (await t.post(`${W}/calendars`, { name: 'Other', months: [{ name: 'One', days: 10 }], weekdays: [], eras: [], rules: [] })).data.id;
    r = await t.put(`${W}/events/by-entry/${battle}`, { endDate: { calendarId: other, precision: 'year', year: 301 } });
    assert.equal(r.status, 422);
    // invalid calendar date (day 31 of April)
    r = await t.put(`${W}/events/by-entry/${battle}`, { startDate: { calendarId: g.id, eraId: ce, precision: 'exact', year: 300, month: 4, day: 31 } });
    assert.equal(r.status, 422);

    // appearances for hero and place
    assert.equal((await t.get(`${W}/events/appearances/${hero}`)).data.items[0].role, 'commander');
    assert.equal((await t.get(`${W}/events/appearances/${place}`)).data.items[0].role, 'location');
    // filters
    assert.equal((await t.get(`${W}/events?participant=${hero}`)).data.items.length, 1);
    assert.equal((await t.get(`${W}/events?type=treaty`)).data.items.length, 0);
    assert.equal((await t.get(`${W}/events?q=ash`)).data.items.length, 1);
    // deleting a participant entry removes only the link, not the event
    await t.del(`${W}/entries/${hero}`);
    assert.equal((await t.get(`${W}/events/by-entry/${battle}`)).data.participants.length, 0);
  } finally { await t.close(); }
});

test('timeline: ordered by date, undated bucket, other-calendar bucket, precision kept', async () => {
  const { t, W, g, ce, ent, date } = await setup();
  try {
    const mk = async (title, startDate, extra = {}) => { const id = await ent(title, 'event'); const r = await t.put(`${W}/events/by-entry/${id}`, { startDate, ...extra }); assert.equal(r.status, 200, JSON.stringify(r.data)); return id; };
    await mk('Late', date(900));
    await mk('Early', date(100));
    await mk('Exact', { calendarId: g.id, eraId: ce, precision: 'exact', year: 500, month: 6, day: 1 }, { eventType: 'treaty' });
    await mk('Guess', { calendarId: g.id, eraId: ce, precision: 'approximate', year: 700, approximationText: 'about then' });
    const warYear = await mk('War', date(200), { endDate: date(210) });
    await ent('No date', 'event');
    await mk('Unknown', { calendarId: g.id, precision: 'unknown' });
    const other = (await t.post(`${W}/calendars`, { name: 'Elven', months: [{ name: 'One', days: 100 }], weekdays: [], eras: [], rules: [] })).data.id;
    await mk('Elven event', { calendarId: other, precision: 'year', year: 5 });

    const tl = (await t.get(`${W}/timeline?calendarId=${g.id}`)).data;
    assert.deepEqual(tl.items.map((i) => i.title), ['Early', 'War', 'Exact', 'Guess', 'Late']);
    assert.deepEqual(tl.undated.map((i) => i.title).sort(), ['No date', 'Unknown']);
    assert.equal(tl.otherCalendars.length, 1); assert.equal(tl.otherCalendars[0].calendarName, 'Elven');
    assert.match(tl.note, /not comparable/);
    const war = tl.items.find((i) => i.title === 'War');
    assert.equal(war.isRange, true); assert.ok(war.endYear - war.startYear > 10.9 && war.endYear - war.startYear < 11.1);
    const early = tl.items.find((i) => i.title === 'Early');
    assert.equal(early.isRange, false); assert.equal(early.uncertain, true, 'year precision is shown as uncertain, not as an exact day');
    assert.equal(tl.items.find((i) => i.title === 'Guess').approximate, true);
    assert.equal(tl.items.find((i) => i.title === 'Exact').uncertain, false);

    // filters
    assert.deepEqual((await t.get(`${W}/timeline?calendarId=${g.id}&from=450&to=750`)).data.items.map((i) => i.title), ['Exact', 'Guess']);
    assert.deepEqual((await t.get(`${W}/timeline?calendarId=${g.id}&types=treaty`)).data.items.map((i) => i.title), ['Exact']);
    assert.equal((await t.get(`${W}/timeline?calendarId=${g.id}&from=abc`)).status, 400);
    // periods render as bars on the same axis
    const p = await t.post(`${W}/periods`, { name: 'Age of Embers', startDate: date(150), endDate: date(450) });
    assert.equal(p.status, 200);
    const tl2 = (await t.get(`${W}/timeline?calendarId=${g.id}`)).data;
    assert.equal(tl2.periods[0].title, 'Age of Embers'); assert.equal(tl2.periods[0].isRange, true);
    void warYear;
  } finally { await t.close(); }
});

test('chronicles: ordered events with notes, reorder, event deletion, periods CRUD', async () => {
  const { t, W, ent, date } = await setup();
  try {
    const a = await ent('Alpha', 'event'), b = await ent('Beta', 'event'), c = await ent('Gamma', 'event');
    const id = (await t.post(`${W}/chronicles`, { name: 'The Long War', narrative: 'Intro text' })).data.id;
    let r = await t.put(`${W}/chronicles/${id}/events`, { events: [{ entryId: a, narrativeNote: 'first' }, { entryId: b }, { entryId: c, narrativeNote: 'last' }, { entryId: a }] });
    assert.deepEqual(r.data.events.map((e) => e.title), ['Alpha', 'Beta', 'Gamma'], 'duplicates collapse');
    r = await t.put(`${W}/chronicles/${id}/events`, { events: [{ entryId: c, narrativeNote: 'last' }, { entryId: a, narrativeNote: 'first' }] });
    const got = (await t.get(`${W}/chronicles/${id}`)).data;
    assert.deepEqual(got.events.map((e) => e.title), ['Gamma', 'Alpha']);
    assert.equal(got.events[1].narrativeNote, 'first');
    assert.equal((await t.get(`${W}/chronicles`)).data.items[0].eventCount, 2);
    assert.equal((await t.patch(`${W}/chronicles/${id}`, { name: 'Renamed' })).data.name, 'Renamed');
    assert.equal((await t.put(`${W}/chronicles/${id}/events`, { events: [{ entryId: 'nope' }] })).status, 404);
    // deleting an event entry removes it from the chronicle but keeps the chronicle
    await t.del(`${W}/entries/${c}`);
    assert.deepEqual((await t.get(`${W}/chronicles/${id}`)).data.events.map((e) => e.title), ['Alpha']);
    // deleting a chronicle leaves events alone
    await t.del(`${W}/chronicles/${id}`);
    assert.equal((await t.get(`${W}/events`)).data.items.length, 2);

    // periods
    const p = (await t.post(`${W}/periods`, { name: 'Dark Age', startDate: date(10), endDate: date(50), description: 'x' })).data.id;
    let per = (await t.put(`${W}/periods/${p}`, { name: 'Darker Age' })).data;
    assert.equal(per.name, 'Darker Age'); assert.equal(per.startDate.display, '10 CE', 'dates survive a name-only update');
    assert.equal((await t.put(`${W}/periods/${p}`, { endDate: date(5) })).status, 422);
    assert.equal((await t.post(`${W}/periods`, { name: '' })).status, 400);
    await t.del(`${W}/periods/${p}`);
    assert.equal((await t.get(`${W}/periods`)).data.items.length, 0);
  } finally { await t.close(); }
});
