/**
 * Deterministic automatic family-tree layout (pure).
 *  generation = longest parent path; spouses share a generation and sit adjacent;
 *  ordering inside a generation uses barycenter passes against parents/children.
 * layout({ ids, edges, type }) -> { nodes:[{id,x,y,gen}], width, height, nodeW, nodeH }
 */
import { PARENT_TYPES, SPOUSE_TYPES } from './genealogy.js';

export const NODE_W = 170, NODE_H = 58;
const SPACING = {
  vertical: { h: 40, v: 100 }, compact: { h: 14, v: 60 }, ancestors: { h: 40, v: 100 }, descendants: { h: 40, v: 100 }, horizontal: { h: 30, v: 90 },
};

export function layout({ ids, edges, type = 'vertical' }) {
  const idSet = new Set(ids);
  const sorted = [...idSet].sort();
  const parentEdges = edges.filter((e) => PARENT_TYPES.includes(e.type) && idSet.has(e.from) && idSet.has(e.to));
  const spouseEdges = edges.filter((e) => SPOUSE_TYPES.includes(e.type) && idSet.has(e.from) && idSet.has(e.to));
  const parents = new Map(sorted.map((i) => [i, []]));
  const kids = new Map(sorted.map((i) => [i, []]));
  for (const e of parentEdges) { parents.get(e.to).push(e.from); kids.get(e.from).push(e.to); }
  const spouses = new Map(sorted.map((i) => [i, new Set()]));
  for (const e of spouseEdges) { spouses.get(e.from).add(e.to); spouses.get(e.to).add(e.from); }

  // generations
  const gen = new Map(sorted.map((i) => [i, 0]));
  for (let iter = 0; iter < sorted.length * 2 + 5; iter++) {
    let changed = false;
    for (const e of parentEdges) if (gen.get(e.to) < gen.get(e.from) + 1) { gen.set(e.to, gen.get(e.from) + 1); changed = true; }
    for (const e of spouseEdges) { const m = Math.max(gen.get(e.from), gen.get(e.to)); if (gen.get(e.from) !== m || gen.get(e.to) !== m) { gen.set(e.from, m); gen.set(e.to, m); changed = true; } }
    if (!changed) break;
  }

  // spouse units (connected components of spouse edges inside one generation)
  const unitOf = new Map();
  const units = [];
  for (const id of sorted) {
    if (unitOf.has(id)) continue;
    const members = [], stack = [id];
    while (stack.length) { const c = stack.pop(); if (unitOf.has(c)) continue; unitOf.set(c, units.length); members.push(c); for (const s of spouses.get(c)) if (gen.get(s) === gen.get(c)) stack.push(s); }
    members.sort();
    units.push({ members, gen: gen.get(id) });
  }
  const maxGen = Math.max(0, ...units.map((u) => u.gen));
  const levels = Array.from({ length: maxGen + 1 }, () => []);
  for (const u of units) levels[u.gen].push(u);
  levels.forEach((l) => l.sort((a, b) => a.members[0].localeCompare(b.members[0])));

  const pos = new Map(); // id -> x index (float)
  const reindex = () => levels.forEach((lvl) => { let x = 0; for (const u of lvl) for (const m of u.members) pos.set(m, x++); });
  reindex();
  const bary = (u, rel) => { const v = []; for (const m of u.members) for (const o of rel.get(m)) v.push(pos.get(o)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const sweep = (order, rel) => {
    for (const li of order) {
      const lvl = levels[li];
      const keyed = lvl.map((u, i) => ({ u, i, b: bary(u, rel) }));
      keyed.sort((a, b) => { const ka = a.b ?? a.i, kb = b.b ?? b.i; return ka - kb || a.i - b.i; });
      levels[li] = keyed.map((k) => k.u);
      let x = 0; for (const u of levels[li]) for (const m of u.members) pos.set(m, x++);
    }
  };
  for (let pass = 0; pass < 4; pass++) {
    sweep(levels.map((_, i) => i).slice(1), parents);
    sweep(levels.map((_, i) => i).slice(0, -1).reverse(), kids);
  }

  const sp = SPACING[type] || SPACING.vertical;
  const horizontal = type === 'horizontal';
  const widest = Math.max(1, ...levels.map((l) => l.reduce((n, u) => n + u.members.length, 0)));
  const nodes = [];
  levels.forEach((lvl, li) => {
    const count = lvl.reduce((n, u) => n + u.members.length, 0);
    const offset = ((widest - count) / 2);
    let i = 0;
    for (const u of lvl) for (const m of u.members) {
      const along = (offset + i++) * ((horizontal ? NODE_H : NODE_W) + sp.h);
      const across = li * ((horizontal ? NODE_W : NODE_H) + sp.v);
      nodes.push({ id: m, gen: li, x: horizontal ? across : along, y: horizontal ? along : across });
    }
  });
  nodes.sort((a, b) => a.id.localeCompare(b.id));
  const width = Math.max(0, ...nodes.map((n) => n.x + NODE_W)), height = Math.max(0, ...nodes.map((n) => n.y + NODE_H));
  return { nodes, width, height, nodeW: NODE_W, nodeH: NODE_H };
}
