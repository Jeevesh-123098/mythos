/**
 * Document engine. The canonical stored representation is a versioned JSON envelope:
 *   { "type":"mythos-doc", "version":1, "format":"markdown", "content":"..." }
 * Markdown (in `content`) is the single body representation; the rich-text editor is a view over it.
 * Internal links use stable IDs:   [[Display Title|<entry-uuid>]]   (title is only a hint, refreshed on read)
 * Asset references:                ![alt](asset:<asset-uuid>)   or   [name](asset:<asset-uuid>)
 */
export const DOC_SCHEMA_VERSION = 1;
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const LINK_RE = new RegExp(`\\[\\[([^\\]|]*)\\|(${UUID})\\]\\]`, 'g');
const ASSET_RE = new RegExp(`\\]\\(asset:(${UUID})\\)`, 'g');

export function makeDocumentJson(markdown) {
  return JSON.stringify({ type: 'mythos-doc', version: DOC_SCHEMA_VERSION, format: 'markdown', content: markdown });
}
export function parseDocumentJson(json) {
  try {
    const d = JSON.parse(json);
    if (d && d.type === 'mythos-doc' && typeof d.content === 'string') return d.content;
  } catch { /* fall through */ }
  return '';
}

export const extractLinkIds = (md) => [...new Set([...md.matchAll(LINK_RE)].map((m) => m[2].toLowerCase()))];
export const extractAssetIds = (md) => [...new Set([...md.matchAll(ASSET_RE)].map((m) => m[1].toLowerCase()))];

const cleanTitle = (t) => String(t).replace(/[\[\]|\n\r]/g, ' ').replace(/\s+/g, ' ').trim();
export const linkMarkup = (title, id) => `[[${cleanTitle(title)}|${id}]]`;

/** Replace hint titles with the current title of each target (so renames never "break" links). */
export function refreshLinkTitles(md, titleById) {
  return md.replace(LINK_RE, (full, _t, id) => {
    const t = titleById.get(id.toLowerCase());
    return t == null ? full : `[[${cleanTitle(t)}|${id}]]`;
  });
}

/** Plain text for search indexing: strips markdown syntax, keeps link titles. */
export function toPlainText(md) {
  return md
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*/g, ' '))
    .replace(LINK_RE, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*([-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__|~~|[*_`])/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
