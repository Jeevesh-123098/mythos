import { newId, nowIso } from '../core/ids.js';
import { badRequest, notFound, unprocessable, requireString } from '../core/errors.js';
import { placeholders } from '../core/sqlite.js';
import { saveDate, rowToDate, loadDate } from '../infrastructure/dates.js';
import { requireEntry, summaries } from '../infrastructure/entryQueries.js';
import { compareDates, daysBeforeYear, fromAbsoluteDay, yearLength } from '../domain/calendar.js';

export const name = 'events';

export const EVENT_TYPES = ['battle', 'war', 'treaty', 'coronation', 'birth', 'death', 'founding', 'disaster', 'discovery', 'ritual', 'other'];

/** Every event is an Entry of type 'event'; its structured data lives in HistoricalEvents (created lazily). */
export function ensureEvent(db, entryId) {
  requireEntry(db, entryId, 'event');
  let ev = db.get('SELECT * FROM HistoricalEvents WHERE EntryId = ?', entryId);
  if (!ev) {
    const id = newId();
    db.run('INSERT INTO HistoricalEvents (EventId, EntryId, EventType) VALUES (?,?,?)', id, entryId, 'other');
    ev = db.get('SELECT * FROM HistoricalEvents WHERE EventId = ?', id);
  }
  return ev;
}

function participantsOf(db, eventId) {
  const rows = db.all('SELECT EntryId, Role FROM EventParticipants WHERE EventId = ? ORDER BY rowid', eventId);
  const sum = summaries(db, rows.map((r) => r.EntryId));
  return rows.map((r) => ({ entryId: r.EntryId, role: r.Role, title: sum.get(r.EntryId).title, type: sum.get(r.EntryId).type, icon: sum.get(r.EntryId).icon }));
}
function locationsOf(db, eventId) {
  const rows = db.all('SELECT LocationEntryId, Notes FROM EventLocations WHERE EventId = ? ORDER BY rowid', eventId);
  const sum = summaries(db, rows.map((r) => r.LocationEntryId));
  return rows.map((r) => ({ entryId: r.LocationEntryId, notes: r.Notes, title: sum.get(r.LocationEntryId).title, type: sum.get(r.LocationEntryId).type, icon: sum.get(r.LocationEntryId).icon }));
}

export function eventDto(world, ev, entry) {
  const db = world.db;
  return {
    eventId: ev?.EventId ?? null, entryId: entry.EntryId, title: entry.Title, subtitle: entry.Subtitle,
    eventType: ev?.EventType ?? 'other', dateDescription: ev?.DateDescription ?? '',
    startDate: ev ? loadDate(world, ev.StartDateId) : null, endDate: ev ? loadDate(world, ev.EndDateId) : null,
    participants: ev ? participantsOf(db, ev.EventId) : [], locations: ev ? locationsOf(db, ev.EventId) : [],
  };
}

/** Resolve an event reference given as entryId (preferred) or eventId. */
function resolveEvent(db, ref) {
  if (ref.entryId) return ensureEvent(db, ref.entryId);
  const ev = ref.eventId && db.get('SELECT * FROM HistoricalEvents WHERE EventId = ?', ref.eventId);
  if (!ev) throw notFound('Event');
  return ev;
}

function checkOrder(world, start, end) {
  if (!start || !end) return;
  if (start.calendarId !== end.calendarId) throw unprocessable('Start and end dates must use the same calendar');
  const c = compareDates(world.calendar(start.calendarId), start, end);
  if (c === 1) throw unprocessable('The end date cannot be before the start date');
}

// ---------- timeline helpers ----------
function fractionalYear(cal, day) {
  const d = fromAbsoluteDay(cal, day);
  return d.absYear + (day - daysBeforeYear(cal, d.absYear)) / yearLength(cal, d.absYear);
}
function placeItem(cal, startDate, endDate) {
  const sr = startDate?.range;
  if (!sr) return null;
  const er = endDate?.range;
  const startDay = sr.start;
  const endDay = er ? er.end : sr.end;
  return {
    startDay, endDay, startYear: fractionalYear(cal, startDay), endYear: fractionalYear(cal, endDay + 1),
    isRange: !!endDate, uncertain: sr.end > sr.start || startDate.precision === 'approximate',
    approximate: startDate.precision === 'approximate' || endDate?.precision === 'approximate',
  };
}

export function register(router) {
  const base = '/api/worlds/:wid';

  // ---------------- events ----------------
  router.get(`${base}/events`, (ctx) => {
    const w = ctx.world, db = w.db, q = ctx.query;
    const where = ["e.EntryType = 'event'", "e.Status = 'active'"], p = [];
    if (q.type) { where.push("COALESCE(h.EventType, 'other') = ?"); p.push(q.type); }
    if (q.q) { where.push("e.Title LIKE ? ESCAPE '\\'"); p.push(`%${String(q.q).replace(/[\\%_]/g, '\\$&')}%`); }
    if (q.participant) { where.push('EXISTS (SELECT 1 FROM EventParticipants ep WHERE ep.EventId = h.EventId AND ep.EntryId = ?)'); p.push(q.participant); }
    if (q.location) { where.push('EXISTS (SELECT 1 FROM EventLocations el WHERE el.EventId = h.EventId AND el.LocationEntryId = ?)'); p.push(q.location); }
    if (q.calendarId === 'none') where.push('(h.StartDateId IS NULL)');
    else if (q.calendarId) { where.push('EXISTS (SELECT 1 FROM CalendarDates d WHERE d.CalendarDateId = h.StartDateId AND d.CalendarId = ?)'); p.push(q.calendarId); }
    const rows = db.all(`SELECT e.*, h.EventId, h.EventType, h.DateDescription, h.StartDateId, h.EndDateId FROM Entries e LEFT JOIN HistoricalEvents h ON h.EntryId = e.EntryId WHERE ${where.join(' AND ')} ORDER BY e.Title COLLATE NOCASE`, ...p);
    const items = rows.map((r) => eventDto(w, r.EventId ? { EventId: r.EventId, EventType: r.EventType, DateDescription: r.DateDescription, StartDateId: r.StartDateId, EndDateId: r.EndDateId } : null, r));
    // Chronological order within one calendar when all share it; otherwise by title (dates of different calendars are not comparable).
    const cals = new Set(items.filter((i) => i.startDate).map((i) => i.startDate.calendarId));
    if (cals.size === 1) items.sort((a, b) => (a.startDate?.sortKey ?? Infinity) - (b.startDate?.sortKey ?? Infinity) || a.title.localeCompare(b.title));
    return { items, eventTypes: EVENT_TYPES, mixedCalendars: cals.size > 1 };
  });

  router.get(`${base}/events/by-entry/:entryId`, (ctx) => {
    const db = ctx.db;
    const entry = requireEntry(db, ctx.params.entryId, 'event');
    const ev = ensureEvent(db, entry.EntryId);
    return eventDto(ctx.world, ev, entry);
  });

  router.put(`${base}/events/by-entry/:entryId`, (ctx) => {
    const w = ctx.world, db = w.db, b = ctx.body || {};
    const entry = requireEntry(db, ctx.params.entryId, 'event');
    db.tx(() => {
      const ev = ensureEvent(db, entry.EntryId);
      let startId = ev.StartDateId, endId = ev.EndDateId;
      if ('startDate' in b) startId = saveDate(w, b.startDate, ev.StartDateId);
      if ('endDate' in b) endId = saveDate(w, b.endDate, ev.EndDateId);
      checkOrder(w, loadDate(w, startId), loadDate(w, endId));
      if (endId && !startId) throw unprocessable('An end date needs a start date');
      const type = 'eventType' in b ? requireString(b.eventType || 'other', 'Event type', { max: 40 }) : ev.EventType;
      const desc = 'dateDescription' in b ? requireString(b.dateDescription ?? '', 'Date description', { max: 500, allowEmpty: true }) : ev.DateDescription;
      db.run('UPDATE HistoricalEvents SET StartDateId = ?, EndDateId = ?, EventType = ?, DateDescription = ? WHERE EventId = ?', startId, endId, type, desc, ev.EventId);
      if (Array.isArray(b.participants)) {
        db.run('DELETE FROM EventParticipants WHERE EventId = ?', ev.EventId);
        for (const pt of b.participants) {
          requireEntry(db, pt.entryId);
          db.run('INSERT OR IGNORE INTO EventParticipants (EventId, EntryId, Role) VALUES (?,?,?)', ev.EventId, pt.entryId, String(pt.role || '').trim().slice(0, 80));
        }
      }
      if (Array.isArray(b.locations)) {
        db.run('DELETE FROM EventLocations WHERE EventId = ?', ev.EventId);
        for (const loc of b.locations) {
          requireEntry(db, loc.entryId);
          db.run('INSERT OR IGNORE INTO EventLocations (EventId, LocationEntryId, Notes) VALUES (?,?,?)', ev.EventId, loc.entryId, String(loc.notes || '').slice(0, 500));
        }
      }
      db.run('UPDATE Entries SET UpdatedAt = ? WHERE EntryId = ?', nowIso(), entry.EntryId);
    });
    return eventDto(w, ensureEvent(db, entry.EntryId), entry);
  });

  // Events an entry takes part in (as participant or location): shown in the inspector of characters/locations/etc.
  router.get(`${base}/events/appearances/:entryId`, (ctx) => {
    const w = ctx.world, db = w.db, id = ctx.params.entryId;
    const rows = db.all(
      `SELECT DISTINCT e.EntryId FROM Entries e JOIN HistoricalEvents h ON h.EntryId = e.EntryId
       WHERE h.EventId IN (SELECT EventId FROM EventParticipants WHERE EntryId = ? UNION SELECT EventId FROM EventLocations WHERE LocationEntryId = ?)`, id, id);
    const items = rows.map((r) => {
      const entry = db.get('SELECT * FROM Entries WHERE EntryId = ?', r.EntryId), ev = db.get('SELECT * FROM HistoricalEvents WHERE EntryId = ?', r.EntryId);
      const dto = eventDto(w, ev, entry);
      const role = dto.participants.find((p) => p.entryId === id)?.role || (dto.locations.some((l) => l.entryId === id) ? 'location' : '');
      return { entryId: dto.entryId, title: dto.title, role, date: dto.startDate?.display ?? null, sortKey: dto.startDate?.sortKey ?? null, calendarId: dto.startDate?.calendarId ?? null };
    });
    items.sort((a, b) => (a.sortKey ?? Infinity) - (b.sortKey ?? Infinity));
    return { items };
  });

  // ---------------- timeline ----------------
  router.get(`${base}/timeline`, (ctx) => {
    const w = ctx.world, db = w.db, q = ctx.query;
    const calId = q.calendarId || db.value('SELECT DefaultCalendarId FROM WorldMetadata') || db.value('SELECT CalendarId FROM Calendars LIMIT 1');
    const cal = w.calendar(calId);
    const types = q.types ? String(q.types).split(',').filter(Boolean) : null;
    const fromYear = q.from != null && q.from !== '' ? Number(q.from) : null, toYear = q.to != null && q.to !== '' ? Number(q.to) : null;
    if ((fromYear != null && !Number.isFinite(fromYear)) || (toYear != null && !Number.isFinite(toYear))) throw badRequest('from and to must be absolute years');

    const where = ["e.EntryType = 'event'", "e.Status = 'active'"], p = [];
    if (q.participant) { where.push('EXISTS (SELECT 1 FROM EventParticipants ep WHERE ep.EventId = h.EventId AND ep.EntryId = ?)'); p.push(q.participant); }
    if (q.location) { where.push('EXISTS (SELECT 1 FROM EventLocations el WHERE el.EventId = h.EventId AND el.LocationEntryId = ?)'); p.push(q.location); }
    const rows = db.all(`SELECT e.*, h.EventId, h.EventType, h.DateDescription, h.StartDateId, h.EndDateId FROM Entries e LEFT JOIN HistoricalEvents h ON h.EntryId = e.EntryId WHERE ${where.join(' AND ')}`, ...p);

    const items = [], undated = [], other = new Map();
    for (const r of rows) {
      const ev = r.EventId ? { EventId: r.EventId, EventType: r.EventType, DateDescription: r.DateDescription, StartDateId: r.StartDateId, EndDateId: r.EndDateId } : null;
      const dto = eventDto(w, ev, r);
      if (types && !types.includes(dto.eventType)) continue;
      const sd = dto.startDate;
      const brief = { kind: 'event', id: dto.eventId, entryId: dto.entryId, title: dto.title, eventType: dto.eventType, dateDescription: dto.dateDescription, display: sd ? sd.display : null, endDisplay: dto.endDate?.display ?? null, participants: dto.participants.length };
      if (!sd || sd.precision === 'unknown') { undated.push({ ...brief, display: sd?.display ?? null }); continue; }
      if (sd.calendarId !== calId) {
        if (!other.has(sd.calendarId)) other.set(sd.calendarId, { calendarId: sd.calendarId, calendarName: w.calendar(sd.calendarId).name, items: [] });
        other.get(sd.calendarId).items.push(brief);
        continue;
      }
      const pos = placeItem(cal, sd, dto.endDate && dto.endDate.calendarId === calId ? dto.endDate : null);
      if (!pos) { undated.push(brief); continue; }
      items.push({ ...brief, ...pos, precision: sd.precision });
    }

    const prow = db.all('SELECT * FROM HistoricalPeriods');
    const periods = [];
    for (const r of prow) {
      const sd = loadDate(w, r.StartDateId), ed = loadDate(w, r.EndDateId);
      const brief = { kind: 'period', id: r.PeriodId, title: r.Name, description: r.Description, display: sd?.display ?? null, endDisplay: ed?.display ?? null };
      if (!sd || sd.precision === 'unknown') { undated.push(brief); continue; }
      if (sd.calendarId !== calId) {
        if (!other.has(sd.calendarId)) other.set(sd.calendarId, { calendarId: sd.calendarId, calendarName: w.calendar(sd.calendarId).name, items: [] });
        other.get(sd.calendarId).items.push(brief);
        continue;
      }
      const pos = placeItem(cal, sd, ed && ed.calendarId === calId ? ed : null);
      if (pos) periods.push({ ...brief, ...pos, isRange: !!ed, precision: sd.precision });
    }

    const inWindow = (i) => (fromYear == null || i.endYear >= fromYear) && (toYear == null || i.startYear <= toYear);
    const fi = items.filter(inWindow).sort((a, b) => a.startDay - b.startDay || a.title.localeCompare(b.title));
    const fp = periods.filter(inWindow).sort((a, b) => a.startDay - b.startDay);
    const all = [...fi, ...fp];
    return {
      calendar: { id: cal.id, name: cal.name, eras: cal.eras },
      items: fi, periods: fp, undated,
      otherCalendars: [...other.values()],
      note: other.size ? 'Some dates use other calendars. Dates from different calendars are not comparable, so they are listed separately.' : null,
      bounds: all.length ? { minYear: Math.min(...all.map((i) => i.startYear)), maxYear: Math.max(...all.map((i) => i.endYear)) } : null,
    };
  });

  // ---------------- periods ----------------
  const periodDto = (w, r) => ({ id: r.PeriodId, name: r.Name, description: r.Description, startDate: loadDate(w, r.StartDateId), endDate: loadDate(w, r.EndDateId), descriptionEntryId: r.DescriptionEntryId });
  router.get(`${base}/periods`, (ctx) => {
    const w = ctx.world;
    const items = w.db.all('SELECT * FROM HistoricalPeriods ORDER BY Name COLLATE NOCASE').map((r) => periodDto(w, r));
    items.sort((a, b) => (a.startDate?.calendarId === b.startDate?.calendarId ? (a.startDate?.sortKey ?? Infinity) - (b.startDate?.sortKey ?? Infinity) : 0));
    return { items };
  });
  const writePeriod = (w, id, b, existing) => {
    const db = w.db;
    const nm = 'name' in b || !existing ? requireString(b.name, 'Name', { max: 120 }) : existing.Name;
    const startId = 'startDate' in b || !existing ? saveDate(w, b.startDate, existing?.StartDateId) : existing.StartDateId;
    const endId = 'endDate' in b || !existing ? saveDate(w, b.endDate, existing?.EndDateId) : existing.EndDateId;
    checkOrder(w, loadDate(w, startId), loadDate(w, endId));
    if (endId && !startId) throw unprocessable('An end date needs a start date');
    const desc = 'description' in b ? String(b.description ?? '').slice(0, 5000) : existing?.Description ?? '';
    if (existing) db.run('UPDATE HistoricalPeriods SET Name=?, StartDateId=?, EndDateId=?, Description=? WHERE PeriodId=?', nm, startId, endId, desc, id);
    else db.run('INSERT INTO HistoricalPeriods (PeriodId, Name, StartDateId, EndDateId, Description) VALUES (?,?,?,?,?)', id, nm, startId, endId, desc);
  };
  router.post(`${base}/periods`, (ctx) => { const id = newId(); ctx.db.tx(() => writePeriod(ctx.world, id, ctx.body || {}, null)); return { id }; });
  router.put(`${base}/periods/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM HistoricalPeriods WHERE PeriodId = ?', ctx.params.id);
    if (!r) throw notFound('Period');
    ctx.db.tx(() => writePeriod(ctx.world, r.PeriodId, ctx.body || {}, r));
    return periodDto(ctx.world, ctx.db.get('SELECT * FROM HistoricalPeriods WHERE PeriodId = ?', r.PeriodId));
  });
  router.delete(`${base}/periods/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM HistoricalPeriods WHERE PeriodId = ?', ctx.params.id);
    if (!r) throw notFound('Period');
    ctx.db.tx(() => { ctx.db.run('DELETE FROM HistoricalPeriods WHERE PeriodId = ?', r.PeriodId); if (r.StartDateId) ctx.db.run('DELETE FROM CalendarDates WHERE CalendarDateId = ?', r.StartDateId); if (r.EndDateId) ctx.db.run('DELETE FROM CalendarDates WHERE CalendarDateId = ?', r.EndDateId); });
    return {};
  });

  // ---------------- chronicles ----------------
  const chronicleEvents = (w, id) => w.db.all(
    `SELECT ce.EventId, ce.NarrativeNote, ce.SortOrder, h.EntryId, h.StartDateId, h.EndDateId, h.EventType, h.DateDescription, e.Title, e.Subtitle, e.EntryId AS EId
     FROM ChronicleEvents ce JOIN HistoricalEvents h ON h.EventId = ce.EventId JOIN Entries e ON e.EntryId = h.EntryId WHERE ce.ChronicleId = ? ORDER BY ce.SortOrder`, id)
    .map((r) => ({ eventId: r.EventId, entryId: r.EId, title: r.Title, eventType: r.EventType, narrativeNote: r.NarrativeNote, startDate: loadDate(w, r.StartDateId), endDate: loadDate(w, r.EndDateId), dateDescription: r.DateDescription }));
  const chronicleDto = (w, r) => ({ id: r.ChronicleId, name: r.Name, narrative: r.Narrative, descriptionEntryId: r.DescriptionEntryId, events: chronicleEvents(w, r.ChronicleId) });

  router.get(`${base}/chronicles`, (ctx) => ({
    items: ctx.db.all(`SELECT c.ChronicleId AS id, c.Name AS name, c.Narrative AS narrative, (SELECT COUNT(*) FROM ChronicleEvents ce WHERE ce.ChronicleId = c.ChronicleId) AS eventCount FROM Chronicles c ORDER BY c.Name COLLATE NOCASE`),
  }));
  router.post(`${base}/chronicles`, (ctx) => {
    const id = newId();
    ctx.db.run('INSERT INTO Chronicles (ChronicleId, Name, Narrative) VALUES (?,?,?)', id, requireString(ctx.body.name, 'Name', { max: 120 }), String(ctx.body.narrative ?? '').slice(0, 20000));
    return { id };
  });
  router.get(`${base}/chronicles/:id`, (ctx) => {
    const r = ctx.db.get('SELECT * FROM Chronicles WHERE ChronicleId = ?', ctx.params.id);
    if (!r) throw notFound('Chronicle');
    return chronicleDto(ctx.world, r);
  });
  router.patch(`${base}/chronicles/:id`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM Chronicles WHERE ChronicleId = ?', ctx.params.id);
    if (!r) throw notFound('Chronicle');
    db.run('UPDATE Chronicles SET Name = ?, Narrative = ? WHERE ChronicleId = ?', 'name' in ctx.body ? requireString(ctx.body.name, 'Name', { max: 120 }) : r.Name, 'narrative' in ctx.body ? String(ctx.body.narrative ?? '').slice(0, 20000) : r.Narrative, r.ChronicleId);
    return chronicleDto(ctx.world, db.get('SELECT * FROM Chronicles WHERE ChronicleId = ?', r.ChronicleId));
  });
  router.delete(`${base}/chronicles/:id`, (ctx) => {
    if (!ctx.db.get('SELECT 1 FROM Chronicles WHERE ChronicleId = ?', ctx.params.id)) throw notFound('Chronicle');
    ctx.db.run('DELETE FROM Chronicles WHERE ChronicleId = ?', ctx.params.id); // events themselves are untouched
    return {};
  });
  // Replace the ordered event list. Each item: { entryId | eventId, narrativeNote }
  router.put(`${base}/chronicles/:id/events`, (ctx) => {
    const db = ctx.db, r = db.get('SELECT * FROM Chronicles WHERE ChronicleId = ?', ctx.params.id);
    if (!r) throw notFound('Chronicle');
    if (!Array.isArray(ctx.body.events)) throw badRequest('events must be a list');
    db.tx(() => {
      db.run('DELETE FROM ChronicleEvents WHERE ChronicleId = ?', r.ChronicleId);
      const seen = new Set();
      ctx.body.events.forEach((it, i) => {
        const ev = resolveEvent(db, it);
        if (seen.has(ev.EventId)) return;
        seen.add(ev.EventId);
        db.run('INSERT INTO ChronicleEvents (ChronicleId, EventId, SortOrder, NarrativeNote) VALUES (?,?,?,?)', r.ChronicleId, ev.EventId, i, String(it.narrativeNote ?? '').slice(0, 5000));
      });
    });
    return chronicleDto(ctx.world, r);
  });
}
