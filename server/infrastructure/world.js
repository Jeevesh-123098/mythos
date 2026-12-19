import fs from 'node:fs';
import path from 'node:path';
import { buildCalendar } from '../domain/calendar.js';
import { notFound } from '../core/errors.js';

/** One open world: its SQLite database plus folder layout. World folders are portable. */
export class World {
  constructor({ id, name, dir, db, logger }) {
    this.id = id;
    this.name = name;
    this.dir = dir;
    this.dbPath = path.join(dir, 'world.db');
    this.assetsDir = path.join(dir, 'Assets');
    this.backupsDir = path.join(dir, 'Backups');
    this.exportsDir = path.join(dir, 'Exports');
    this.db = db;
    this.logger = logger;
    this._calendars = new Map();
    for (const d of [this.assetsDir, this.backupsDir, this.exportsDir]) fs.mkdirSync(d, { recursive: true });
  }

  /** Engine-shaped calendar (cached; call invalidateCalendar after edits). */
  calendar(calendarId) {
    if (this._calendars.has(calendarId)) return this._calendars.get(calendarId);
    const db = this.db;
    const calendar = db.get('SELECT * FROM Calendars WHERE CalendarId = ?', calendarId);
    if (!calendar) throw notFound('Calendar');
    const cal = buildCalendar({
      calendar,
      months: db.all('SELECT * FROM CalendarMonths WHERE CalendarId = ?', calendarId),
      weekdays: db.all('SELECT * FROM CalendarWeekdays WHERE CalendarId = ?', calendarId),
      eras: db.all('SELECT * FROM CalendarEras WHERE CalendarId = ?', calendarId),
      rules: db.all('SELECT * FROM CalendarRules WHERE CalendarId = ?', calendarId),
    });
    this._calendars.set(calendarId, cal);
    return cal;
  }
  invalidateCalendar(calendarId) { calendarId ? this._calendars.delete(calendarId) : this._calendars.clear(); }

  close() { this.db.close(); }
}
