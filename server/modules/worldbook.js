import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { badRequest, HttpError } from '../core/errors.js';
import { stripInternalLinks, mdToHtml, esc } from '../infrastructure/mdRender.js';
import { buildDocx, readAssetFile } from '../infrastructure/docx.js';
import { htmlToPdf } from '../infrastructure/pdf.js';
import { loadFull } from './entries.js';

export const name = 'worldbook';

const GROUP_ORDER = ['characters', 'places', 'organizations', 'events', 'other'];
const slug = (s) => String(s || 'World Book').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().replace(/\s+/g, ' ').slice(0, 80) || 'World Book';
const tmpFile = (ext) => { const f = path.join(os.tmpdir(), `mythos-book-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`); setTimeout(() => fs.rm(f, { force: true }, () => {}), 5 * 60 * 1000).unref(); return f; };
const LINK_ID = /\[\[([^\]|]*)\|([0-9a-f-]{36})\]\]/gi;

/** Entries eligible for the book (never Inbox notes), in book order. */
function eligible(db, { includeArchived = false } = {}) {
  const rows = db.all(`SELECT e.EntryId id, e.Title title, e.EntryType type, e.Status status, t.Label typeLabel, t.PluralLabel plural, t.Icon icon, t.NavGroup grp, t.SortOrder tsort
    FROM Entries e JOIN EntryTypes t ON t.TypeKey = e.EntryType WHERE e.EntryType <> 'note' ${includeArchived ? '' : "AND e.Status = 'active'"}`);
  const gi = (g) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? 99 : i; };
  return rows.sort((a, b) => gi(a.grp) - gi(b.grp) || a.tsort - b.tsort || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
}

function factValue(db, f) {
  const v = f.value;
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return null;
  switch (f.type) {
    case 'boolean': return v ? 'Yes' : null;
    case 'multiselect': return v.join(', ');
    case 'date': return v.display || null;
    case 'entryref': return db.get('SELECT Title FROM Entries WHERE EntryId = ?', String(v))?.Title ?? null;
    case 'imageref': return null;
    default: return String(v);
  }
}

/** Gather everything for the book as plain data; the three renderers below only format it. */
export function collectBook(ctx, b = {}) {
  const { db, world } = ctx;
  const all = eligible(db, { includeArchived: !!b.includeArchived });
  const idSet = Array.isArray(b.entryIds) && b.entryIds.length ? new Set(b.entryIds) : null;
  const typeSet = Array.isArray(b.types) && b.types.length ? new Set(b.types) : null;
  const chosen = all.filter((e) => (idSet ? idSet.has(e.id) : typeSet ? typeSet.has(e.type) : true));
  if (!chosen.length) throw badRequest('Nothing to put in the book: pick at least one entry.');
  const inBook = new Set(chosen.map((e) => e.id));
  const meta = db.get('SELECT Name, Description FROM WorldMetadata');
  const items = chosen.map((e) => {
    const full = loadFull(db, e.id), en = full.entry;
    const facts = [];
    if (b.facts !== false) {
      facts.push(['Type', e.typeLabel]);
      if (en.categoryName) facts.push(['Category', en.categoryName]);
      for (const f of full.fields) { const v = factValue(db, f); if (v) facts.push([f.name, v]); }
      if (full.tags.length) facts.push(['Tags', full.tags.map((t) => t.name).join(', ')]);
    }
    const rels = [];
    if (b.relationships) {
      const rows = db.all(`SELECT r.SourceEntryId s, r.TargetEntryId t, r.Description d, rt.Name n, rt.InverseName inv, rt.IsSymmetric sym FROM Relationships r JOIN RelationshipTypes rt ON rt.RelationshipTypeId = r.RelationshipTypeId WHERE r.SourceEntryId = ? OR r.TargetEntryId = ?`, e.id, e.id);
      for (const r of rows) {
        const out = r.s === e.id, other = db.get('SELECT EntryId id, Title title, Status status FROM Entries WHERE EntryId = ?', out ? r.t : r.s);
        if (!other || (other.status !== 'active' && !b.includeArchived)) continue;
        rels.push({ label: out || r.sym ? r.n : r.inv, id: other.id, title: other.title, note: r.d || '' });
      }
      rels.sort((x, y) => x.label.localeCompare(y.label) || x.title.localeCompare(y.title));
    }
    return { ...e, subtitle: en.subtitle || '', facts, rels, cover: b.images !== false && en.coverAssetId ? en.coverAssetId : null, md: full.document.markdown || '' };
  });
  // groups
  const groups = [];
  if (b.order === 'alpha') {
    const sorted = [...items].sort((x, y) => x.title.localeCompare(y.title, undefined, { sensitivity: 'base' }));
    for (const it of sorted) { const k = (it.title.trim()[0] || '#').toUpperCase(); const key = /\p{L}/u.test(k) ? k : '#'; let g = groups.find((x) => x.label === key); if (!g) groups.push(g = { label: key, items: [] }); g.items.push(it); }
  } else {
    for (const it of items) { let g = groups.find((x) => x.key === it.type); if (!g) groups.push(g = { key: it.type, label: it.plural, items: [] }); g.items.push(it); }
  }
  return {
    title: String(b.title || '').trim() || meta?.Name || 'World Book', subtitle: String(b.subtitle || '').trim(), description: b.description === false ? '' : (meta?.Description || ''),
    groups, inBook, world, count: items.length, opts: { titlePage: b.titlePage !== false, toc: b.toc !== false, relationships: !!b.relationships },
  };
}

const plainMd = (md) => stripInternalLinks(md);

/** Markdown for one entry's body (used for .md and .docx). */
function entryMd(it, { relationships }) {
  const out = [];
  if (it.cover) out.push(`![${it.title}](asset:${it.cover})`);
  if (it.subtitle) out.push(`*${it.subtitle}*`);
  if (it.facts.length) out.push(it.facts.map(([k, v]) => `- **${k}:** ${v}`).join('\n'));
  if (relationships && it.rels.length) out.push(`**Relationships**\n\n${it.rels.map((r) => `- ${r.label}: ${r.title}${r.note ? ` (${r.note})` : ''}`).join('\n')}`);
  if (it.md.trim()) out.push(plainMd(it.md).trim());
  return out.join('\n\n');
}
export const bookParts = (book) => book.groups.flatMap((g) => [{ heading: { level: 1, text: g.label }, md: '' }, ...g.items.map((it) => ({ heading: { level: 2, text: it.title }, md: entryMd(it, book.opts) }))]);

export function bookMarkdown(book) {
  const out = [];
  if (book.opts.titlePage) { out.push(`# ${book.title}`); if (book.subtitle) out.push(`*${book.subtitle}*`); if (book.description) out.push(`> ${book.description}`); }
  if (book.opts.toc) out.push(`## Contents\n\n${book.groups.map((g) => `- **${g.label}**\n${g.items.map((it) => `  - ${it.title}`).join('\n')}`).join('\n')}`);
  for (const p of bookParts(book)) { out.push(`${'#'.repeat(p.heading.level + 1)} ${p.heading.text}`); if (p.md.trim()) out.push(p.md.replace(/^(#{1,6}) /gm, (m, h) => `${'#'.repeat(Math.min(6, h.length + 2))} `)); }
  return `${out.join('\n\n')}\n`;
}

export function bookHtml(book, { withPrintButton = false } = {}) {
  const world = book.world;
  const assetUrl = (id) => { const r = world.db.get('SELECT RelativePath, MimeType FROM Assets WHERE AssetId = ?', id); if (!r || !/^image\/(png|jpe?g|gif|webp)$/.test(r.MimeType)) return null; return withPrintButton ? `/api/worlds/${world.id}/assets/${id}/file` : `data:${r.MimeType};base64,${(readAssetFile(world, id) || Buffer.alloc(0)).toString('base64')}`; };
  const anchored = (md) => String(md || '').replace(LINK_ID, (m, t, id) => (book.inBook.has(id.toLowerCase()) || book.inBook.has(id) ? `[${t}](#e-${id.toLowerCase()})` : t));
  const idOf = (it) => `e-${it.id.toLowerCase()}`;
  const toc = book.opts.toc ? `<nav class="toc"><h1>Contents</h1>${book.groups.map((g) => `<h3>${esc(g.label)}</h3><ul>${g.items.map((it) => `<li><a href="#${idOf(it)}">${esc(it.title)}</a></li>`).join('')}</ul>`).join('')}</nav>` : '';
  const body = book.groups.map((g) => `<section class="group"><h1>${esc(g.label)}</h1>${g.items.map((it) => {
    const img = it.cover ? assetUrl(it.cover) : null;
    return `<article class="entry" id="${idOf(it)}"><h2>${esc(it.title)}</h2>${it.subtitle ? `<p class="sub">${esc(it.subtitle)}</p>` : ''}${img ? `<img class="cover" src="${esc(img)}" alt="">` : ''}`
      + `${it.facts.length ? `<table class="facts">${it.facts.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>` : ''}`
      + `<div class="text">${mdToHtml(anchored(it.md), { assetUrl, shift: 2 })}</div>`
      + `${book.opts.relationships && it.rels.length ? `<h3>Relationships</h3><ul class="rels">${it.rels.map((r) => `<li>${esc(r.label)}: ${book.inBook.has(r.id) ? `<a href="#e-${r.id.toLowerCase()}">${esc(r.title)}</a>` : esc(r.title)}${r.note ? ` <span class="muted">(${esc(r.note)})</span>` : ''}</li>`).join('')}</ul>` : ''}</article>`;
  }).join('')}</section>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(book.title)}</title><style>
@page { size: A4; margin: 22mm 20mm 24mm; @bottom-center { content: counter(page); font: 10pt Georgia, serif; color: #666; } }
body { font-family: Georgia, 'Times New Roman', serif; font-size: 11pt; line-height: 1.5; color: #111; max-width: 44em; margin: 0 auto; padding: 1em; }
h1 { font-size: 26pt; margin: 0 0 .6em; } .group > h1 { page-break-before: always; border-bottom: 2px solid #8a6d2f; padding-bottom: .2em; }
h2 { font-size: 18pt; margin: 1.6em 0 .2em; break-after: avoid; } h3 { font-size: 13pt; margin: 1.1em 0 .3em; break-after: avoid; } h4 { font-size: 11.5pt; margin: 1em 0 .2em; } h5, h6 { font-size: 11pt; }
p { margin: 0 0 .7em; text-align: justify; orphans: 3; widows: 3; } .sub { font-style: italic; color: #444; margin-top: 0; } blockquote { margin: .8em 2em; font-style: italic; }
img { max-width: 100%; height: auto; } .cover { display: block; max-height: 9cm; margin: .5em auto 1em; }
table { border-collapse: collapse; margin: 1em 0; } td, th { border: 1px solid #aaa; padding: 3px 8px; } pre { white-space: pre-wrap; font-size: 10pt; }
.facts { width: 100%; font-size: 10pt; background: #f6f1e4; break-inside: avoid; } .facts th { width: 28%; text-align: left; font-weight: 600; } .rels { margin-top: 0; } .muted { color: #666; }
.title { text-align: center; margin: 25vh 0 0; page-break-after: always; } .title h1 { font-size: 38pt; } .title .by { font-style: italic; font-size: 15pt; } .title .syn { margin: 2em auto 0; max-width: 28em; font-style: italic; }
.toc { page-break-after: always; } .toc h3 { margin-bottom: .2em; } .toc ul { list-style: none; padding-left: 1em; margin: 0; columns: 2; } .toc a { color: inherit; text-decoration: none; } a { color: #1f3a68; }
.bar { position: sticky; top: 0; background: #fff8e8; border-bottom: 1px solid #c9b88f; padding: 8px; margin: -1em -1em 1em; font-family: sans-serif; } @media print { .bar { display: none; } }
</style></head><body>${withPrintButton ? '<div class="bar"><button id="pb">🖨 Print / Save as PDF</button> <span>Choose “Save as PDF” as the printer.</span></div><script src="/js/print.js"></script>' : ''}
${book.opts.titlePage ? `<div class="title"><h1>${esc(book.title)}</h1>${book.subtitle ? `<p class="by">${esc(book.subtitle)}</p>` : ''}${book.description ? `<p class="syn">${esc(book.description)}</p>` : ''}</div>` : ''}
${toc}${body}</body></html>`;
}

const optsFrom = (b) => ({ ...b, entryIds: b.entryIds, types: b.types });
export function register(router) {
  const base = '/api/worlds/:wid';
  // Everything that can go in the book, for the picker.
  router.get(`${base}/world-book/entries`, (ctx) => {
    const items = eligible(ctx.db, { includeArchived: ctx.query.archived === '1' });
    const types = []; for (const e of items) { let t = types.find((x) => x.key === e.type); if (!t) types.push(t = { key: e.type, label: e.plural, icon: e.icon, count: 0 }); t.count++; }
    return { items: items.map((e) => ({ id: e.id, title: e.title, type: e.type, icon: e.icon, archived: e.status !== 'active' })), types, worldName: ctx.db.get('SELECT Name FROM WorldMetadata')?.Name || '' };
  });
  router.post(`${base}/world-book/export`, async (ctx) => {
    const b = ctx.body || {}, fmt = b.format;
    if (!['md', 'docx', 'pdf'].includes(fmt)) throw badRequest('Choose Markdown, Word or PDF');
    const book = collectBook(ctx, optsFrom(b)), name_ = slug(book.title);
    if (fmt === 'md') { const f = tmpFile('.md'); fs.writeFileSync(f, bookMarkdown(book)); return { __file: f, type: 'text/markdown; charset=utf-8', download: `${name_}.md` }; }
    if (fmt === 'docx') {
      const f = tmpFile('.docx');
      buildDocx(f, { title: book.title, author: book.subtitle, synopsis: book.description, parts: bookParts(book), titlePage: book.opts.titlePage, headingShift: 1,
        toc: book.opts.toc ? book.groups.flatMap((g) => [{ level: 1, text: g.label }, ...g.items.map((it) => ({ level: 2, text: it.title }))]) : null, loadAsset: (id) => readAssetFile(ctx.world, id) });
      return { __file: f, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', download: `${name_}.docx` };
    }
    const f = tmpFile('.pdf');
    try { await htmlToPdf(bookHtml(book), f, { timeoutMs: 180000 }); } catch (e) { if (e.code === 'NO_BROWSER') throw new HttpError(422, 'NO_BROWSER', e.message); throw e; }
    return { __file: f, type: 'application/pdf', download: `${name_}.pdf` };
  });
  // Printable page for computers without Edge/Chrome in headless mode ("Print → Save as PDF")
  router.get(`${base}/world-book/print`, (ctx) => {
    const q = ctx.query, csv = (k) => String(q[k] || '').split(',').filter(Boolean);
    const book = collectBook(ctx, { types: csv('types'), entryIds: csv('ids'), title: q.title, subtitle: q.subtitle, order: q.order, titlePage: q.titlePage !== '0', toc: q.toc !== '0', facts: q.facts !== '0', relationships: q.relationships === '1', images: q.images !== '0', includeArchived: q.archived === '1' });
    return { __html: bookHtml(book, { withPrintButton: true }) };
  });
}
