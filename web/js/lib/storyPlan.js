// Input rows are in manuscript order. Moving a parent always carries its children.
export function moveCard(rows, id, targetId, after = false) {
  const source = rows.find(c => c.id === id);
  const target = rows.find(c => c.id === targetId);
  if (!source || !target || id === targetId || (!source.parentId && target.parentId)) return null;
  const order = rows.map(c => ({ id: c.id, parentId: c.parentId }));
  const block = order.filter(c => c.id === id || c.parentId === id);
  const rest = order.filter(c => c.id !== id && c.parentId !== id);
  let index = rest.findIndex(c => c.id === targetId);
  if (source.parentId) block[0].parentId = target.parentId || target.id;
  if (!target.parentId && source.parentId) index++;
  else if (after) index++;
  if (after && !target.parentId) while (rest[index]?.parentId === targetId) index++;
  rest.splice(index, 0, ...block);
  return rest;
}

export function chronology(rows) {
  return [...rows].sort((a, b) => (a.plan.day ?? Infinity) - (b.plan.day ?? Infinity));
}

export function threads(card) {
  return [...new Set((card.plan.threads || '').split(',').map(t => t.trim()).filter(Boolean))];
}
