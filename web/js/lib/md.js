/**
 * Markdown <-> HTML for the hybrid editor. Markdown is the canonical body format; the rich-text
 * editor is a view over it. Supported: headings, paragraphs, bold/italic/strike, inline code, fenced code,
 * block quotes, nested ordered/unordered lists, tables, horizontal rules, links, images (asset:ID),
 * and internal entry links  [[Title|entry-id]].
 */
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

function safeUrl(u, ctx) {
  const m = /^asset:([0-9a-fA-F-]{36})$/.exec(u);
  if (m) return ctx.worldId ? `/api/worlds/${ctx.worldId}/assets/${m[1]}/file` : '#';
  if (/^(https?:|mailto:|#|\/)/i.test(u)) return u;
  return '#';
}

// ---------- inline ----------
function inline(text, ctx) {
  const stash = [];
  const keep = (s) => { stash.push(s); return `\u0000${stash.length - 1}\u0000`; };
  let t = text;
  t = t.replace(/\\([\\`*_{}\[\]()#+\-.!|~<>])/g, (_m, c) => keep(esc(c)));
  t = t.replace(/`([^`]+)`/g, (_m, c) => keep(`<code>${esc(c)}</code>`));
  t = t.replace(new RegExp(`\\[\\[([^\\]|]*)\\|(${UUID})\\]\\]`, 'g'), (_m, title, id) => {
    const info = ctx.links?.get(id.toLowerCase());
    const broken = info && info.exists === false;
    const shown = info?.exists ? info.title : title;
    return keep(`<a class="ilink${broken ? ' broken' : ''}" data-id="${id.toLowerCase()}" href="#" ${ctx.editable ? 'contenteditable="false" ' : ''}title="${broken ? 'Broken link: this entry no longer exists' : 'Open entry'}">${esc(shown)}</a>`);
  });
  t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, url) => {
    const a = /^asset:([0-9a-fA-F-]{36})$/.exec(url);
    return keep(`<img alt="${esc(alt)}" src="${esc(safeUrl(url, ctx))}"${a ? ` data-asset="${a[1]}"` : ''}>`);
  });
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, url) => keep(`<a href="${esc(safeUrl(url, ctx))}"${/^https?:/i.test(url) ? ' target="_blank" rel="noopener noreferrer"' : ''}${/^asset:/.test(url) ? ` data-asset-link="${url.slice(6)}"` : ''}>${esc(label)}</a>`));
  t = esc(t);
  t = t.replace(/\*\*([^*]+?)\*\*|__([^_]+?)__/g, (_m, a, b) => `<strong>${a ?? b}</strong>`);
  t = t.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)|(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, (_m, p1, a, p2, b) => `${p1 ?? p2}<em>${a ?? b}</em>`);
  t = t.replace(/~~([^~]+?)~~/g, '<del>$1</del>');
  t = t.replace(/\u0000(\d+)\u0000/g, (_m, i) => stash[Number(i)]);
  return t.replace(/\n/g, '<br>');
}

// ---------- blocks ----------
const isHr = (l) => /^ {0,3}([-*_])( *\1){2,} *$/.test(l);
const listMatch = (l) => /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l || '') && (l || '').includes('-') && (l || '').includes('|');
const splitRow = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

export function mdToHtml(md, ctx = {}) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  return blocks(lines, ctx);
}

function blocks(lines, ctx) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^ {0,3}(```|~~~)\s*([\w-]*)\s*$/.exec(line);
    if (fence) {
      const body = []; i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${fence[1]}\\s*$`).test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code${fence[2] ? ` class="lang-${esc(fence[2])}"` : ''}>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const hd = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (hd) { out.push(`<h${hd[1].length}>${inline(hd[2], ctx)}</h${hd[1].length}>`); i++; continue; }
    if (isHr(line)) { out.push('<hr>'); i++; continue; }
    if (/^ {0,3}>/.test(line)) {
      const q = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) q.push(lines[i++].replace(/^ {0,3}> ?/, ''));
      out.push(`<blockquote>${blocks(q, ctx)}</blockquote>`);
      continue;
    }
    if (line.includes('|') && isTableSep(lines[i + 1])) {
      const head = splitRow(line); i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c, ctx)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_c, k) => `<td>${inline(r[k] ?? '', ctx)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    if (listMatch(line)) {
      const items = [];
      while (i < lines.length && (listMatch(lines[i]) || (/^\s+\S/.test(lines[i]) && items.length))) {
        const lm = listMatch(lines[i]);
        if (lm) items.push({ indent: lm[1].replace(/\t/g, '    ').length, ordered: /\d/.test(lm[2]), text: lm[3] });
        else items[items.length - 1].text += '\n' + lines[i].trim();
        i++;
      }
      out.push(renderList(items, ctx));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^ {0,3}(#{1,6}\s|```|~~~|>)/.test(lines[i]) && !isHr(lines[i]) && !listMatch(lines[i]) && !(lines[i].includes('|') && isTableSep(lines[i + 1]))) para.push(lines[i++].replace(/\s+$/, ''));
    out.push(`<p>${inline(para.join('\n'), ctx)}</p>`);
  }
  return out.join('');
}

function renderList(items, ctx) {
  let pos = 0;
  function build(indent) {
    const ordered = items[pos].ordered;
    let htmlOut = `<${ordered ? 'ol' : 'ul'}>`;
    while (pos < items.length && items[pos].indent >= indent) {
      if (items[pos].indent > indent) { htmlOut += build(items[pos].indent); continue; }
      const it = items[pos++];
      let li = inline(it.text, ctx);
      if (pos < items.length && items[pos].indent > indent) li += build(items[pos].indent);
      htmlOut += `<li>${li}</li>`;
    }
    return htmlOut + `</${ordered ? 'ol' : 'ul'}>`;
  }
  return build(items[0].indent);
}

// ---------- HTML -> Markdown ----------
const escText = (s) => s.replace(/\\/g, '\\\\').replace(/([*_`~\[\]])/g, '\\$1').replace(/ /g, ' ');

export function htmlToMd(root) {
  const md = block(root).replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
  return md ? md + '\n' : '';
}

function inl(node) {
  let s = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { s += escText(n.nodeValue.replace(/\n/g, ' ')); continue; }
    if (n.nodeType !== 1) continue;
    const tag = n.tagName.toLowerCase();
    const inner = () => inl(n);
    if (tag === 'br') s += '\n';
    else if (tag === 'strong' || tag === 'b') { const t = inner(); s += t.trim() ? `**${t}**` : t; }
    else if (tag === 'em' || tag === 'i') { const t = inner(); s += t.trim() ? `*${t}*` : t; }
    else if (tag === 'del' || tag === 's' || tag === 'strike') { const t = inner(); s += t.trim() ? `~~${t}~~` : t; }
    else if (tag === 'code') s += '`' + n.textContent.replace(/`/g, "'") + '`';
    else if (tag === 'a' && n.dataset.id) s += `[[${n.textContent.replace(/[\[\]|]/g, ' ').trim()}|${n.dataset.id}]]`;
    else if (tag === 'a') { const href = n.getAttribute('data-asset-link') ? `asset:${n.getAttribute('data-asset-link')}` : n.getAttribute('href') || ''; s += href && href !== '#' ? `[${inner()}](${href})` : inner(); }
    else if (tag === 'img') s += `![${(n.getAttribute('alt') || '').replace(/[\[\]]/g, '')}](${n.dataset.asset ? `asset:${n.dataset.asset}` : n.getAttribute('src') || ''})`;
    else if (['p', 'div', 'ul', 'ol', 'blockquote', 'pre', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr'].includes(tag)) s += '\n' + block(n) + '\n';
    else if (['script', 'style'].includes(tag)) continue;
    else s += inner();
  }
  return s;
}

function lineStartEscape(t) { return t.replace(/^(\s*)(#{1,6}\s|>|[-+*]\s|\d+[.)]\s|(?:-{3,}|\*{3,}|_{3,})\s*$)/gm, (_m, sp, tok) => `${sp}\\${tok}`); }

function block(node) {
  const out = [];
  let loose = '';
  const flush = () => { if (loose.trim()) out.push(lineStartEscape(loose.trim().replace(/\n[ \t]+/g, '\n')) + '\n'); loose = ''; };
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { loose += escText(n.nodeValue.replace(/\n/g, ' ')); continue; }
    if (n.nodeType !== 1) continue;
    const tag = n.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) { flush(); out.push(`${'#'.repeat(Number(tag[1]))} ${inl(n).trim().replace(/\n/g, ' ')}\n`); }
    else if (tag === 'p') { flush(); const t = inl(n).trim(); if (t) out.push(lineStartEscape(t) + '\n'); }
    else if (tag === 'div') { flush(); const hasBlock = [...n.children].some((c) => ['P', 'DIV', 'UL', 'OL', 'H1', 'H2', 'H3', 'BLOCKQUOTE', 'PRE', 'TABLE'].includes(c.tagName)); const t = hasBlock ? block(n) : lineStartEscape(inl(n).trim()); if (t.trim()) out.push(t.trimEnd() + '\n'); }
    else if (tag === 'hr') { flush(); out.push('---\n'); }
    else if (tag === 'blockquote') { flush(); out.push(block(n).trim().split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') + '\n'); }
    else if (tag === 'pre') { flush(); out.push('```\n' + n.textContent.replace(/\n$/, '') + '\n```\n'); }
    else if (tag === 'ul' || tag === 'ol') { flush(); out.push(listMd(n, 0) + '\n'); }
    else if (tag === 'table') { flush(); out.push(tableMd(n) + '\n'); }
    else if (tag === 'br') loose += '\n';
    else if (['script', 'style'].includes(tag)) continue;
    else loose += inl({ childNodes: [n] });
  }
  flush();
  return out.join('\n');
}

function listMd(list, depth) {
  const ordered = list.tagName.toLowerCase() === 'ol';
  const lines = [];
  let k = 1;
  for (const li of list.children) {
    if (li.tagName.toLowerCase() !== 'li') continue;
    const clone = li.cloneNode(true);
    const nested = [...clone.children].filter((c) => ['UL', 'OL'].includes(c.tagName));
    nested.forEach((c) => c.remove());
    const text = inl(clone).trim().replace(/\n/g, ' ');
    lines.push(`${'  '.repeat(depth)}${ordered ? `${k++}.` : '-'} ${text}`);
    for (const nl of nested) lines.push(listMd(nl, depth + 1));
  }
  return lines.join('\n');
}

function tableMd(table) {
  const rows = [...table.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => inl(c).trim().replace(/\n/g, ' ').replace(/\|/g, '\\|')));
  if (!rows.length) return '';
  const w = Math.max(...rows.map((r) => r.length));
  const pad = (r) => Array.from({ length: w }, (_, i) => r[i] ?? '');
  const fmt = (r) => `| ${pad(r).join(' | ')} |`;
  return [fmt(rows[0]), `| ${Array(w).fill('---').join(' | ')} |`, ...rows.slice(1).map(fmt)].join('\n');
}

export function htmlStringToMd(htmlStr) {
  const d = new DOMParser().parseFromString(`<body>${htmlStr}</body>`, 'text/html');
  return htmlToMd(d.body);
}
export const extractLinkIds = (md) => [...new Set([...String(md).matchAll(new RegExp(`\\[\\[[^\\]|]*\\|(${UUID})\\]\\]`, 'g'))].map((m) => m[1].toLowerCase()))];
export const linkMarkup = (title, id) => `[[${String(title).replace(/[\[\]|\n\r]/g, ' ').replace(/\s+/g, ' ').trim()}|${id}]]`;
