import { newId } from '../core/ids.js';

/**
 * Default category tree. `applies` lists which entry types may be filed in a category:
 * a type key ("character") or "@group" for every type in a navigation group ("@places"),
 * which is how custom entry types are covered. An empty list means "any type".
 * Subcategories inherit from their parent unless they list their own.
 */
const T = (name, ...kids) => ({ name, kids: kids.map((k) => (typeof k === 'string' ? { name: k, kids: [] } : k)) });

export const DEFAULT_TAXONOMY = [
  { name: 'Characters', applies: ['@characters'], kids: [T('Protagonists'), T('Antagonists'), T('Supporting Cast'), T('Rulers & Nobility'), T('Warriors & Soldiers'), T('Scholars & Mages'), T('Clergy & Priesthood'), T('Merchants & Commoners'), T('Gods & Spirits'), T('Historical Figures')] },
  { name: 'Life & Creatures', applies: ['species'], kids: [T('Sentient Peoples'), T('Beasts'), T('Monsters'), T('Spirits & Undead'), T('Plants & Fungi')] },
  { name: 'Geography', applies: ['@places'], kids: [
    T('World & Realm', 'Plane', 'Continent', 'Ocean & Sea'),
    T('Region', 'Province', 'Territory'),
    T('Nation'), T('Kingdom'), T('Empire'),
    T('City'), T('Town'), T('Village'), T('Building', 'Castle & Fortress', 'Temple', 'Tavern & Inn', 'Tower', 'Ruin'),
    T('Wilderness', 'Forest', 'Mountain', 'Desert', 'Swamp', 'Island', 'River & Lake'),
    T('Landmark'), T('Road & Route'),
  ] },
  { name: 'Politics & Power', applies: ['@organizations', 'kingdom', 'dynasty'], kids: [T('Governments'), T('Noble Houses'), T('Councils & Courts'), T('Military Orders'), T('Guilds & Companies'), T('Secret Societies'), T('Laws & Treaties')] },
  { name: 'Culture & Religion', applies: ['@organizations', 'species', 'event'], kids: [T('Religions & Faiths'), T('Deities & Pantheons'), T('Languages'), T('Customs & Traditions'), T('Festivals & Holidays'), T('Arts & Music'), T('Food & Drink'), T('Myths & Legends')] },
  { name: 'History', applies: ['@events', 'dynasty', 'kingdom', 'organization'], kids: [T('Eras & Ages'), T('Wars & Battles'), T('Treaties & Pacts'), T('Disasters'), T('Discoveries'), T('Foundings'), T('Coronations & Successions')] },
  { name: 'Magic & Lore', applies: ['item', 'species', 'location', '@organizations', '@events'], kids: [T('Magic Systems'), T('Spells & Rituals'), T('Artifacts & Relics'), T('Potions & Alchemy'), T('Prophecies'), T('Cosmology')] },
  { name: 'Items & Equipment', applies: ['item'], kids: [T('Weapons'), T('Armor'), T('Tools'), T('Jewelry & Trinkets'), T('Books & Scrolls'), T('Artifacts & Relics')] },
];

const NEW_IN_V4 = new Set(['Life & Creatures', 'Items & Equipment']);

function insertNode(db, node, parentId, order) {
  const id = newId();
  db.run('INSERT INTO Categories (CategoryId, ParentCategoryId, Name, SortOrder, AppliesTo) VALUES (?,?,?,?,?)', id, parentId, node.name, order, (node.applies || []).join(','));
  node.kids.forEach((k, i) => insertNode(db, k, id, i));
}

/** New world: seed the whole tree. */
export function seedTaxonomy(db) {
  DEFAULT_TAXONOMY.forEach((n, i) => insertNode(db, n, null, i));
}

/**
 * Existing world (schema upgrade): adds missing subcategories under the default categories that are still
 * there (matched by name), sets their applicability if unset, and adds the two new default categories.
 * Anything the user created, renamed or deleted is left alone.
 */
export function upgradeTaxonomy(db) {
  const top = db.all('SELECT * FROM Categories WHERE ParentCategoryId IS NULL');
  let order = (db.value('SELECT COALESCE(MAX(SortOrder), -1) + 1 FROM Categories WHERE ParentCategoryId IS NULL')) ?? 0;
  for (const node of DEFAULT_TAXONOMY) {
    const existing = top.find((c) => c.Name.toLowerCase() === node.name.toLowerCase());
    if (!existing) { if (NEW_IN_V4.has(node.name)) insertNode(db, node, null, order++); continue; }
    if (!existing.AppliesTo) db.run('UPDATE Categories SET AppliesTo = ? WHERE CategoryId = ?', (node.applies || []).join(','), existing.CategoryId);
    mergeKids(db, existing.CategoryId, node.kids);
  }
}
function mergeKids(db, parentId, kids) {
  const have = db.all('SELECT CategoryId, Name FROM Categories WHERE ParentCategoryId = ?', parentId);
  let order = (db.value('SELECT COALESCE(MAX(SortOrder), -1) + 1 FROM Categories WHERE ParentCategoryId = ?', parentId)) ?? 0;
  for (const k of kids) {
    const hit = have.find((c) => c.Name.toLowerCase() === k.name.toLowerCase());
    if (hit) mergeKids(db, hit.CategoryId, k.kids); else insertNode(db, k, parentId, order++);
  }
}

// ---- applicability ----
export function tokensFor(type, group) { return [type, `@${group}`]; }

/** The applicability list that governs a category: its own, else the nearest ancestor's, else [] (any type). */
export function effectiveApplies(db, categoryId) {
  for (let cur = categoryId, guard = 0; cur && guard < 50; guard++) {
    const r = db.get('SELECT ParentCategoryId AS p, AppliesTo AS a FROM Categories WHERE CategoryId = ?', cur);
    if (!r) return [];
    if (r.a) return r.a.split(',').filter(Boolean);
    cur = r.p;
  }
  return [];
}

export function categoryAllowsType(db, categoryId, typeKey) {
  if (typeKey === 'note') return false; // quick notes stay uncategorised until they become real entries
  const list = effectiveApplies(db, categoryId);
  if (!list.length) return true;
  const group = db.get('SELECT NavGroup FROM EntryTypes WHERE TypeKey = ?', typeKey)?.NavGroup;
  return list.includes(typeKey) || (group && list.includes(`@${group}`));
}

/** Throws-friendly helper: returns an error message or null. */
export function categoryProblem(db, categoryId, typeKey) {
  if (!categoryId || categoryAllowsType(db, categoryId, typeKey)) return null;
  const c = db.get('SELECT Name FROM Categories WHERE CategoryId = ?', categoryId);
  const t = db.get('SELECT Label FROM EntryTypes WHERE TypeKey = ?', typeKey);
  return `“${c?.Name ?? 'That category'}” isn’t available for ${t?.Label ?? typeKey} entries`;
}

/** Ids of a category and all its descendants. */
export function categoryAndDescendants(db, categoryId) {
  return db.all(`WITH RECURSIVE d(id) AS (SELECT ? UNION ALL SELECT c.CategoryId FROM Categories c JOIN d ON c.ParentCategoryId = d.id) SELECT id FROM d`, categoryId).map((r) => r.id);
}
