import { NOTE_TYPE } from '../seed.js';

/** World schema v5: the built-in "Quick note" type used by quick-capture (plain entries with no type, turned into real entries later). */
export const version = 5;
export const sql = /* sql */ `SELECT 1;`;
export const apply = (db) => {
  db.run('INSERT OR IGNORE INTO EntryTypes (TypeKey, Label, PluralLabel, Icon, NavGroup, IsBuiltIn, SortOrder) VALUES (?,?,?,?,?,1,?)', NOTE_TYPE.key, NOTE_TYPE.label, NOTE_TYPE.plural, NOTE_TYPE.icon, NOTE_TYPE.group, 99);
};
