// Scenes belong to the nearest preceding top-level row.
export function groupEnd(items, index) {
  let end = index + 1;
  while (items[end]?.scene) end++;
  return end;
}

export function moveSection(items, index, direction) {
  const scene = items[index].scene;
  const end = scene ? index + 1 : groupEnd(items, index);
  if (direction < 0) {
    let before = index - 1;
    if (!scene) while (items[before]?.scene) before--;
    if (before < (scene ? 1 : 0)) return;
    items.splice(before, 0, ...items.splice(index, end - index));
  } else if (end < items.length) {
    const after = scene ? end + 1 : groupEnd(items, end);
    items.splice(index, 0, ...items.splice(end, after - end));
  }
}

export function splitSection(items, index, offset, scene) {
  const item = items[index];
  if (offset <= 0 || offset >= item.markdown.length) return false;
  const tail = item.markdown.slice(offset);
  item.markdown = item.markdown.slice(0, offset);
  items.splice(index + 1, 0, { ...item, title: '', markdown: tail, scene });
  return true;
}
