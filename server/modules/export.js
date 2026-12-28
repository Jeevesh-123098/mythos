import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { badRequest, notFound } from '../core/errors.js';
import { HttpError } from '../core/errors.js';
import { stripInternalLinks, mdToHtml, esc } from '../infrastructure/mdRender.js';
import { buildDocx, readAssetFile } from '../infrastructure/docx.js';
import { htmlToPdf } from '../infrastructure/pdf.js';

export const name = 'export';

/** Ordered parts of a story: acts/chapters (level 1) with their scenes (level 2). */
export function storyParts(db, sid, chapterIds) {
  const all = db.all('SELECT * FROM StoryChapters WHERE StoryId = ? ORDER BY SortOrder, CreatedAt', sid);
  const want = Array.isArray(chapterIds) && chapterIds.length ? new Set(chapterIds) : null;
  if (all.length === 1 && (!want || want.has(all[0].ChapterId)) && requireStory(db, sid).StoryType === 'story') return [{ md: all[0].MarkdownCache }];
  const parts = [];
  for (const top of all.filter((c) => !c.ParentChapterId)) {
    const scenes = all.filter((c) => c.ParentChapterId === top.ChapterId);
    const topWanted = !want || want.has(top.ChapterId);
    const sceneWanted = scenes.filter((s) => !want || want.has(s.ChapterId));
    if (!topWanted && !sceneWanted.length) continue;
    // an act whose own text is not selected still gets its heading when a scene is selected
    parts.push({ heading: { level: 1, text: top.Title }, md: topWanted ? top.MarkdownCache : '' });
    for (const s of sceneWanted) parts.push({ heading: { level: 2, text: s.Title }, md: s.MarkdownCache });
  }
  return parts;
}
const slug = (s) => String(s || 'story').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().replace(/\s+/g, ' ').slice(0, 80) || 'story';
const tmpFile = (ext) => { const f = path.join(os.tmpdir(), `mythos-export-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`); setTimeout(() => fs.rm(f, { force: true }, () => {}), 5 * 60 * 1000).unref(); return f; };

function requireStory(db, id) { const s = db.get('SELECT * FROM Stories WHERE StoryId = ?', id); if (!s) throw notFound('Story'); return s; }

export function storyMarkdown(story, parts, { titlePage = true, synopsis = false } = {}) {
  const out = [];
  if (titlePage) { out.push(`# ${story.Title}`); if (story.Author) out.push(`*by ${story.Author}*`); }
  if (synopsis && story.Synopsis) out.push(`> ${story.Synopsis}`);
  for (const p of parts) { if (p.heading) out.push(`${'#'.repeat(p.heading.level + 1)} ${p.heading.text}`); if (p.md?.trim()) out.push(stripInternalLinks(p.md).trim()); }
  return `${out.join('\n\n')}\n`;
}

export function storyHtml(world, story, parts, { titlePage = true, synopsis = false, withPrintButton = false } = {}) {
  const script = story.StoryType === 'script';
  const assetUrl = (id) => { const r = world.db.get('SELECT RelativePath, MimeType FROM Assets WHERE AssetId = ?', id); if (!r || !/^image\/(png|jpe?g|gif|webp)$/.test(r.MimeType)) return null; return withPrintButton ? `/api/worlds/${world.id}/assets/${id}/file` : `data:${r.MimeType};base64,${(readAssetFile(world, id) || Buffer.alloc(0)).toString('base64')}`; };
  const body = parts.map((p) => !p.heading ? mdToHtml(p.md, { assetUrl, shift: 0, hrAsBreak: true }) : `<section class="${p.heading.level === 1 ? 'chapter' : 'scene'}"><h${p.heading.level === 1 ? 1 : 2}>${esc(p.heading.text)}</h${p.heading.level === 1 ? 1 : 2}>\n${mdToHtml(p.md || '', { assetUrl, shift: 1, hrAsBreak: true })}</section>`).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(story.Title)}</title><style>
@page { size: A4; margin: 22mm 20mm; }
body { font-family: ${script ? "'Courier New', monospace" : "Georgia, 'Times New Roman', serif"}; font-size: ${script ? '12pt' : '11.5pt'}; line-height: ${script ? 1.25 : 1.55}; color: #111; max-width: 42em; margin: 0 auto; padding: 1em; }
h1 { font-size: 22pt; page-break-before: always; margin: 0 0 .6em; } section.chapter:first-of-type h1 { page-break-before: auto; } h2 { font-size: 15pt; margin: 1.4em 0 .5em; } h3 { font-size: 12.5pt; ${script ? 'text-transform: uppercase;' : ''} } h1,h2,h3 { page-break-after: avoid; }
p { margin: 0 0 .7em; text-align: ${script ? 'left' : 'justify'}; orphans: 3; widows: 3; } blockquote { margin: .8em 2em; font-style: italic; } .scenebreak { text-align: center; margin: 1.2em 0; }
img { max-width: 100%; height: auto; } table { border-collapse: collapse; margin: 1em 0; } td, th { border: 1px solid #999; padding: 3px 8px; } pre { white-space: pre-wrap; font-size: 10pt; }
.title { text-align: center; margin: 25vh 0 0; page-break-after: always; } .title h1 { font-size: 34pt; page-break-before: auto; } .title .by { font-style: italic; font-size: 15pt; } .title .syn { margin: 2em auto 0; max-width: 28em; text-align: center; }
.bar { position: sticky; top: 0; background: #fff8e8; border-bottom: 1px solid #c9b88f; padding: 8px; margin: -1em -1em 1em; font-family: sans-serif; } @media print { .bar { display: none; } }
</style></head><body>${withPrintButton ? '<div class="bar"><button id="pb">🖨 Print / Save as PDF</button> <span>Choose “Save as PDF” as the printer.</span></div><script src="/js/print.js"></script>' : ''}
${titlePage ? `<div class="title"><h1>${esc(story.Title)}</h1>${story.Author ? `<p class="by">by ${esc(story.Author)}</p>` : ''}${synopsis && story.Synopsis ? `<p class="syn">${esc(story.Synopsis)}</p>` : ''}</div>` : ''}
${body}</body></html>`;
}

export function register(router) {
  const base = '/api/worlds/:wid';
  router.post(`${base}/stories/:sid/export`, async (ctx) => {
    const { db, world } = ctx, story = requireStory(db, ctx.params.sid), b = ctx.body || {};
    const fmt = b.format; if (!['md', 'docx', 'pdf'].includes(fmt)) throw badRequest('Choose Markdown, Word or PDF');
    const parts = storyParts(db, story.StoryId, b.chapterIds), opts = { titlePage: b.includeTitlePage !== false, synopsis: !!b.includeSynopsis };
    if (!parts.length) throw badRequest('Nothing to export: pick at least one chapter.');
    const base_ = slug(story.Title);
    if (fmt === 'md') { const f = tmpFile('.md'); fs.writeFileSync(f, storyMarkdown(story, parts, opts)); return { __file: f, type: 'text/markdown; charset=utf-8', download: `${base_}.md` }; }
    if (fmt === 'docx') {
      const f = tmpFile('.docx');
      buildDocx(f, { title: story.Title, author: story.Author, synopsis: opts.synopsis ? story.Synopsis : '', parts: parts.map((p) => ({ ...p, md: stripInternalLinks(p.md) })), script: story.StoryType === 'script', titlePage: opts.titlePage, loadAsset: (id) => readAssetFile(world, id) });
      return { __file: f, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', download: `${base_}.docx` };
    }
    const f = tmpFile('.pdf');
    try { await htmlToPdf(storyHtml(world, story, parts, opts), f); } catch (e) { if (e.code === 'NO_BROWSER') throw new HttpError(422, 'NO_BROWSER', e.message); throw e; }
    return { __file: f, type: 'application/pdf', download: `${base_}.pdf` };
  });
  // Printable page for browsers without a headless engine ("Print → Save as PDF")
  router.get(`${base}/stories/:sid/print`, (ctx) => {
    const story = requireStory(ctx.db, ctx.params.sid);
    const ids = String(ctx.query.chapterIds || '').split(',').filter(Boolean);
    const html = storyHtml(ctx.world, story, storyParts(ctx.db, story.StoryId, ids), { titlePage: ctx.query.titlePage !== '0', synopsis: ctx.query.synopsis === '1', withPrintButton: true });
    return { __html: html };
  });
}
