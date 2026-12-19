/**
 * World database schema v1 (see Database Design Document MYT-DDD-001).
 * Naming: PascalCase tables/columns. IDs are UUID TEXT. Timestamps are UTC ISO-8601 TEXT.
 * Foreign keys are explicit; delete behaviour is chosen per relationship.
 */
export const version = 1;
export const sql = /* sql */ `
CREATE TABLE Assets (
  AssetId TEXT PRIMARY KEY,
  OriginalName TEXT NOT NULL,
  RelativePath TEXT NOT NULL UNIQUE,
  MimeType TEXT NOT NULL,
  SizeBytes INTEGER NOT NULL,
  Hash TEXT NOT NULL,
  CreatedAt TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);
CREATE INDEX IX_Assets_Hash ON Assets(Hash);

-- Polymorphic reference tracking (OwnerType: entry|world|map|dynasty|marker|field ...). Maintained by the application.
CREATE TABLE AssetReferences (
  AssetId TEXT NOT NULL REFERENCES Assets(AssetId) ON DELETE CASCADE,
  OwnerType TEXT NOT NULL,
  OwnerId TEXT NOT NULL,
  ReferenceRole TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (AssetId, OwnerType, OwnerId, ReferenceRole)
);
CREATE INDEX IX_AssetReferences_Owner ON AssetReferences(OwnerType, OwnerId);

-- ---------- Calendars & dates ----------
CREATE TABLE Calendars (
  CalendarId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  Description TEXT NOT NULL DEFAULT '',
  IsStandard INTEGER NOT NULL DEFAULT 0,
  EpochDefinition TEXT NOT NULL DEFAULT '{}'   -- JSON: {"weekdayOffset":0,"note":""}
);
CREATE TABLE CalendarEras (
  EraId TEXT PRIMARY KEY,
  CalendarId TEXT NOT NULL REFERENCES Calendars(CalendarId) ON DELETE CASCADE,
  Name TEXT NOT NULL,
  Abbreviation TEXT NOT NULL DEFAULT '',
  YearOffset INTEGER NOT NULL DEFAULT 0,        -- absoluteYear = YearOffset + year (forward) or YearOffset - year (backward)
  CountsBackward INTEGER NOT NULL DEFAULT 0,
  SortOrder INTEGER NOT NULL DEFAULT 0,
  Description TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IX_CalendarEras_Calendar ON CalendarEras(CalendarId);
CREATE TABLE CalendarMonths (
  MonthId TEXT PRIMARY KEY,
  CalendarId TEXT NOT NULL REFERENCES Calendars(CalendarId) ON DELETE CASCADE,
  Name TEXT NOT NULL,
  SortOrder INTEGER NOT NULL,
  DefaultDayCount INTEGER NOT NULL CHECK (DefaultDayCount >= 1),
  IsIntercalary INTEGER NOT NULL DEFAULT 0      -- days outside the weekday cycle
);
CREATE INDEX IX_CalendarMonths_Calendar ON CalendarMonths(CalendarId, SortOrder);
CREATE TABLE CalendarWeekdays (
  WeekdayId TEXT PRIMARY KEY,
  CalendarId TEXT NOT NULL REFERENCES Calendars(CalendarId) ON DELETE CASCADE,
  Name TEXT NOT NULL,
  SortOrder INTEGER NOT NULL
);
CREATE INDEX IX_CalendarWeekdays_Calendar ON CalendarWeekdays(CalendarId, SortOrder);
CREATE TABLE CalendarRules (
  RuleId TEXT PRIMARY KEY,
  CalendarId TEXT NOT NULL REFERENCES Calendars(CalendarId) ON DELETE CASCADE,
  RuleType TEXT NOT NULL CHECK (RuleType IN ('leap')),
  RuleDefinitionJson TEXT NOT NULL              -- {"every":4,"offset":0,"exceptEvery":100,"unlessEvery":400,"monthId":"..","extraDays":1}
);
CREATE INDEX IX_CalendarRules_Calendar ON CalendarRules(CalendarId);

CREATE TABLE CalendarDates (
  CalendarDateId TEXT PRIMARY KEY,
  CalendarId TEXT NOT NULL REFERENCES Calendars(CalendarId) ON DELETE CASCADE,
  EraId TEXT REFERENCES CalendarEras(EraId) ON DELETE SET NULL,
  YearValue INTEGER,
  MonthValue INTEGER,                           -- 1-based index in the calendar's month order
  DayValue INTEGER,
  Precision TEXT NOT NULL CHECK (Precision IN ('exact','month','year','approximate','unknown')),
  ApproximationText TEXT NOT NULL DEFAULT '',
  CHECK (Precision <> 'exact' OR (YearValue IS NOT NULL AND MonthValue IS NOT NULL AND DayValue IS NOT NULL)),
  CHECK (Precision <> 'month' OR (YearValue IS NOT NULL AND MonthValue IS NOT NULL)),
  CHECK (Precision <> 'year' OR YearValue IS NOT NULL),
  CHECK (Precision <> 'approximate' OR YearValue IS NOT NULL),
  CHECK (Precision <> 'unknown' OR (YearValue IS NULL AND MonthValue IS NULL AND DayValue IS NULL))
);
CREATE INDEX IX_CalendarDates_Calendar ON CalendarDates(CalendarId, YearValue, MonthValue, DayValue);

-- ---------- Organization ----------
CREATE TABLE Categories (
  CategoryId TEXT PRIMARY KEY,
  ParentCategoryId TEXT REFERENCES Categories(CategoryId) ON DELETE SET NULL,
  Name TEXT NOT NULL,
  SortOrder INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IX_Categories_Parent ON Categories(ParentCategoryId);
CREATE TABLE Folders (
  FolderId TEXT PRIMARY KEY,
  ParentFolderId TEXT REFERENCES Folders(FolderId) ON DELETE SET NULL,
  Name TEXT NOT NULL,
  SortOrder INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IX_Folders_Parent ON Folders(ParentFolderId);
CREATE TABLE Tags (
  TagId TEXT PRIMARY KEY,
  Name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  Color TEXT NOT NULL DEFAULT ''
);

CREATE TABLE EntryTypes (
  TypeKey TEXT PRIMARY KEY,
  Label TEXT NOT NULL,
  PluralLabel TEXT NOT NULL,
  Icon TEXT NOT NULL DEFAULT '',
  NavGroup TEXT NOT NULL DEFAULT 'other' CHECK (NavGroup IN ('characters','places','organizations','events','other')),
  IsBuiltIn INTEGER NOT NULL DEFAULT 0,
  SortOrder INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE Templates (
  TemplateId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  EntryType TEXT NOT NULL REFERENCES EntryTypes(TypeKey) ON DELETE CASCADE,
  IsBuiltIn INTEGER NOT NULL DEFAULT 0,
  TemplateDefinition TEXT NOT NULL DEFAULT '{}', -- JSON: {sections:[{id,heading,hint}], fields:[{id,name,type,options,default,searchable}]}
  CreatedAt TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);
CREATE INDEX IX_Templates_Type ON Templates(EntryType);

-- ---------- Entries ----------
CREATE TABLE Entries (
  EntryId TEXT PRIMARY KEY,
  EntryType TEXT NOT NULL REFERENCES EntryTypes(TypeKey) ON DELETE RESTRICT,
  Title TEXT NOT NULL CHECK (length(trim(Title)) > 0),
  Subtitle TEXT NOT NULL DEFAULT '',
  CategoryId TEXT REFERENCES Categories(CategoryId) ON DELETE SET NULL,
  FolderId TEXT REFERENCES Folders(FolderId) ON DELETE SET NULL,
  TemplateId TEXT REFERENCES Templates(TemplateId) ON DELETE SET NULL,
  CoverAssetId TEXT REFERENCES Assets(AssetId) ON DELETE SET NULL,
  Status TEXT NOT NULL DEFAULT 'active' CHECK (Status IN ('active','archived')),
  IsDeceased INTEGER NOT NULL DEFAULT 0,
  CreatedAt TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);
CREATE INDEX IX_Entries_Type ON Entries(EntryType);
CREATE INDEX IX_Entries_Category ON Entries(CategoryId);
CREATE INDEX IX_Entries_Folder ON Entries(FolderId);
CREATE INDEX IX_Entries_Updated ON Entries(UpdatedAt);
CREATE INDEX IX_Entries_Title ON Entries(Title COLLATE NOCASE);

CREATE TABLE EntryDocuments (
  EntryId TEXT PRIMARY KEY REFERENCES Entries(EntryId) ON DELETE CASCADE,
  DocumentFormat TEXT NOT NULL DEFAULT 'mythos-doc',
  DocumentJson TEXT NOT NULL,                   -- canonical, versioned envelope (the single source of truth)
  MarkdownCache TEXT NOT NULL DEFAULT '',       -- derived from DocumentJson
  DocumentVersion INTEGER NOT NULL DEFAULT 1,   -- optimistic concurrency counter
  UpdatedAt TEXT NOT NULL
);
CREATE TABLE EntryTags (
  EntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  TagId TEXT NOT NULL REFERENCES Tags(TagId) ON DELETE CASCADE,
  PRIMARY KEY (EntryId, TagId)
);
CREATE INDEX IX_EntryTags_Tag ON EntryTags(TagId);

CREATE TABLE CustomFields (
  CustomFieldId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  FieldType TEXT NOT NULL CHECK (FieldType IN ('text','longtext','number','date','boolean','dropdown','multiselect','entryref','imageref','url')),
  AppliesToEntryType TEXT REFERENCES EntryTypes(TypeKey) ON DELETE CASCADE,
  TemplateId TEXT REFERENCES Templates(TemplateId) ON DELETE CASCADE,
  OptionsJson TEXT NOT NULL DEFAULT '[]',
  IsSearchable INTEGER NOT NULL DEFAULT 0,
  SortOrder INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IX_CustomFields_Template ON CustomFields(TemplateId);
CREATE TABLE CustomFieldValues (
  EntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  CustomFieldId TEXT NOT NULL REFERENCES CustomFields(CustomFieldId) ON DELETE CASCADE,
  ValueText TEXT,
  ValueNumber REAL,
  ValueDate TEXT,
  ValueJson TEXT,
  PRIMARY KEY (EntryId, CustomFieldId)
);

CREATE TABLE EntryLinks (
  LinkId TEXT PRIMARY KEY,
  SourceEntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  TargetEntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  LinkLabel TEXT NOT NULL DEFAULT '',
  LinkType TEXT NOT NULL DEFAULT 'inline',
  UNIQUE (SourceEntryId, TargetEntryId, LinkType)
);
CREATE INDEX IX_EntryLinks_Target ON EntryLinks(TargetEntryId);
CREATE TABLE Favorites (
  EntryId TEXT PRIMARY KEY REFERENCES Entries(EntryId) ON DELETE CASCADE,
  CreatedAt TEXT NOT NULL
);
CREATE TABLE RecentEntries (
  EntryId TEXT PRIMARY KEY REFERENCES Entries(EntryId) ON DELETE CASCADE,
  LastOpenedAt TEXT NOT NULL
);
CREATE INDEX IX_RecentEntries_Opened ON RecentEntries(LastOpenedAt);

CREATE TABLE WorldMetadata (
  WorldId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  Description TEXT NOT NULL DEFAULT '',
  CoverAssetId TEXT REFERENCES Assets(AssetId) ON DELETE SET NULL,
  DefaultCalendarId TEXT REFERENCES Calendars(CalendarId) ON DELETE SET NULL,
  CreatedAt TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);
CREATE TABLE UiState (            -- per-world UI state (open tabs, dashboard layout, ...)
  StateKey TEXT PRIMARY KEY,
  StateValue TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);

-- ---------- Relationships & genealogy ----------
CREATE TABLE RelationshipTypes (
  RelationshipTypeId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  InverseName TEXT NOT NULL,
  IsSymmetric INTEGER NOT NULL DEFAULT 0,
  AppliesTo TEXT NOT NULL DEFAULT '',
  IsBuiltIn INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE Relationships (
  RelationshipId TEXT PRIMARY KEY,
  SourceEntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  TargetEntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  RelationshipTypeId TEXT NOT NULL REFERENCES RelationshipTypes(RelationshipTypeId) ON DELETE RESTRICT,
  Description TEXT NOT NULL DEFAULT '',
  StartDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  EndDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  CreatedAt TEXT NOT NULL,
  CHECK (SourceEntryId <> TargetEntryId),
  UNIQUE (SourceEntryId, TargetEntryId, RelationshipTypeId)
);
CREATE INDEX IX_Relationships_Source ON Relationships(SourceEntryId);
CREATE INDEX IX_Relationships_Target ON Relationships(TargetEntryId);

-- Authoritative genealogy. parent types: From = parent, To = child. guardian: From = guardian, To = ward.
CREATE TABLE FamilyRelationships (
  FamilyRelationshipId TEXT PRIMARY KEY,
  FromCharacterId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  ToCharacterId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  RelationshipType TEXT NOT NULL CHECK (RelationshipType IN ('biological_parent','adoptive_parent','guardian','spouse','former_spouse')),
  StartDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  EndDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  Notes TEXT NOT NULL DEFAULT '',
  CHECK (FromCharacterId <> ToCharacterId),
  UNIQUE (FromCharacterId, ToCharacterId, RelationshipType)
);
CREATE INDEX IX_FamilyRel_From ON FamilyRelationships(FromCharacterId);
CREATE INDEX IX_FamilyRel_To ON FamilyRelationships(ToCharacterId);
-- Presentation state only: never changes FamilyRelationships.
CREATE TABLE FamilyTreeLayouts (
  LayoutId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  RootCharacterId TEXT REFERENCES Entries(EntryId) ON DELETE SET NULL,
  LayoutType TEXT NOT NULL DEFAULT 'vertical' CHECK (LayoutType IN ('vertical','horizontal','compact','ancestors','descendants')),
  SettingsJson TEXT NOT NULL DEFAULT '{}',
  CreatedAt TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);
CREATE TABLE FamilyTreeNodes (
  LayoutId TEXT NOT NULL REFERENCES FamilyTreeLayouts(LayoutId) ON DELETE CASCADE,
  CharacterId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  PositionX REAL,
  PositionY REAL,
  IsVisible INTEGER NOT NULL DEFAULT 1,
  DisplaySettingsJson TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (LayoutId, CharacterId)
);

-- ---------- Dynasties & succession ----------
CREATE TABLE Dynasties (
  DynastyId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  Description TEXT NOT NULL DEFAULT '',
  FounderEntryId TEXT REFERENCES Entries(EntryId) ON DELETE SET NULL,
  OriginDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  HistoryEntryId TEXT REFERENCES Entries(EntryId) ON DELETE SET NULL,
  CoatOfArmsAssetId TEXT REFERENCES Assets(AssetId) ON DELETE SET NULL
);
CREATE TABLE DynastyMembers (
  DynastyId TEXT NOT NULL REFERENCES Dynasties(DynastyId) ON DELETE CASCADE,
  CharacterEntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  MembershipType TEXT NOT NULL CHECK (MembershipType IN ('birth','marriage','adoption','honorary','other')),
  StartDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  EndDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  Notes TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (DynastyId, CharacterEntryId, MembershipType)
);
CREATE INDEX IX_DynastyMembers_Char ON DynastyMembers(CharacterEntryId);
CREATE TABLE RoyalTitles (
  TitleId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  RealmEntryId TEXT REFERENCES Entries(EntryId) ON DELETE SET NULL,
  Description TEXT NOT NULL DEFAULT ''
);
CREATE TABLE SuccessionRecords (
  SuccessionRecordId TEXT PRIMARY KEY,
  CharacterEntryId TEXT REFERENCES Entries(EntryId) ON DELETE CASCADE,   -- NULL allowed for an interregnum
  TitleId TEXT NOT NULL REFERENCES RoyalTitles(TitleId) ON DELETE CASCADE,
  DynastyId TEXT REFERENCES Dynasties(DynastyId) ON DELETE SET NULL,
  StartDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  EndDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  SuccessionType TEXT NOT NULL DEFAULT 'other' CHECK (SuccessionType IN ('hereditary','election','conquest','appointment','usurpation','regency','other')),
  Role TEXT NOT NULL DEFAULT 'ruler' CHECK (Role IN ('ruler','co-ruler','regent','claimant','interregnum')),
  Status TEXT NOT NULL DEFAULT 'established' CHECK (Status IN ('established','disputed','claimed','contested')),
  Notes TEXT NOT NULL DEFAULT '',
  CHECK (CharacterEntryId IS NOT NULL OR Role = 'interregnum')
);
CREATE INDEX IX_Succession_Title ON SuccessionRecords(TitleId);
CREATE INDEX IX_Succession_Char ON SuccessionRecords(CharacterEntryId);
CREATE TABLE SuccessionLinks (
  FromRecordId TEXT NOT NULL REFERENCES SuccessionRecords(SuccessionRecordId) ON DELETE CASCADE,
  ToRecordId TEXT NOT NULL REFERENCES SuccessionRecords(SuccessionRecordId) ON DELETE CASCADE,
  LinkType TEXT NOT NULL DEFAULT 'succeeded_by',
  Notes TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (FromRecordId, ToRecordId),
  CHECK (FromRecordId <> ToRecordId)
);

-- ---------- Events, chronicles ----------
CREATE TABLE HistoricalEvents (
  EventId TEXT PRIMARY KEY,
  EntryId TEXT NOT NULL UNIQUE REFERENCES Entries(EntryId) ON DELETE CASCADE,
  StartDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  EndDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  DateDescription TEXT NOT NULL DEFAULT '',
  EventType TEXT NOT NULL DEFAULT 'other'
);
CREATE TABLE EventParticipants (
  EventId TEXT NOT NULL REFERENCES HistoricalEvents(EventId) ON DELETE CASCADE,
  EntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  Role TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (EventId, EntryId, Role)
);
CREATE INDEX IX_EventParticipants_Entry ON EventParticipants(EntryId);
CREATE TABLE EventLocations (
  EventId TEXT NOT NULL REFERENCES HistoricalEvents(EventId) ON DELETE CASCADE,
  LocationEntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  Notes TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (EventId, LocationEntryId)
);
CREATE TABLE Chronicles (
  ChronicleId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  Narrative TEXT NOT NULL DEFAULT '',
  DescriptionEntryId TEXT REFERENCES Entries(EntryId) ON DELETE SET NULL
);
CREATE TABLE ChronicleEvents (
  ChronicleId TEXT NOT NULL REFERENCES Chronicles(ChronicleId) ON DELETE CASCADE,
  EventId TEXT NOT NULL REFERENCES HistoricalEvents(EventId) ON DELETE CASCADE,
  SortOrder INTEGER NOT NULL DEFAULT 0,
  NarrativeNote TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (ChronicleId, EventId)
);
CREATE TABLE HistoricalPeriods (
  PeriodId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  StartDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  EndDateId TEXT REFERENCES CalendarDates(CalendarDateId) ON DELETE SET NULL,
  DescriptionEntryId TEXT REFERENCES Entries(EntryId) ON DELETE SET NULL,
  Description TEXT NOT NULL DEFAULT ''
);

-- ---------- Maps ----------
CREATE TABLE Maps (
  MapId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  AssetId TEXT NOT NULL REFERENCES Assets(AssetId) ON DELETE RESTRICT,
  Description TEXT NOT NULL DEFAULT '',
  MapType TEXT NOT NULL DEFAULT 'world' CHECK (MapType IN ('world','continent','kingdom','province','city','building','interior')),
  OriginalWidth INTEGER NOT NULL,
  OriginalHeight INTEGER NOT NULL
);
CREATE TABLE MapMarkers (
  MarkerId TEXT PRIMARY KEY,
  MapId TEXT NOT NULL REFERENCES Maps(MapId) ON DELETE CASCADE,
  Name TEXT NOT NULL,
  MarkerType TEXT NOT NULL DEFAULT 'place',
  Icon TEXT NOT NULL DEFAULT '',
  NormalizedX REAL NOT NULL CHECK (NormalizedX BETWEEN 0 AND 1),
  NormalizedY REAL NOT NULL CHECK (NormalizedY BETWEEN 0 AND 1),
  Description TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IX_MapMarkers_Map ON MapMarkers(MapId);
CREATE TABLE MapMarkerEntries (
  MarkerId TEXT NOT NULL REFERENCES MapMarkers(MarkerId) ON DELETE CASCADE,
  EntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  LinkRole TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (MarkerId, EntryId)
);

-- ---------- Search (derived data; rebuildable) ----------
CREATE TABLE SearchMap (   -- maps entries to FTS rowids so index rows can be updated without table scans
  EntryId TEXT PRIMARY KEY REFERENCES Entries(EntryId) ON DELETE CASCADE,
  Rid INTEGER NOT NULL UNIQUE
);
CREATE VIRTUAL TABLE EntrySearch USING fts5(
  EntryId UNINDEXED,
  Title,
  Subtitle,
  BodyText,
  Tags,
  Meta,
  tokenize = 'unicode61 remove_diacritics 2'
);
`;
