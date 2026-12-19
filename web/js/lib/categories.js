import { h } from './dom.js';

/** Category helpers shared by the entry inspector, the new-entry dialog, bulk move and the Organize view. */
export const allowsType = (cat, type) => !cat.effectiveApplies?.length || cat.effectiveApplies.includes(type.key) || cat.effectiveApplies.includes(`@${type.group}`);

/** Depth-first ordering of a flat category list, each with its depth and path ("Geography › Town"). */
export function flatten(items) {
  const out = [];
  const walk = (pid, d, path) => items.filter((x) => (x.parentId || null) === pid).forEach((x) => { const p = [...path, x.name]; out.push({ ...x, depth: d, path: p.join(' › ') }); walk(x.id, d + 1, p); });
  walk(null, 0, []);
  return out;
}

/**
 * <option> elements for the categories that fit the given entry type(s), indented by depth.
 * A category the entry already has stays listed (marked) even if it no longer fits, so nothing silently changes.
 */
export function categoryOptions(items, types, current = null) {
  const list = Array.isArray(types) ? types : [types];
  return [h('option', { value: '' }, '(none)'), ...flatten(items).filter((c) => c.id === current || list.every((t) => allowsType(c, t)))
    .map((c) => h('option', { value: c.id, selected: c.id === current }, `${'\u00a0\u00a0'.repeat(c.depth)}${c.depth ? '└ ' : ''}${c.name}${list.every((t) => allowsType(c, t)) ? '' : ' (not for this type)'}`))];
}

/** Human description of what a category applies to ("Characters", "Locations, Kingdoms…" or "All types"). */
export function appliesLabel(cat, types) {
  const l = cat.effectiveApplies || [];
  if (!l.length) return 'All entry types';
  return l.map((k) => (k.startsWith('@') ? `all ${k.slice(1)}` : (types.find((t) => t.key === k)?.plural || k))).join(', ');
}
