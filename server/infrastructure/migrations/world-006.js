// Planning details stay with the manuscript section when it moves.
export const version = 6;
export const sql = "ALTER TABLE StoryChapters ADD COLUMN PlanJson TEXT NOT NULL DEFAULT '{}';";
