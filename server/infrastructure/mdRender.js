/** Small Markdown subset parser used by exports (the same subset the editor writes). Pure functions, everything is escaped on output. */
const LINK = /\[\[([^\]|]*)\|[0-9a-f-]{36}\]\]/gi;
export const stripInternalLinks = (md) => String(md || '').replace(LINK, '$1');
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Inline → tokens [{s, b, i, x(strike), c(code), href, img}] */
export function inline(text) {
  const out = []; let i = 0, b = false, it = false, x = false, buf = '';
  const flush = () => { if (buf) { out.push({ s: buf, b, i: it, x }); buf = ''; } };
  while (i < text.length) {
    const rest = text.slice(i);
    let m;
    if ((m = /^!\[([^\]]*)\]\(([^)\s]+)\)/.exec(rest))) { flush(); out.push({ img: m[2], alt: m[1] }); i += m[0].length; }
    else if ((m = /^\[([^\]]*)\]\(([^)\s]+)\)/.exec(rest))) { flush(); for (const t of inline(m[1])) out.push({ ...t, href: m[2] }); i += m[0].length; }
    else if ((m = /^`([^`]+)`/.exec(rest))) { flush(); out.push({ s: m[1], c: true }); i += m[0].length; }
    else if (rest.startsWith('**')) { flush(); b = !b; i += 2; }
    else if (rest.startsWith('~~')) { flush(); x = !x; i += 2; }
    else if (rest[0] === '*' || (rest[0] === '_' && (i === 0 || /\W/.test(text[i - 1])))) { flush(); it = !it; i += 1; }
    else if (rest[0] === '\\' && rest.length > 1) { buf += rest[1]; i += 2; }
    else { buf += rest[0]; i += 1; }
  }
  flush(); return out;
}

/** Block parser → [{t:'h',level,text} | {t:'p',text} | {t:'ul'|'ol',items:[text]} | {t:'quote',text} | {t:'hr'} | {t:'code',text} | {t:'table',rows:[[text]]}] */
export function blocks(md) {
  const lines = stripInternalLinks(md).replace(/\r\n?/g, '\n').split('\n'), out = [];
  let i = 0;
  while (i < lines.length) {
    const ln = lines[i];
    if (!ln.trim()) { i++; continue; }
    let m;
    if (/^```/.test(ln)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push({ t: 'code', text: buf.join('\n') }); }
    else if ((m = /^(#{1,6})\s+(.*)$/.exec(ln))) { out.push({ t: 'h', level: m[1].length, text: m[2].trim() }); i++; }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) { out.push({ t: 'hr' }); i++; }
    else if (/^>\s?/.test(ln)) { const buf = []; while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, '')); out.push({ t: 'quote', text: buf.join(' ') }); }
    else if (/^\s*[-*+]\s+/.test(ln)) { const items = []; while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+/, '')); out.push({ t: 'ul', items }); }
    else if (/^\s*\d+[.)]\s+/.test(ln)) { const items = []; while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, '')); out.push({ t: 'ol', items }); }
    else if (/^\|.*\|\s*$/.test(ln) && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const rows = []; const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      rows.push(cells(lines[i])); i += 2; while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push({ t: 'table', rows });
    } else { const buf = [ln.trim()]; i++; while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|```|\s*[-*+]\s|\s*\d+[.)]\s|\|)/.test(lines[i])) buf.push(lines[i++].trim()); out.push({ t: 'p', text: buf.join(' ') }); }
  }
  return out;
}

const assetId = (src) => (/^asset:([0-9a-f-]{36})$/i.exec(src) || [])[1] || null;
const safeHref = (h) => (/^(https?:|mailto:)/i.test(h) || /^#e-[0-9a-f-]{36}$/i.test(h) || /^(\.\.\/|\.\/)?(entries|stories)\/[\w.-]+\.html$/.test(h) ? h : null);

export function inlineHtml(text, { assetUrl } = {}) {
  return inline(text).map((t) => {
    if (t.img) { const id = assetId(t.img); const u = id && assetUrl ? assetUrl(id) : null; return u ? `<img src="${esc(u)}" alt="${esc(t.alt)}">` : `<em>[image: ${esc(t.alt || 'image')}]</em>`; }
    let s = esc(t.s);
    if (t.c) s = `<code>${s}</code>`; if (t.b) s = `<strong>${s}</strong>`; if (t.i) s = `<em>${s}</em>`; if (t.x) s = `<s>${s}</s>`;
    const href = t.href && safeHref(t.href); return href ? `<a href="${esc(href)}">${s}</a>` : s;
  }).join('');
}
export function mdToHtml(md, opts = {}) {
  const I = (t) => inlineHtml(t, opts);
  return blocks(md).map((b) => {
    switch (b.t) {
      case 'h': return `<h${Math.min(6, b.level + (opts.shift || 0))}>${I(b.text)}</h${Math.min(6, b.level + (opts.shift || 0))}>`;
      case 'p': return `<p>${I(b.text)}</p>`;
      case 'ul': return `<ul>${b.items.map((x) => `<li>${I(x)}</li>`).join('')}</ul>`;
      case 'ol': return `<ol>${b.items.map((x) => `<li>${I(x)}</li>`).join('')}</ol>`;
      case 'quote': return `<blockquote>${I(b.text)}</blockquote>`;
      case 'hr': return opts.hrAsBreak ? '<p class="scenebreak">* * *</p>' : '<hr>';
      case 'code': return `<pre>${esc(b.text)}</pre>`;
      case 'table': return `<table><thead><tr>${b.rows[0].map((c) => `<th>${I(c)}</th>`).join('')}</tr></thead><tbody>${b.rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${I(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      default: return '';
    }
  }).join('\n');
}
export const plainText = (t) => inline(t).map((x) => x.s ?? (x.alt ? `[image: ${x.alt}]` : '')).join('');
