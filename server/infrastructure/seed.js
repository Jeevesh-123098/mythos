import { newId, nowIso } from '../core/ids.js';
import { saveTemplate } from './templates.js';
import { seedTaxonomy } from './taxonomy.js';

export const BUILTIN_TYPES = [
  { key: 'character', label: 'Character', plural: 'Characters', icon: '🧙', group: 'characters' },
  { key: 'location', label: 'Location', plural: 'Locations', icon: '🏔️', group: 'places' },
  { key: 'kingdom', label: 'Kingdom', plural: 'Kingdoms', icon: '👑', group: 'places' },
  { key: 'organization', label: 'Organization', plural: 'Organizations', icon: '🏛️', group: 'organizations' },
  { key: 'religion', label: 'Religion', plural: 'Religions', icon: '☀️', group: 'organizations' },
  { key: 'event', label: 'Event', plural: 'Events', icon: '⚔️', group: 'events' },
  { key: 'item', label: 'Item', plural: 'Items', icon: '🗡️', group: 'other' },
  { key: 'species', label: 'Species', plural: 'Species', icon: '🐉', group: 'other' },
  { key: 'dynasty', label: 'Dynasty', plural: 'Dynasties', icon: '🛡️', group: 'other' },
];

/** Quick-capture notes: plain entries with no type, shown in the Inbox until they are turned into a standard entry. */
export const NOTE_TYPE = { key: 'note', label: 'Quick note', plural: 'Quick notes', icon: '📝', group: 'other' };

const S = (...h) => h.map((heading) => ({ heading }));
const F = (name, type = 'text', extra = {}) => ({ name, type, ...extra });
export const BUILTIN_TEMPLATES = {
  character: { sections: S('Appearance', 'Personality', 'History', 'Abilities'), fields: [F('Age')] },
  location: { sections: S('Geography', 'History'), fields: [F('Region'), F('Climate'), F('Population')] },
  kingdom: { sections: S('Territory', 'Military', 'Culture'), fields: [F('Ruler', 'entryref'), F('Capital', 'entryref'), F('Government')] },
  organization: { sections: S('Purpose', 'Membership', 'Influence'), fields: [F('Founder', 'entryref'), F('Leader', 'entryref')] },
  religion: { sections: S('Beliefs', 'Rituals', 'Clergy', 'Sacred Texts'), fields: [F('Deity')] },
  event: { sections: S('Cause', 'Outcome'), fields: [] },
  item: { sections: S('Abilities', 'History'), fields: [F('Origin'), F('Material'), F('Creator', 'entryref')] },
  species: { sections: S('Biology', 'Culture', 'Abilities'), fields: [F('Lifespan'), F('Habitat')] },
  dynasty: { sections: S('Members', 'Titles', 'History'), fields: [F('Founder', 'entryref'), F('Origin')] },
};

export const BUILTIN_RELATIONSHIP_TYPES = [
  ['Ruler of', 'Ruled by', 0, 'character>kingdom'], ['Founder of', 'Founded by', 0, ''], ['Leader of', 'Led by', 0, 'character>organization'],
  ['Member of', 'Has member', 0, ''], ['Located in', 'Contains', 0, ''], ['Capital of', 'Has capital', 0, 'location>kingdom'],
  ['Created', 'Created by', 0, 'character>item'], ['Owns', 'Owned by', 0, ''], ['Worships', 'Worshipped by', 0, ''],
  ['Mentor of', 'Student of', 0, 'character>character'], ['Born in', 'Birthplace of', 0, 'character>location'],
  ['Participated in', 'Had participant', 0, ''], ['Allied with', 'Allied with', 1, ''], ['Enemy of', 'Enemy of', 1, ''],
  ['Rival of', 'Rival of', 1, ''], ['Related to', 'Related to', 1, ''],
];

// Gregorian weekday epoch offset (Monday = 0), validated by tests: 2000-01-01 is a Saturday.
export const GREGORIAN = {
  months: [['January', 31], ['February', 28], ['March', 31], ['April', 30], ['May', 31], ['June', 30], ['July', 31], ['August', 31], ['September', 30], ['October', 31], ['November', 30], ['December', 31]],
  weekdays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
  weekdayOffset: 5,
};

export function seedWorld(db, { worldId, name, description = '' }) {
  const now = nowIso();
  db.tx(() => {
    BUILTIN_TYPES.forEach((t, i) => db.run('INSERT INTO EntryTypes (TypeKey, Label, PluralLabel, Icon, NavGroup, IsBuiltIn, SortOrder) VALUES (?,?,?,?,?,1,?)', t.key, t.label, t.plural, t.icon, t.group, i));
    for (const t of BUILTIN_TYPES) saveTemplate(db, { name: t.label, entryType: t.key, isBuiltIn: true, definition: BUILTIN_TEMPLATES[t.key] });
    for (const [n, inv, sym, applies] of BUILTIN_RELATIONSHIP_TYPES) db.run('INSERT INTO RelationshipTypes (RelationshipTypeId, Name, InverseName, IsSymmetric, AppliesTo, IsBuiltIn) VALUES (?,?,?,?,?,1)', newId(), n, inv, sym, applies);
    seedTaxonomy(db);
    const calId = createGregorian(db);
    db.run('INSERT INTO WorldMetadata (WorldId, Name, Description, DefaultCalendarId, CreatedAt, UpdatedAt) VALUES (?,?,?,?,?,?)', worldId, name, description, calId, now, now);
  });
}

function createGregorian(db) {
  const calId = newId();
  db.run('INSERT INTO Calendars (CalendarId, Name, Description, IsStandard, EpochDefinition) VALUES (?,?,?,1,?)', calId, 'Gregorian', 'The standard real-world calendar.', JSON.stringify({ weekdayOffset: GREGORIAN.weekdayOffset }));
  const monthIds = GREGORIAN.months.map(([n, d], i) => {
    const id = newId();
    db.run('INSERT INTO CalendarMonths (MonthId, CalendarId, Name, SortOrder, DefaultDayCount, IsIntercalary) VALUES (?,?,?,?,?,0)', id, calId, n, i + 1, d);
    return id;
  });
  GREGORIAN.weekdays.forEach((n, i) => db.run('INSERT INTO CalendarWeekdays (WeekdayId, CalendarId, Name, SortOrder) VALUES (?,?,?,?)', newId(), calId, n, i + 1));
  db.run('INSERT INTO CalendarEras (EraId, CalendarId, Name, Abbreviation, YearOffset, CountsBackward, SortOrder) VALUES (?,?,?,?,?,?,?)', newId(), calId, 'Common Era', 'CE', 0, 0, 1);
  db.run('INSERT INTO CalendarEras (EraId, CalendarId, Name, Abbreviation, YearOffset, CountsBackward, SortOrder) VALUES (?,?,?,?,?,?,?)', newId(), calId, 'Before Common Era', 'BCE', 1, 1, 2);
  db.run('INSERT INTO CalendarRules (RuleId, CalendarId, RuleType, RuleDefinitionJson) VALUES (?,?,?,?)', newId(), calId, 'leap', JSON.stringify({ every: 4, offset: 0, exceptEvery: 100, unlessEvery: 400, monthId: monthIds[1], extraDays: 1 }));
  return calId;
}
