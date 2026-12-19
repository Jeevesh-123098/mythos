import { newId } from '../core/ids.js';
import { badRequest, notFound, conflict, requireString, unprocessable } from '../core/errors.js';
import { requireEntry, summaries, summary } from '../infrastructure/entryQueries.js';
import { saveDate, loadDate, deleteDate } from '../infrastructure/dates.js';
import { lineOfSuccession } from '../domain/genealogy.js';
import { loadEdges, birthOf } from './family.js';

export const name = 'dynasties';

const MEMBERSHIP = ['birth', 'marriage', 'adoption', 'honorary', 'other'];
const SUCC_TYPES = ['created', 'hereditary', 'election', 'conquest', 'appointment', 'usurpation', 'regency', 'other'];
const ROLES = ['ruler', 'co-ruler', 'regent', 'claimant', 'interregnum'];
const STATUSES = ['established', 'disputed', 'claimed', 'contested'];

/**
 * Validation warnings for the records of ONE title (never blocks saving).
 * records: [{id, role, character?:{title}, startDate?, endDate?}] where dates carry {calendarId, sortKey, range:{start,end}}.
 */
export function successionWarnings(records) {
  const out = [];
  const label = (r) => r.character?.title || (r.role === 'interregnum' ? 'Interregnum' : 'Unknown ruler');
  const known = (d) => d && d.sortKey != null && d.range;
  const sorted = [...records].sort((a, b) => (known(a.startDate) ? a.startDate.sortKey : Infinity) - (known(b.startDate) ? b.startDate.sortKey : Infinity) || a.id.localeCompare(b.id));
  for (const r of sorted) {
    if (!known(r.startDate)) out.push({ level: 'info', recordId: r.id, message: `${label(r)}: the start date is unknown, so the order of rule is uncertain.` });
  }
  const cals = new Set(records.flatMap((r) => [r.startDate, r.endDate]).filter(known).map((d) => d.calendarId));
  if (cals.size > 1) out.push({ level: 'info', message: 'Records use more than one calendar; they cannot be compared automatically.' });
  const rulers = sorted.filter((r) => r.role === 'ruler' && known(r.startDate));
  for (let i = 0; i < rulers.length; i++) {
    for (let j = i + 1; j < rulers.length; j++) {
      const a = rulers[i], b = rulers[j];
      if (a.startDate.calendarId !== b.startDate.calendarId) continue;
      if (!a.endDate) {
        if (j === i + 1) out.push({ level: 'warning', recordId: a.id, message: `${label(a)} has no end date, but ${label(b)} begins ruling (${b.startDate.display}).` });
        continue;
      }
      if (!known(a.endDate) || a.endDate.calendarId !== b.startDate.calendarId) continue;
      // Certain overlap only: even the earliest possible end is after the latest possible start.
      if (a.endDate.range.start > b.startDate.range.end) out.push({ level: 'warning', recordId: a.id, message: `${label(a)} (until ${a.endDate.display}) overlaps ${label(b)} (from ${b.startDate.display}). Mark one as co-ruler if this is intended.` });
    }
  }
  for (let i = 0; i + 1 < rulers.length; i++) {
    const a = rulers[i], b = rulers[i + 1];
    if (!known(a.endDate) || a.endDate.calendarId !== b.startDate.calendarId) continue;
    if (a.endDate.range.end + 1 < b.startDate.range.start) {
      const covered = records.some((r) => r.role === 'interregnum' && known(r.startDate) && r.startDate.sortKey >= a.endDate.range.start && r.startDate.sortKey <= b.startDate.range.end);
      if (!covered) out.push({ level: 'warning', recordId: a.id, message: `There is a gap between ${label(a)} (ends ${a.endDate.display}) and ${label(b)} (starts ${b.startDate.display}). Add an interregnum record if the throne was vacant.` });
    }
  }
  return out;
}

const dynastyOut = (world, r, sum) => ({
  id: r.DynastyId, name: r.Name, description: r.Description, founderId: r.FounderEntryId, founder: r.FounderEntryId ? sum?.get(r.FounderEntryId) : null,
  originDate: loadDate(world, r.OriginDateId), historyEntryId: r.HistoryEntryId, history: r.HistoryEntryId ? sum?.get(r.HistoryEntryId) : null, coatOfArmsAssetId: r.CoatOfArmsAssetId,
});

function recordOut(world, r, sum, titles) {
  return {
    id: r.SuccessionRecordId, titleId: r.TitleId, title: titles?.get(r.TitleId) ?? null, characterId: r.CharacterEntryId, character: r.CharacterEntryId ? sum.get(r.CharacterEntryId) : null,
    dynastyId: r.DynastyId, dynastyName: r.DynastyId ? world.db.get('SELECT Name FROM Dynasties WHERE DynastyId = ?', r.DynastyId)?.Name : null,
    startDate: loadDate(world, r.StartDateId), endDate: loadDate(world, r.EndDateId), type: r.SuccessionType, role: r.Role, status: r.Status, notes: r.Notes,
  };
}
const orderRecords = (arr) => arr.sort((a, b) => (a.startDate?.sortKey ?? Infinity) - (b.startDate?.sortKey ?? Infinity) || a.id.localeCompare(b.id));

function validateRecord(db, b, world) {
  if (b.role && !ROLES.includes(b.role)) throw badRequest('Unknown role');
  if (b.type && !SUCC_TYPES.includes(b.type)) throw badRequest('Unknown succession type');
  if (b.status && !STATUSES.includes(b.status)) throw badRequest('Unknown status');
  if ((b.role || 'ruler') !== 'interregnum' && !b.characterId) throw unprocessable('Choose the character who held the title');
  if (b.characterId) requireEntry(db, b.characterId, 'character');
  if (b.dynastyId && !db.get('SELECT 1 FROM Dynasties WHERE DynastyId = ?', b.dynastyId)) throw notFound('Dynasty');
  const s = b.startDate, e = b.endDate;
  if (s && e && s.calendarId === e.calendarId && s.precision !== 'unknown' && e.precision !== 'unknown' && s.year != null && e.year != null) {
    // compare using the engine via temporary saved dates would be heavy; compare via era-aware absolute day
    const cal = world.calendar(s.calendarId);
    const a = cal.eras.find((x) => x.id === s.eraId), c = cal.eras.find((x) => x.id === e.eraId);
    const abs = (d, era) => (era ? (era.backward ? era.offset - d.year : era.offset + d.year) : d.year);
    if (abs(e, c) < abs(s, a)) throw unprocessable('The end date is before the start date');
  }
}

export function register(router) {
  const base = '/api/worlds/:wid';

  // ---------- dynasties ----------
  router.get(`${base}/dynasties`, (ctx) => {
    const db = ctx.db, rows = db.all('SELECT d.*, (SELECT COUNT(*) FROM DynastyMembers m WHERE m.DynastyId = d.DynastyId) AS Members FROM Dynasties d ORDER BY d.Name COLLATE NOCASE');
    const sum = summaries(db, rows.flatMap((r) => [r.FounderEntryId, r.HistoryEntryId]));
    return { items: rows.map((r) => ({ ...dynastyOut(ctx.world, r, sum), memberCount: r.Members })) };
  });
  router.post(`${base}/dynasties`, (ctx) => {
    const db = ctx.db, b = ctx.body, world = ctx.world;
    const nm = requireString(b.name, 'Dynasty name', { max: 150 });
    if (b.founderId) requireEntry(db, b.founderId, 'character');
    if (b.historyEntryId) requireEntry(db, b.historyEntryId);
    const id = newId();
    db.tx(() => {
      const od = saveDate(world, b.originDate || null);
      db.run('INSERT INTO Dynasties (DynastyId, Name, Description, FounderEntryId, OriginDateId, HistoryEntryId, CoatOfArmsAssetId) VALUES (?,?,?,?,?,?,?)', id, nm, String(b.description || '').slice(0, 10000), b.founderId || null, od, b.historyEntryId || null, b.coatOfArmsAssetId || null);
    });
    return { id };
  });
  router.get(`${base}/characters/:id/dynasties`, (ctx) => {
    const db = ctx.db;
    const rows = db.all('SELECT m.*, d.Name AS DName FROM DynastyMembers m JOIN Dynasties d ON d.DynastyId = m.DynastyId WHERE m.CharacterEntryId = ? ORDER BY d.Name', ctx.params.id);
    return { items: rows.map((r) => ({ dynastyId: r.DynastyId, name: r.DName, membershipType: r.MembershipType, startDate: loadDate(ctx.world, r.StartDateId), endDate: loadDate(ctx.world, r.EndDateId), notes: r.Notes })) };
  });
  router.get(`${base}/characters/:id/succession`, (ctx) => {
    const db = ctx.db, rows = db.all('SELECT * FROM SuccessionRecords WHERE CharacterEntryId = ?', ctx.params.id);
    const titles = new Map(db.all('SELECT * FROM RoyalTitles').map((t) => [t.TitleId, t.Name]));
    const sum = summaries(db, [ctx.params.id]);
    return { items: orderRecords(rows.map((r) => recordOut(ctx.world, r, sum, titles))) };
  });
  router.get(`${base}/dynasties/:id`, (ctx) => {
    const db = ctx.db, world = ctx.world;
    const r = db.get('SELECT * FROM Dynasties WHERE DynastyId = ?', ctx.params.id);
    if (!r) throw notFound('Dynasty');
    const members = db.all('SELECT * FROM DynastyMembers WHERE DynastyId = ?', r.DynastyId);
    const recs = db.all('SELECT * FROM SuccessionRecords WHERE DynastyId = ?', r.DynastyId);
    const sum = summaries(db, [r.FounderEntryId, r.HistoryEntryId, ...members.map((m) => m.CharacterEntryId), ...recs.map((x) => x.CharacterEntryId)]);
    const titles = new Map(db.all('SELECT * FROM RoyalTitles').map((t) => [t.TitleId, t.Name]));
    return {
      ...dynastyOut(world, r, sum),
      members: members.map((m) => ({ characterId: m.CharacterEntryId, character: sum.get(m.CharacterEntryId), membershipType: m.MembershipType, startDate: loadDate(world, m.StartDateId), endDate: loadDate(world, m.EndDateId), notes: m.Notes }))
        .sort((a, b) => a.character.title.localeCompare(b.character.title)),
      rulers: orderRecords(recs.map((x) => recordOut(world, x, sum, titles))),
    };
  });
  router.patch(`${base}/dynasties/:id`, (ctx) => {
    const db = ctx.db, b = ctx.body, world = ctx.world;
    const r = db.get('SELECT * FROM Dynasties WHERE DynastyId = ?', ctx.params.id);
    if (!r) throw notFound('Dynasty');
    if (b.founderId) requireEntry(db, b.founderId, 'character');
    if (b.historyEntryId) requireEntry(db, b.historyEntryId);
    if (b.coatOfArmsAssetId && !db.get('SELECT 1 FROM Assets WHERE AssetId = ?', b.coatOfArmsAssetId)) throw notFound('Asset');
    db.tx(() => {
      const od = 'originDate' in b ? saveDate(world, b.originDate || null, r.OriginDateId) : r.OriginDateId;
      db.run('UPDATE Dynasties SET Name=?, Description=?, FounderEntryId=?, OriginDateId=?, HistoryEntryId=?, CoatOfArmsAssetId=? WHERE DynastyId=?',
        'name' in b ? requireString(b.name, 'Dynasty name', { max: 150 }) : r.Name, 'description' in b ? String(b.description || '').slice(0, 10000) : r.Description,
        'founderId' in b ? b.founderId || null : r.FounderEntryId, od, 'historyEntryId' in b ? b.historyEntryId || null : r.HistoryEntryId, 'coatOfArmsAssetId' in b ? b.coatOfArmsAssetId || null : r.CoatOfArmsAssetId, r.DynastyId);
    });
    return {};
  });
  router.delete(`${base}/dynasties/:id`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM Dynasties WHERE DynastyId = ?', ctx.params.id);
    if (!r) throw notFound('Dynasty');
    db.tx(() => { db.run('DELETE FROM Dynasties WHERE DynastyId = ?', r.DynastyId); deleteDate(ctx.world, r.OriginDateId); }); // characters are untouched; succession records keep their data
    return {};
  });

  // members
  router.post(`${base}/dynasties/:id/members`, (ctx) => {
    const db = ctx.db, b = ctx.body, world = ctx.world;
    if (!db.get('SELECT 1 FROM Dynasties WHERE DynastyId = ?', ctx.params.id)) throw notFound('Dynasty');
    requireEntry(db, b.characterId, 'character');
    const type = b.membershipType || 'birth';
    if (!MEMBERSHIP.includes(type)) throw badRequest('Unknown membership type');
    if (db.get('SELECT 1 FROM DynastyMembers WHERE DynastyId=? AND CharacterEntryId=? AND MembershipType=?', ctx.params.id, b.characterId, type)) throw conflict('That character is already a member with this membership type');
    db.tx(() => {
      const s = saveDate(world, b.startDate || null), e = saveDate(world, b.endDate || null);
      db.run('INSERT INTO DynastyMembers (DynastyId, CharacterEntryId, MembershipType, StartDateId, EndDateId, Notes) VALUES (?,?,?,?,?,?)', ctx.params.id, b.characterId, type, s, e, String(b.notes || '').slice(0, 2000));
    });
    return {};
  });
  router.patch(`${base}/dynasties/:id/members/:cid/:type`, (ctx) => {
    const db = ctx.db, b = ctx.body, world = ctx.world, { id, cid, type } = ctx.params;
    const m = db.get('SELECT * FROM DynastyMembers WHERE DynastyId=? AND CharacterEntryId=? AND MembershipType=?', id, cid, type);
    if (!m) throw notFound('Member');
    const nt = b.membershipType || type;
    if (!MEMBERSHIP.includes(nt)) throw badRequest('Unknown membership type');
    if (nt !== type && db.get('SELECT 1 FROM DynastyMembers WHERE DynastyId=? AND CharacterEntryId=? AND MembershipType=?', id, cid, nt)) throw conflict('That membership already exists');
    db.tx(() => {
      const s = 'startDate' in b ? saveDate(world, b.startDate || null, m.StartDateId) : m.StartDateId;
      const e = 'endDate' in b ? saveDate(world, b.endDate || null, m.EndDateId) : m.EndDateId;
      db.run('UPDATE DynastyMembers SET MembershipType=?, StartDateId=?, EndDateId=?, Notes=? WHERE DynastyId=? AND CharacterEntryId=? AND MembershipType=?', nt, s, e, 'notes' in b ? String(b.notes || '').slice(0, 2000) : m.Notes, id, cid, type);
    });
    return {};
  });
  router.delete(`${base}/dynasties/:id/members/:cid/:type`, (ctx) => {
    const db = ctx.db, { id, cid, type } = ctx.params;
    const m = db.get('SELECT * FROM DynastyMembers WHERE DynastyId=? AND CharacterEntryId=? AND MembershipType=?', id, cid, type);
    if (!m) throw notFound('Member');
    db.tx(() => { db.run('DELETE FROM DynastyMembers WHERE DynastyId=? AND CharacterEntryId=? AND MembershipType=?', id, cid, type); deleteDate(ctx.world, m.StartDateId); deleteDate(ctx.world, m.EndDateId); });
    return {};
  });

  // ---------- royal titles ----------
  router.get(`${base}/titles`, (ctx) => {
    const db = ctx.db, rows = db.all('SELECT t.*, (SELECT COUNT(*) FROM SuccessionRecords s WHERE s.TitleId = t.TitleId) AS Recs FROM RoyalTitles t ORDER BY t.Name COLLATE NOCASE');
    const sum = summaries(db, rows.map((r) => r.RealmEntryId));
    return { items: rows.map((r) => ({ id: r.TitleId, name: r.Name, description: r.Description, realmEntryId: r.RealmEntryId, realm: r.RealmEntryId ? sum.get(r.RealmEntryId) : null, recordCount: r.Recs })) };
  });
  router.post(`${base}/titles`, (ctx) => {
    const b = ctx.body, id = newId();
    const nm = requireString(b.name, 'Title name', { max: 150 });
    if (b.realmEntryId) requireEntry(ctx.db, b.realmEntryId);
    ctx.db.run('INSERT INTO RoyalTitles (TitleId, Name, RealmEntryId, Description) VALUES (?,?,?,?)', id, nm, b.realmEntryId || null, String(b.description || '').slice(0, 5000));
    return { id };
  });
  router.patch(`${base}/titles/:id`, (ctx) => {
    const db = ctx.db, b = ctx.body, r = db.get('SELECT * FROM RoyalTitles WHERE TitleId = ?', ctx.params.id);
    if (!r) throw notFound('Title');
    if (b.realmEntryId) requireEntry(db, b.realmEntryId);
    db.run('UPDATE RoyalTitles SET Name=?, RealmEntryId=?, Description=? WHERE TitleId=?', 'name' in b ? requireString(b.name, 'Title name', { max: 150 }) : r.Name, 'realmEntryId' in b ? b.realmEntryId || null : r.RealmEntryId, 'description' in b ? String(b.description || '') : r.Description, r.TitleId);
    return {};
  });
  router.delete(`${base}/titles/:id`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM RoyalTitles WHERE TitleId = ?', ctx.params.id);
    if (!r) throw notFound('Title');
    const n = db.value('SELECT COUNT(*) FROM SuccessionRecords WHERE TitleId = ?', r.TitleId);
    if (n && ctx.query.force !== '1') throw conflict(`This title has ${n} succession record(s) that will be deleted with it.`, { records: n });
    db.tx(() => {
      for (const s of db.all('SELECT StartDateId, EndDateId FROM SuccessionRecords WHERE TitleId = ?', r.TitleId)) { deleteDate(ctx.world, s.StartDateId); deleteDate(ctx.world, s.EndDateId); }
      db.run('DELETE FROM RoyalTitles WHERE TitleId = ?', r.TitleId);
    });
    return {};
  });

  // ---------- succession ----------
  router.get(`${base}/titles/:id/succession`, (ctx) => {
    const db = ctx.db, t = db.get('SELECT * FROM RoyalTitles WHERE TitleId = ?', ctx.params.id);
    if (!t) throw notFound('Title');
    const rows = db.all('SELECT * FROM SuccessionRecords WHERE TitleId = ?', t.TitleId);
    const sum = summaries(db, [...rows.map((r) => r.CharacterEntryId), t.RealmEntryId]);
    const records = orderRecords(rows.map((r) => recordOut(ctx.world, r, sum, new Map([[t.TitleId, t.Name]]))));
    const ids = new Set(records.map((r) => r.id));
    const links = db.all('SELECT * FROM SuccessionLinks').filter((l) => ids.has(l.FromRecordId) || ids.has(l.ToRecordId)).map((l) => ({ fromId: l.FromRecordId, toId: l.ToRecordId, type: l.LinkType, notes: l.Notes }));
    return { title: { id: t.TitleId, name: t.Name, description: t.Description, realm: t.RealmEntryId ? sum.get(t.RealmEntryId) : null }, records, links, warnings: successionWarnings(records) };
  });

  router.post(`${base}/succession`, (ctx) => {
    const db = ctx.db, b = ctx.body, world = ctx.world;
    if (!db.get('SELECT 1 FROM RoyalTitles WHERE TitleId = ?', b.titleId)) throw notFound('Title');
    validateRecord(db, b, world);
    const id = newId();
    db.tx(() => {
      const s = saveDate(world, b.startDate || null), e = saveDate(world, b.endDate || null);
      db.run('INSERT INTO SuccessionRecords (SuccessionRecordId, CharacterEntryId, TitleId, DynastyId, StartDateId, EndDateId, SuccessionType, Role, Status, Notes) VALUES (?,?,?,?,?,?,?,?,?,?)',
        id, b.characterId || null, b.titleId, b.dynastyId || null, s, e, b.type || 'other', b.role || 'ruler', b.status || 'established', String(b.notes || '').slice(0, 5000));
    });
    return { id };
  });
  router.patch(`${base}/succession/:id`, (ctx) => {
    const db = ctx.db, b = ctx.body, world = ctx.world;
    const r = db.get('SELECT * FROM SuccessionRecords WHERE SuccessionRecordId = ?', ctx.params.id);
    if (!r) throw notFound('Succession record');
    const merged = { role: r.Role, characterId: r.CharacterEntryId, ...b };
    validateRecord(db, merged, world);
    db.tx(() => {
      const s = 'startDate' in b ? saveDate(world, b.startDate || null, r.StartDateId) : r.StartDateId;
      const e = 'endDate' in b ? saveDate(world, b.endDate || null, r.EndDateId) : r.EndDateId;
      db.run('UPDATE SuccessionRecords SET CharacterEntryId=?, DynastyId=?, StartDateId=?, EndDateId=?, SuccessionType=?, Role=?, Status=?, Notes=? WHERE SuccessionRecordId=?',
        'characterId' in b ? b.characterId || null : r.CharacterEntryId, 'dynastyId' in b ? b.dynastyId || null : r.DynastyId, s, e, b.type || r.SuccessionType, b.role || r.Role, b.status || r.Status, 'notes' in b ? String(b.notes || '').slice(0, 5000) : r.Notes, r.SuccessionRecordId);
    });
    return {};
  });
  router.delete(`${base}/succession/:id`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM SuccessionRecords WHERE SuccessionRecordId = ?', ctx.params.id);
    if (!r) throw notFound('Succession record');
    db.tx(() => { db.run('DELETE FROM SuccessionRecords WHERE SuccessionRecordId = ?', r.SuccessionRecordId); deleteDate(ctx.world, r.StartDateId); deleteDate(ctx.world, r.EndDateId); });
    return {};
  });
  router.post(`${base}/succession/links`, (ctx) => {
    const db = ctx.db, b = ctx.body;
    if (b.fromId === b.toId) throw unprocessable('A record cannot link to itself');
    for (const x of [b.fromId, b.toId]) if (!db.get('SELECT 1 FROM SuccessionRecords WHERE SuccessionRecordId = ?', x)) throw notFound('Succession record');
    if (db.get('SELECT 1 FROM SuccessionLinks WHERE FromRecordId=? AND ToRecordId=?', b.fromId, b.toId)) throw conflict('Those records are already linked');
    db.run('INSERT INTO SuccessionLinks (FromRecordId, ToRecordId, LinkType, Notes) VALUES (?,?,?,?)', b.fromId, b.toId, b.type || 'succeeded_by', String(b.notes || '').slice(0, 1000));
    return {};
  });
  router.delete(`${base}/succession/links/:from/:to`, (ctx) => { ctx.db.run('DELETE FROM SuccessionLinks WHERE FromRecordId=? AND ToRecordId=?', ctx.params.from, ctx.params.to); return {}; });

  // Line of succession by primogeniture from the family tree (earlier-born child first; unknown births last).
  router.get(`${base}/succession/line`, (ctx) => {
    const db = ctx.db, id = ctx.query.characterId;
    if (!id) throw badRequest('characterId is required');
    requireEntry(db, id, 'character');
    const ids = lineOfSuccession(loadEdges(db), id, (c) => birthOf(ctx.world, c)?.sortKey ?? null, Math.min(Number(ctx.query.limit) || 20, 100));
    const sum = summaries(db, ids);
    return { holder: summary(db, id), items: ids.map((i) => ({ ...sum.get(i), birth: birthOf(ctx.world, i)?.display || null })) };
  });
}
