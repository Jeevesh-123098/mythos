import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { badRequest } from '../core/errors.js';
import { ZipWriter } from '../core/zip.js';
import { esc, mdToHtml, stripInternalLinks, plainText, blocks } from '../infrastructure/mdRender.js';
import { readAssetFile } from '../infrastructure/docx.js';
import { loadFull } from './entries.js';
import { storyParts } from './export.js';

export const name = 'site';
const slug = (s) => String(s || 'entry').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s_]+/g, '-').slice(0, 60) || 'entry';
const IMG = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const LINK_RE = /\[\[([^\]|]*)\|([0-9a-f-]{36})\]\]/gi;

const CSS = `:root{--bg:#f6efe0;--fg:#2b2118;--muted:#7b6a55;--card:#fffaf0;--line:#d8c9a8;--accent:#8a5a14}
@media(prefers-color-scheme:dark){:root{--bg:#1d1812;--fg:#eadfca;--muted:#a59879;--card:#27201a;--line:#4a3e2e;--accent:#e0b062}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:17px/1.65 Georgia,'Times New Roman',serif}
header.site{padding:14px 20px;border-bottom:1px solid var(--line);display:flex;gap:16px;align-items:center;flex-wrap:wrap}header.site a{color:var(--fg);text-decoration:none;font-weight:700;font-size:1.2em}
header.site input{flex:1;min-width:180px;max-width:360px;padding:7px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);font:inherit;font-size:.9em}
main{max-width:46rem;margin:0 auto;padding:22px 20px 60px}h1{margin:.2em 0 0}.sub{color:var(--muted);font-style:italic;margin:0 0 1em}.type{color:var(--muted);font-size:.85em;text-transform:uppercase;letter-spacing:.06em}
a{color:var(--accent)}img{max-width:100%;height:auto;border-radius:6px}.cover{width:100%;max-height:360px;object-fit:cover}
table{border-collapse:collapse}td,th{border:1px solid var(--line);padding:4px 10px}blockquote{border-left:3px solid var(--line);margin-left:0;padding-left:14px;color:var(--muted)}pre{white-space:pre-wrap;background:var(--card);padding:10px;border-radius:6px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin:16px 0}.card h2{margin:.1em 0 .4em;font-size:1.05em}.tags span{display:inline-block;border:1px solid var(--line);border-radius:12px;padding:0 10px;margin:0 6px 6px 0;font-size:.85em}
ul.idx{list-style:none;padding:0;columns:2 14rem}ul.idx li{margin:2px 0}#results a{display:block;padding:6px 0;border-bottom:1px solid var(--line);text-decoration:none}#results small{color:var(--muted);display:block}
dl.f dt{font-weight:700;margin-top:.5em}dl.f dd{margin:0}@media print{header.site{display:none}}`;

const SEARCH_JS = `(function(){var d=window.SEARCH_DATA||[],q=document.getElementById('q'),r=document.getElementById('results'),c=document.getElementById('content');if(!q)return;
q.addEventListener('input',function(){var t=q.value.trim().toLowerCase();r.textContent='';if(!t){r.hidden=true;if(c)c.hidden=false;return}
var hits=d.filter(function(e){return e.t.toLowerCase().indexOf(t)>=0||e.x.toLowerCase().indexOf(t)>=0}).slice(0,50);r.hidden=false;if(c)c.hidden=true;
if(!hits.length){r.textContent='No matches.';return}
hits.forEach(function(e){var a=document.createElement('a');a.href=window.SITE_ROOT+e.u;var s=document.createElement('strong');s.textContent=e.t;var m=document.createElement('small');var i=e.x.toLowerCase().indexOf(t);m.textContent=e.k+(i>=0?' — …'+e.x.slice(Math.max(0,i-40),i+80)+'…':'');a.appendChild(s);a.appendChild(m);r.appendChild(a)})})})();`;

export function selectEntries(db, { entryTypes, includeArchived }) {
  const where = [], p = [];
  if (!includeArchived) where.push("e.Status = 'active'");
  if (Array.isArray(entryTypes) && entryTypes.length) { where.push(`e.EntryType IN (${entryTypes.map(() => '?').join(',')})`); p.push(...entryTypes); }
  return db.all(`SELECT e.EntryId AS id, e.Title AS title, e.EntryType AS type, t.Label AS typeLabel, t.PluralLabel AS plural, t.Icon AS icon FROM Entries e JOIN EntryTypes t ON t.TypeKey = e.EntryType ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.Title COLLATE NOCASE`, ...p);
}

export function register(router) {
  const base = '/api/worlds/:wid/site';
  router.get(`${base}/preview-count`, (ctx) => {
    const types = ctx.db.all('SELECT t.TypeKey AS key, t.Label AS label, t.Icon AS icon, (SELECT COUNT(*) FROM Entries e WHERE e.EntryType = t.TypeKey AND e.Status = \'active\') AS n FROM EntryTypes t ORDER BY t.Label');
    return { types, stories: ctx.db.value('SELECT COUNT(*) FROM Stories') };
  });
  router.post(base + '/export', (ctx) => {
    const { db, world } = ctx, b = ctx.body || {};
    const list = selectEntries(db, { entryTypes: b.entryTypes, includeArchived: !!b.includeArchived });
    if (!list.length && !b.includeStories) throw badRequest('There are no entries to export with these choices.');
    const siteTitle = String(b.title || world.name || 'World').slice(0, 120);
    const used = new Set(), file = new Map();
    for (const e of list) { let s = slug(e.title), n = 1; while (used.has(s)) s = `${slug(e.title)}-${++n}`; used.add(s); file.set(e.id, `entries/${s}.html`); }
    const assets = new Map(); // id -> relative path
    const addAsset = (id) => { if (assets.has(id)) return assets.get(id); const r = db.get('SELECT MimeType FROM Assets WHERE AssetId = ?', id); if (!r || !IMG[r.MimeType]) { assets.set(id, null); return null; } const rel = `assets/${id}.${IMG[r.MimeType]}`; assets.set(id, rel); return rel; };

    const out = path.join(os.tmpdir(), `mythos-site-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`); setTimeout(() => fs.rm(out, { force: true }, () => {}), 5 * 60 * 1000).unref();
    const z = new ZipWriter(out);
    const page = (title, root, inner) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — ${esc(siteTitle)}</title><link rel="stylesheet" href="${root}style.css"></head><body><header class="site"><a href="${root}index.html">${esc(siteTitle)}</a><input id="q" type="search" placeholder="Search…" aria-label="Search"></header><main><div id="results" hidden></div><div id="content">${inner}</div></main><script>window.SITE_ROOT=${JSON.stringify(root)}</script><script src="${root}search-data.js"></script><script src="${root}search.js"></script></body></html>`;
    // md → html with internal links rewritten
    const render = (md, root) => {
      const withLinks = String(md || '').replace(LINK_RE, (_, t, id) => (file.has(id) ? `[${t}](${root}${file.get(id)})` : t));
      return mdToHtml(withLinks.replace(/\]\((?!https?:|mailto:|#)([^)\s]+)\)/g, (m, u) => (u.startsWith(root) || u.startsWith('asset:') ? m : m)), { assetUrl: (id) => { const r = addAsset(id); return r ? root + r : null; }, shift: 1 }).replace(/<a href="((?!https?:|mailto:)[^"]*)"/g, (m, u) => `<a href="${u}"`);
    };
    const safeRel = (h) => h; void safeRel;
    const searchData = [];
    for (const it of list) {
      const e = loadFull(db, it.id), root = '../';
      const md = e.document.markdown;
      const body = render(md, root);
      const fields = e.fields.filter((f) => f.value != null && f.value !== '' && !(Array.isArray(f.value) && !f.value.length) && f.type !== 'imageref').map((f) => {
        let v = f.value; if (f.type === 'entryref' && file.has(v)) v = `<a href="${root}${file.get(v)}">${esc(db.value('SELECT Title FROM Entries WHERE EntryId = ?', v))}</a>`;
        else v = esc(Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? (v.display || '') : f.type === 'boolean' ? (v ? 'Yes' : 'No') : String(v));
        return `<dt>${esc(f.name)}</dt><dd>${v}</dd>`;
      });
      const rels = db.all(`SELECT r.SourceEntryId AS s, r.TargetEntryId AS t, rt.Name AS n, rt.InverseName AS inv FROM Relationships r JOIN RelationshipTypes rt ON rt.RelationshipTypeId = r.RelationshipTypeId WHERE r.SourceEntryId = ? OR r.TargetEntryId = ?`, it.id, it.id).map((r) => {
        const other = r.s === it.id ? r.t : r.s, label = r.s === it.id ? r.n : r.inv, title = db.value('SELECT Title FROM Entries WHERE EntryId = ?', other);
        return title ? `<li>${esc(label)} ${file.has(other) ? `<a href="${root}${file.get(other)}">${esc(title)}</a>` : esc(title)}</li>` : '';
      }).join('');
      const back = db.all('SELECT DISTINCT SourceEntryId AS id FROM EntryLinks WHERE TargetEntryId = ?', it.id).filter((r) => file.has(r.id)).map((r) => `<li><a href="${root}${file.get(r.id)}">${esc(db.value('SELECT Title FROM Entries WHERE EntryId = ?', r.id))}</a></li>`).join('');
      const cover = e.entry.coverAssetId && addAsset(e.entry.coverAssetId);
      const inner = `<div class="type">${esc(it.icon)} ${esc(it.typeLabel)}</div>${cover ? `<img class="cover" src="${root}${cover}" alt="">` : ''}<h1>${esc(it.title)}</h1>${e.entry.subtitle ? `<p class="sub">${esc(e.entry.subtitle)}</p>` : ''}${e.tags.length ? `<div class="tags">${e.tags.map((t) => `<span>${esc(t.name)}</span>`).join('')}</div>` : ''}${body}${fields.length ? `<div class="card"><h2>Details</h2><dl class="f">${fields.join('')}</dl></div>` : ''}${rels ? `<div class="card"><h2>Relationships</h2><ul>${rels}</ul></div>` : ''}${back ? `<div class="card"><h2>Mentioned in</h2><ul>${back}</ul></div>` : ''}`;
      z.addBuffer(file.get(it.id), Buffer.from(page(it.title, root, inner)));
      searchData.push({ t: it.title, k: it.typeLabel, u: file.get(it.id), x: plainText(blocks(stripInternalLinks(md)).map((x) => x.text || (x.items || []).join(' ')).join(' ')).slice(0, 1200) });
    }
    // stories (optional)
    const storyLinks = [];
    if (b.includeStories) {
      for (const s of db.all('SELECT * FROM Stories ORDER BY Title COLLATE NOCASE')) {
        const parts = storyParts(db, s.StoryId), fname = `stories/${slug(s.Title)}-${s.StoryId.slice(0, 6)}.html`, root = '../';
        const inner = `<div class="type">📖 Story</div><h1>${esc(s.Title)}</h1>${s.Author ? `<p class="sub">by ${esc(s.Author)}</p>` : ''}${parts.map((p) => `<h${p.heading.level + 1}>${esc(p.heading.text)}</h${p.heading.level + 1}>${render(p.md, root).replace(/<h([1-6])>/g, (m, n) => `<h${Math.min(6, +n + 1)}>`).replace(/<\/h([1-6])>/g, (m, n) => `</h${Math.min(6, +n + 1)}>`)}`).join('')}`;
        z.addBuffer(fname, Buffer.from(page(s.Title, root, inner))); storyLinks.push({ title: s.Title, href: fname });
        searchData.push({ t: s.Title, k: 'Story', u: fname, x: s.Synopsis.slice(0, 600) });
      }
    }
    // index
    const groups = new Map(); for (const it of list) { if (!groups.has(it.plural)) groups.set(it.plural, []); groups.get(it.plural).push(it); }
    const index = `<h1>${esc(siteTitle)}</h1>${[...groups].map(([g, items]) => `<h2>${esc(items[0].icon)} ${esc(g)}</h2><ul class="idx">${items.map((it) => `<li><a href="${file.get(it.id)}">${esc(it.title)}</a></li>`).join('')}</ul>`).join('')}${storyLinks.length ? `<h2>📖 Stories</h2><ul class="idx">${storyLinks.map((s) => `<li><a href="${s.href}">${esc(s.title)}</a></li>`).join('')}</ul>` : ''}`;
    z.addBuffer('index.html', Buffer.from(page('Home', '', index)));
    z.addBuffer('style.css', Buffer.from(CSS)); z.addBuffer('search.js', Buffer.from(SEARCH_JS));
    z.addBuffer('search-data.js', Buffer.from(`window.SEARCH_DATA=${JSON.stringify(searchData).replace(/</g, '\\u003c')};`));
    for (const [id, rel] of assets) { if (!rel) continue; const buf = readAssetFile(world, id); if (buf) z.addBuffer(rel, buf); }
    z.addBuffer('README.txt', Buffer.from(`${siteTitle}\n\nOpen index.html in any web browser. No internet or server is needed.\nExported from Mythos on ${new Date().toISOString().slice(0, 10)}.\n`));
    z.close();
    return { __file: out, type: 'application/zip', download: `${slug(siteTitle)}-website.zip` };
  });
}
