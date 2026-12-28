// Preserve original Markdown and the outline depth when combining sections.
export function singleDocument(items) {
  if (items.length === 1) return items[0].markdown || '';
  return items.map(({ title, markdown, scene }) => [
    title?.trim() && (scene ? '## ' : '# ') + title.trim().replace(/[\r\n]+/g, ' '),
    markdown,
  ].filter(Boolean).join('\n\n')).join('\n\n');
}
