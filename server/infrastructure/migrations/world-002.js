/** World schema v2: stories, document version history, subspecies, character species. */
export const version = 2;
export const sql = /* sql */ `
CREATE TABLE Stories (
  StoryId TEXT PRIMARY KEY,
  Title TEXT NOT NULL CHECK (length(trim(Title)) > 0),
  StoryType TEXT NOT NULL DEFAULT 'story' CHECK (StoryType IN ('story','novel','script')),
  Synopsis TEXT NOT NULL DEFAULT '',
  Author TEXT NOT NULL DEFAULT '',
  WordGoal INTEGER CHECK (WordGoal IS NULL OR WordGoal > 0),
  CoverAssetId TEXT REFERENCES Assets(AssetId) ON DELETE SET NULL,
  CreatedAt TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);
-- Chapters (novel/story) or acts and scenes (script: a scene has ParentChapterId = its act).
CREATE TABLE StoryChapters (
  ChapterId TEXT PRIMARY KEY,
  StoryId TEXT NOT NULL REFERENCES Stories(StoryId) ON DELETE CASCADE,
  ParentChapterId TEXT REFERENCES StoryChapters(ChapterId) ON DELETE CASCADE,
  Title TEXT NOT NULL,
  SortOrder INTEGER NOT NULL DEFAULT 0,
  Status TEXT NOT NULL DEFAULT 'draft' CHECK (Status IN ('draft','revised','final')),
  Notes TEXT NOT NULL DEFAULT '',
  DocumentJson TEXT NOT NULL,
  MarkdownCache TEXT NOT NULL DEFAULT '',
  DocumentVersion INTEGER NOT NULL DEFAULT 1,
  WordCount INTEGER NOT NULL DEFAULT 0,
  CreatedAt TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);
CREATE INDEX IX_StoryChapters_Story ON StoryChapters(StoryId, SortOrder);
-- Derived from [[ ]] links in chapter text; lets entries show "Appears in stories".
CREATE TABLE StoryEntryLinks (
  ChapterId TEXT NOT NULL REFERENCES StoryChapters(ChapterId) ON DELETE CASCADE,
  EntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  PRIMARY KEY (ChapterId, EntryId)
);
CREATE INDEX IX_StoryEntryLinks_Entry ON StoryEntryLinks(EntryId);

-- Snapshots of entry bodies and chapters. OwnerType is polymorphic; the app removes rows when the owner is deleted.
CREATE TABLE DocumentVersions (
  VersionId TEXT PRIMARY KEY,
  OwnerType TEXT NOT NULL CHECK (OwnerType IN ('entry','chapter')),
  OwnerId TEXT NOT NULL,
  Title TEXT NOT NULL DEFAULT '',
  Markdown TEXT NOT NULL,
  Source TEXT NOT NULL DEFAULT 'autosave' CHECK (Source IN ('autosave','manual','ai','restore')),
  Label TEXT NOT NULL DEFAULT '',
  WordCount INTEGER NOT NULL DEFAULT 0,
  CreatedAt TEXT NOT NULL
);
CREATE INDEX IX_DocumentVersions_Owner ON DocumentVersions(OwnerType, OwnerId, CreatedAt);

-- A subspecies is a full entry (type species or custom) attached to a parent species entry. Nesting is allowed; cycles are rejected by the app.
CREATE TABLE Subspecies (
  SubspeciesEntryId TEXT PRIMARY KEY REFERENCES Entries(EntryId) ON DELETE CASCADE,
  ParentSpeciesId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  Notes TEXT NOT NULL DEFAULT '',
  CHECK (SubspeciesEntryId <> ParentSpeciesId)
);
CREATE INDEX IX_Subspecies_Parent ON Subspecies(ParentSpeciesId);

CREATE TABLE CharacterSpecies (
  CharacterId TEXT PRIMARY KEY REFERENCES Entries(EntryId) ON DELETE CASCADE,
  SpeciesEntryId TEXT NOT NULL REFERENCES Entries(EntryId) ON DELETE CASCADE,
  Notes TEXT NOT NULL DEFAULT '',
  CHECK (CharacterId <> SpeciesEntryId)
);
CREATE INDEX IX_CharacterSpecies_Species ON CharacterSpecies(SpeciesEntryId);
`;
