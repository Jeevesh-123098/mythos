import { upgradeTaxonomy } from '../taxonomy.js';

/** World schema v4: categories know which entry types they apply to; default subcategories are added. */
export const version = 4;
export const sql = /* sql */ `
ALTER TABLE Categories ADD COLUMN AppliesTo TEXT NOT NULL DEFAULT '';
`;
export const apply = (db) => upgradeTaxonomy(db);
