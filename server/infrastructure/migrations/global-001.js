export const version = 1;
export const sql = /* sql */ `
CREATE TABLE AppSettings (
  SettingKey TEXT PRIMARY KEY,
  SettingValue TEXT NOT NULL,
  UpdatedAt TEXT NOT NULL
);
CREATE TABLE WorldRegistry (
  WorldId TEXT PRIMARY KEY,
  Name TEXT NOT NULL,
  DatabasePath TEXT NOT NULL,          -- absolute path; never inferred from Name
  CreatedAt TEXT NOT NULL,
  LastOpenedAt TEXT,
  IsArchived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE RecentWorlds (
  WorldId TEXT PRIMARY KEY REFERENCES WorldRegistry(WorldId) ON DELETE CASCADE,
  OpenedAt TEXT NOT NULL,
  SortOrder INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE AppBackups (
  BackupId TEXT PRIMARY KEY,
  WorldId TEXT,
  CreatedAt TEXT NOT NULL,
  Path TEXT NOT NULL,
  SizeBytes INTEGER NOT NULL DEFAULT 0,
  Status TEXT NOT NULL
);
`;
