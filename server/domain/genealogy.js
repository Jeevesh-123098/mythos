/**
 * Genealogy domain logic (pure). Edge shape: { id, from, to, type }.
 *  parent types: from = parent, to = child. guardian: from = guardian, to = ward. spouse types: symmetric.
 */
export const PARENT_TYPES = ['biological_parent', 'adoptive_parent'];
export const SPOUSE_TYPES = ['spouse', 'former_spouse'];
export const FAMILY_TYPES = ['biological_parent', 'adoptive_parent', 'guardian', 'spouse', 'former_spouse'];

const isParent = (e) => PARENT_TYPES.includes(e.type);
const isSpouse = (e) => SPOUSE_TYPES.includes(e.type);

export function childrenMap(edges) {
  const m = new Map();
  for (const e of edges) if (isParent(e)) { if (!m.has(e.from)) m.set(e.from, []); m.get(e.from).push(e.to); }
  return m;
}
export const parentsOf = (edges, id) => [...new Set(edges.filter((e) => isParent(e) && e.to === id).map((e) => e.from))];
export const childrenOf = (edges, id) => [...new Set(edges.filter((e) => isParent(e) && e.from === id).map((e) => e.to))];
export const guardiansOf = (edges, id) => edges.filter((e) => e.type === 'guardian' && e.to === id).map((e) => e.from);
export const wardsOf = (edges, id) => edges.filter((e) => e.type === 'guardian' && e.from === id).map((e) => e.to);
export function spousesOf(edges, id, type = null) {
  return [...new Set(edges.filter((e) => isSpouse(e) && (!type || e.type === type) && (e.from === id || e.to === id)).map((e) => (e.from === id ? e.to : e.from)))];
}

/** Would adding parent -> child create an ancestry cycle? (child is already an ancestor of parent, or the same person) */
export function wouldCreateCycle(edges, parentId, childId) {
  if (parentId === childId) return true;
  const kids = childrenMap(edges);
  const seen = new Set();
  const stack = [childId];
  while (stack.length) {
    const cur = stack.pop();
    if (cur === parentId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const k of kids.get(cur) || []) stack.push(k);
  }
  return false;
}

/** BFS ancestors (or descendants) with generation depth. Returns [{id, depth}] ordered by depth then id. */
export function walk(edges, id, direction, maxDepth = 50) {
  const next = direction === 'up' ? (x) => parentsOf(edges, x) : (x) => childrenOf(edges, x);
  const seen = new Map();
  let frontier = [id];
  for (let d = 1; d <= maxDepth && frontier.length; d++) {
    const nf = [];
    for (const x of frontier) for (const y of next(x)) if (!seen.has(y) && y !== id) { seen.set(y, d); nf.push(y); }
    frontier = nf;
  }
  return [...seen].map(([k, depth]) => ({ id: k, depth })).sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));
}
export const ancestors = (edges, id, maxDepth) => walk(edges, id, 'up', maxDepth);
export const descendants = (edges, id, maxDepth) => walk(edges, id, 'down', maxDepth);

/** Full siblings share exactly the same (non-empty) parent set; half siblings share at least one parent but not all. */
export function siblings(edges, id) {
  const mine = new Set(parentsOf(edges, id));
  const full = [], half = [];
  if (!mine.size) return { full, half };
  const cand = new Set();
  for (const p of mine) for (const c of childrenOf(edges, p)) if (c !== id) cand.add(c);
  for (const c of [...cand].sort()) {
    const theirs = new Set(parentsOf(edges, c));
    const same = theirs.size === mine.size && [...mine].every((p) => theirs.has(p));
    (same ? full : half).push(c);
  }
  return { full, half };
}

export function derive(edges, id) {
  const parents = parentsOf(edges, id);
  const grandparents = [...new Set(parents.flatMap((p) => parentsOf(edges, p)))];
  const children = childrenOf(edges, id);
  const grandchildren = [...new Set(children.flatMap((c) => childrenOf(edges, c)))];
  return {
    parents, grandparents, children, grandchildren,
    spouses: spousesOf(edges, id, 'spouse'), formerSpouses: spousesOf(edges, id, 'former_spouse'),
    guardians: guardiansOf(edges, id), wards: wardsOf(edges, id),
    siblings: siblings(edges, id),
    ancestorCount: ancestors(edges, id).length, descendantCount: descendants(edges, id).length,
  };
}

/**
 * Line of succession by simple primogeniture: descendants depth-first, children ordered by `birthKey` (earlier first;
 * unknown birth dates sort last, then by id). Returns ordered ids (excluding the holder).
 */
export function lineOfSuccession(edges, holderId, birthKey = () => null, limit = 30) {
  const out = [];
  const visit = (id, seen) => {
    const kids = childrenOf(edges, id).filter((k) => !seen.has(k));
    kids.sort((a, b) => { const ka = birthKey(a), kb = birthKey(b); if (ka == null && kb == null) return a.localeCompare(b); if (ka == null) return 1; if (kb == null) return -1; return ka - kb || a.localeCompare(b); });
    for (const k of kids) { if (out.length >= limit) return; seen.add(k); out.push(k); visit(k, seen); }
  };
  visit(holderId, new Set([holderId]));
  return out;
}
