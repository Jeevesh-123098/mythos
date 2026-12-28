/**
 * Turns files and pasted text into "items" ({ title, markdown, type, category, tags, source }) for the import preview.
 * No third-party code: Markdown/text, CSV/TSV, JSON, HTML, Word (.docx) and zip archives of those. Sorting is rule-based only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readZip } from '../core/zip.js';
import { badRequest } from '../core/errors.js';

export const SUPPORTED = ['md', 'markdown', 'txt', 'text', 'html', 'htm', 'csv', 'tsv', 'json', 'docx', 'zip'];
const MAX_ITEMS = 5000;

// ---------- helpers ----------
const decodeEntities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|ndash|mdash|hellip|rsquo|lsquo|rdquo|ldquo);/gi, (m, e) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
  return named[e.toLowerCase()] ?? m;
});
const clean = (s) => s.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/\n{3,}/g, '\n\n').trim();
const baseName = (n) => path.basename(String(n || 'Untitled')).replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Untitled';
const ext = (n) => path.extname(String(n || '')).slice(1).toLowerCase();

const TYPE_HINTS = [
  ['character', /\b(characters?|people|persons?|npcs?|heroes|villains|cast|protagonists?|antagonists?)\b/i],
  ['location', /\b(locations?|places?|geograph\w*|cit(y|ies)|towns?|villages?|regions?|lands?|map)\b/i],
  ['kingdom', /\b(kingdoms?|nations?|empires?|realms?|countries|countr(y)|states?)\b/i],
  ['organization', /\b(organi[sz]ations?|factions?|guilds?|orders?|groups?|houses?|armies|army|councils?)\b/i],
  ['religion', /\b(religions?|faiths?|cults?|deit(y|ies)|gods?|pantheons?|church(es)?)\b/i],
  ['event', /\b(events?|history|histories|battles?|wars?|timeline|chronicles?)\b/i],
  ['item', /\b(items?|artifacts?|weapons?|objects?|relics?|equipment)\b/i],
  ['species', /\b(species|races?|creatures?|beasts?|monsters?|bestiary)\b/i],
  ['dynasty', /\b(dynast(y|ies)|lineages?|bloodlines?)\b/i],
];
export function guessType(...hints) {
  for (const h of hints.filter(Boolean)) {
    const direct = String(h).trim().toLowerCase();
    if (TYPE_HINTS.some(([k]) => k === direct)) return direct;
    for (const [key, re] of TYPE_HINTS) if (re.test(String(h))) return key;
  }
  return null;
}

// ---------- front matter + Markdown/text splitting ----------
function frontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {}; let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) {
      key = kv[1].toLowerCase(); const v = kv[2].trim();
      if (v.startsWith('[')) meta[key] = v.slice(1, v.lastIndexOf(']')).split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      else meta[key] = v.replace(/^['"]|['"]$/g, '');
    } else if (key && /^\s*-\s+/.test(line)) { if (!Array.isArray(meta[key])) meta[key] = meta[key] ? [meta[key]] : []; meta[key].push(line.replace(/^\s*-\s+/, '').trim()); }
  }
  return { meta, body: text.slice(m[0].length) };
}
const tagList = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,;]/)).map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean).slice(0, 30);

function splitByHeading(md, level) {
  const lines = md.split('\n'), re = new RegExp(`^#{${level}}\\s+(.+?)\\s*#*\\s*$`);
  const out = []; let cur = { title: null, lines: [] }, fence = false;
  for (const line of lines) {
    if (/^(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && line.match(re);
    if (m) { out.push(cur); cur = { title: m[1].trim(), lines: [] }; } else cur.lines.push(line);
  }
  out.push(cur);
  return out.map((s) => ({ title: s.title, markdown: clean(s.lines.join('\n')) }));
}

/** One piece of Markdown/plain text -> items. split: 'none' (one item) | 'h1' | 'h2' | 'h3'. */
export function parseText(text, { name = 'Untitled', folder = '', split = 'none', source = name } = {}) {
  const { meta, body } = frontMatter(clean(text));
  const fileTitle = meta.title || baseName(name);
  const common = { type: guessType(meta.type, folder, meta.category), category: meta.category || (folder ? folder.split('/').pop() : '') || '', tags: tagList(meta.tags ?? meta.tag), source };
  if (split === 'h1h2' || split === 'h2h3') {
    const chapters = parseText(text, { name, folder, source, split: split.slice(0, 2) });
    return chapters.flatMap((chapter) => {
      const [opening, ...scenes] = splitByHeading(chapter.markdown, Number(split[3]));
      return [{ ...chapter, markdown: opening.markdown }, ...scenes.map((part) => ({ ...chapter, ...part, scene: true }))];
    });
  }
  const level = { h1: 1, h2: 2, h3: 3 }[split];
  if (!level) {
    let md = body, title = fileTitle;
    const h1 = md.match(/^#\s+(.+?)\s*#*\s*(\n|$)/);
    if (h1 && !meta.title) { title = h1[1].trim(); md = md.slice(h1[0].length); }
    else if (h1 && h1[1].trim().toLowerCase() === String(meta.title).toLowerCase()) md = md.slice(h1[0].length);
    return [{ title, markdown: clean(md), ...common }];
  }
  const parts = splitByHeading(body, level);
  const items = [];
  parts.forEach((p, i) => {
    if (p.title == null) { if (p.markdown.length > 0 && parts.length > 1) items.push({ title: `${fileTitle} (introduction)`, markdown: p.markdown, ...common }); else if (parts.length === 1) items.push({ title: fileTitle, markdown: p.markdown, ...common }); return; }
    items.push({ title: p.title, markdown: p.markdown, ...common, type: guessType(meta.type, p.title) || guessType(meta.type, folder) });
  });
  return items;
}

// ---------- tables (CSV / TSV / JSON) ----------
export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row);
  if (!rows.length) return { columns: [], rows: [] };
  const columns = rows[0].map((c, i) => c.trim() || `Column ${i + 1}`);
  return { columns, rows: rows.slice(1).map((r) => Object.fromEntries(columns.map((c, i) => [c, (r[i] ?? '').trim()]))) };
}
export function parseJsonTable(text) {
  let data; try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw badRequest('That file is not valid JSON'); }
  if (!Array.isArray(data)) { const k = Object.keys(data || {}).find((x) => Array.isArray(data[x]) && data[x].length && typeof data[x][0] === 'object'); data = k ? data[k] : null; }
  if (!Array.isArray(data) || !data.every((r) => r && typeof r === 'object' && !Array.isArray(r))) throw badRequest('Expected a list of objects, like [{"name": "…", "description": "…"}]');
  const columns = [...new Set(data.flatMap((r) => Object.keys(r)))];
  const flat = (v) => (v == null ? '' : Array.isArray(v) ? v.map(flat).join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return { columns, rows: data.map((r) => Object.fromEntries(columns.map((c) => [c, flat(r[c])]))) };
}
const pickCol = (cols, re) => cols.find((c) => re.test(c)) || null;
export function autoMapping(columns) {
  const title = pickCol(columns, /^(title|name|entry|heading)$/i) || pickCol(columns, /(title|name)/i) || columns[0] || null;
  const type = pickCol(columns, /^(type|entry ?type|kind)$/i), category = pickCol(columns, /^(category|folder|group)$/i), tags = pickCol(columns, /^(tags?|keywords?|labels?)$/i);
  const body = pickCol(columns, /^(body|description|content|text|notes?|summary|details?|markdown)$/i);
  return { title, type, category, tags, body: body ? [body] : columns.filter((c) => ![title, type, category, tags].includes(c)) };
}
export function tableToItems({ columns, rows }, mapping, source) {
  const m = { ...autoMapping(columns), ...(mapping || {}) };
  if (!m.title || !columns.includes(m.title)) throw badRequest('Choose which column holds the title');
  const bodyCols = (m.body || []).filter((c) => columns.includes(c));
  return rows.map((r) => {
    const parts = bodyCols.map((c) => (r[c] ? (bodyCols.length === 1 ? r[c] : `**${c}:** ${r[c]}`) : '')).filter(Boolean);
    return { title: r[m.title] || '', markdown: clean(bodyCols.length === 1 ? parts.join('') : parts.join('\n\n')), type: guessType(m.type && r[m.type], m.category && r[m.category]), category: (m.category && r[m.category]) || '', tags: m.tags ? tagList(r[m.tags]) : [], source };
  }).filter((it) => it.title.trim());
}

// ---------- HTML ----------
export function htmlToMarkdown(html) {
  let s = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head|svg|noscript)[\s\S]*?<\/\1>/gi, '');
  const body = s.match(/<body[^>]*>([\s\S]*)<\/body>/i); if (body) s = body[1];
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${'#'.repeat(+n)} ${t.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**').replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<a\b[^>]*href=["'](https?:[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/(ul|ol)>/gi, '\n\n').replace(/<br\s*\/?>/gi, '\n').replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
    .replace(/<blockquote\b[^>]*>/gi, '\n\n> ').replace(/<\/(p|div|section|article|tr|blockquote|table)>/gi, '\n\n').replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '');
  return clean(decodeEntities(s).replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n'));
}

// ---------- Word (.docx) ----------
export function docxToMarkdown(buffer) {
  const tmp = path.join(os.tmpdir(), `mythos-import-${process.pid}-${Date.now()}.zip`);
  let entries;
  try { fs.writeFileSync(tmp, buffer); entries = readZip(tmp); } finally { fs.rmSync(tmp, { force: true }); }
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) throw badRequest('That does not look like a Word (.docx) document');
  const xml = doc.read().toString('utf8');
  const textOf = (p) => {
    let out = '';
    for (const m of p.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>|<w:hyperlink\b[^>]*>|<\/w:hyperlink>/g)) {
      if (!m[1]) continue;
      const r = m[1], b = /<w:b(\s[^>]*)?\/>/.test(r) && !/<w:b w:val="(0|false)"/.test(r), i = /<w:i(\s[^>]*)?\/>/.test(r) && !/<w:i w:val="(0|false)"/.test(r);
      let t = '';
      for (const x of r.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g)) t += x[1] != null ? x[1] : x[0].startsWith('<w:tab') ? '\t' : '\n';
      t = decodeEntities(t); if (!t.trim()) { out += t; continue; }
      const lead = t.match(/^\s*/)[0], trail = t.match(/\s*$/)[0], core = t.trim();
      out += lead + (b && i ? `***${core}***` : b ? `**${core}**` : i ? `*${core}*` : core) + trail;
    }
    return out;
  };
  const blocks = [];
  const bodyXml = xml.match(/<w:body>([\s\S]*)<\/w:body>/)?.[1] || xml;
  for (const m of bodyXml.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>|<w:p\b[^>]*>([\s\S]*?)<\/w:p>|<w:p\b[^>]*\/>/g)) {
    if (m[1] != null) {
      const rows = [...m[1].matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)].map((tr) => [...tr[0].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((tc) => [...tc[1].matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map((p) => textOf(p[1]).trim()).filter(Boolean).join(' ').replace(/\|/g, '\\|')));
      if (rows.length) { blocks.push(`| ${rows[0].join(' | ')} |\n|${rows[0].map(() => ' --- ').join('|')}|\n${rows.slice(1).map((r) => `| ${r.join(' | ')} |`).join('\n')}`); }
      continue;
    }
    const p = m[2]; if (p == null) { blocks.push(''); continue; }
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] || '';
    const text = textOf(p).replace(/\n+$/g, '');
    if (!text.trim()) { blocks.push(''); continue; }
    const hm = style.match(/^Heading\s?(\d)$/i);
    if (/^Title$/i.test(style)) blocks.push(`# ${text.trim()}`);
    else if (hm) blocks.push(`${'#'.repeat(Math.min(6, +hm[1]))} ${text.replace(/\*+/g, '').trim()}`);
    else if (/<w:numPr>/.test(p) || /^List/i.test(style)) { const lvl = +(p.match(/<w:ilvl w:val="(\d+)"/)?.[1] || 0); blocks.push(`${'  '.repeat(lvl)}- ${text.trim()}`); }
    else if (/^(Quote|IntenseQuote)$/i.test(style)) blocks.push(`> ${text.trim()}`);
    else blocks.push(text.trim());
  }
  // consecutive list items stay together, everything else is separated by a blank line
  let md = '';
  blocks.forEach((b, i) => { if (!b) return; const prevList = /^\s*- /.test(blocks[i - 1] || ''), isList = /^\s*- /.test(b); md += (md ? (prevList && isList ? '\n' : '\n\n') : '') + b; });
  return clean(md);
}

// ---------- dispatcher ----------
/**
 * file: { name, buffer } or { name, text }. opts: { split, mapping, folder }.
 * Returns { items, table: { columns, mapping } | null, notes: [] }.
 */
export function parseSource(file, opts = {}, depth = 0) {
  const e = ext(file.name), name = file.name, notes = [];
  const text = () => (file.text != null ? file.text : file.buffer.toString('utf8'));
  const source = opts.folder ? `${opts.folder}/${path.basename(name)}` : path.basename(name);
  if (file.text != null && !e) return { items: parseText(file.text, { name: opts.title || 'Pasted text', split: opts.split, source: 'Pasted text' }), table: null, notes };
  switch (e) {
    case 'md': case 'markdown': case 'txt': case 'text': case '':
      return { items: parseText(text(), { name, folder: opts.folder || '', split: opts.split, source }), table: null, notes };
    case 'html': case 'htm':
      return { items: parseText(htmlToMarkdown(text()), { name, folder: opts.folder || '', split: opts.split, source }), table: null, notes };
    case 'docx':
      return { items: parseText(docxToMarkdown(file.buffer), { name, folder: opts.folder || '', split: opts.split, source }), table: null, notes };
    case 'csv': case 'tsv': case 'json': {
      const t = e === 'json' ? parseJsonTable(text()) : parseCsv(text());
      const mapping = { ...autoMapping(t.columns), ...(opts.mapping || {}) };
      return { items: tableToItems(t, mapping, source), table: { columns: t.columns, mapping, rowCount: t.rows.length }, notes };
    }
    case 'zip': {
      if (depth) throw badRequest('Zip files inside zip files are not supported');
      const tmp = path.join(os.tmpdir(), `mythos-import-${process.pid}-${Date.now()}.zip`);
      let entries; try { fs.writeFileSync(tmp, file.buffer); entries = readZip(tmp); } finally { fs.rmSync(tmp, { force: true }); }
      const items = []; let skipped = 0;
      for (const en of entries) {
        const n = en.name.replaceAll('\\', '/');
        if (n.endsWith('/') || n.split('/').some((p) => p.startsWith('.') || p === '__MACOSX') || !SUPPORTED.includes(ext(n)) || ext(n) === 'zip') { if (!n.endsWith('/')) skipped++; continue; }
        const folder = path.posix.dirname(n) === '.' ? '' : path.posix.dirname(n);
        try { items.push(...parseSource({ name: path.posix.basename(n), buffer: en.read() }, { ...opts, folder }, 1).items); } catch (err) { notes.push(`${n}: ${err.message}`); }
        if (items.length > MAX_ITEMS) throw badRequest(`That archive has more than ${MAX_ITEMS} items`);
      }
      if (skipped) notes.push(`${skipped} file(s) of other types (images, PDFs…) were skipped`);
      return { items, table: null, notes };
    }
    default: throw badRequest(`“.${e}” files can’t be imported. Supported: ${SUPPORTED.join(', ')}. For a PDF, copy the text and use “Paste text”.`);
  }
}
