/** World schema v3: several species per character (hybrids); "title created" as a way a title was taken. Rebuilds two tables. */
export const version = 3;
export const rebuild = true; // the migrator turns foreign keys off around this migration and re-checks them afterwards
export const sql = /* sql */ `
CREATE TABLE CharacterSpecies_new (
  CharacterId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  SpeciesEntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  Notes TEXT NOT NULL DEFAULT '',
  SortOrder INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (CharacterId, SpeciesEntryId),
  CHECK (CharacterId <> SpeciesEntryId)
);
INSERT INTO CharacterSpecies_new (CharacterId, SpeciesEntryId, Notes) SELECT CharacterId, SpeciesEntryId, Notes FROM CharacterSpecies;
DROP TABLE CharacterSpecies;
ALTER TABLE CharacterSpecies_new RENAME TO CharacterSpecies;
CREATE INDEX IX_CharacterSpecies_Species ON CharacterSpecies(SpeciesEntryId);

CREATE TABLE SuccessionRecords_new (
  SuccessionRecordId TEXT PRIMARY KEY,
  CharacterEntryId TEXT REFERENCES Entries(EntryId) ON DELETE CASCADE,
  TitleId TEXT NOT NULL REFERENCES RoyalTitles(TitleId) ON DELETE CASCADE,
  DynastyId TEXT REFERENCES Dynasties(DynastyId) ON DELETE SET NULL,
  StartDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  EndDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  SuccessionType TEXT NOT NULL DEFAULT 'other' CHECK (SuccessionType IN ('created','hereditary','election','conquest','appointment','usurpation','regency','other')),
  Role TEXT NOT NULL DEFAULT 'ruler' CHECK (Role IN ('ruler','co-ruler','regent','claimant','interregnum')),
  Status TEXT NOT NULL DEFAULT 'established' CHECK (Status IN ('established','disputed','claimed','contested')),
  Notes TEXT NOT NULL DEFAULT '',
  CHECK (CharacterEntryId IS NOT NULL OR Role = 'interregnum')
);
INSERT INTO SuccessionRecords_new SELECT SuccessionRecordId, CharacterEntryId, TitleId, DynastyId, StartDateId, EndDateId, SuccessionType, Role, Status, Notes FROM SuccessionRecords;
DROP TABLE SuccessionRecords;
ALTER TABLE SuccessionRecords_new RENAME TO SuccessionRecords;
CREATE INDEX IX_Succession_Title ON SuccessionRecords(TitleId);
CREATE INDEX IX_Succession_Char ON SuccessionRecords(CharacterEntryId);
`;
