import fs from 'node:fs';
import { ZipWriter } from '../core/zip.js';
import { blocks, inline, esc } from './mdRender.js';

/** Hand-built .docx (OOXML) writer — real heading styles, lists, tables, images, page numbers, no dependencies. */
const X = (s) => esc(String(s)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const EMU = 9525, MAXW = 6 * 96, MAXH = 8 * 96; // 6in x 8in at 96dpi

function imageSize(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), ext: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8) { let i = 2; while (i < buf.length - 9) { if (buf[i] !== 0xff) { i++; continue; } const m = buf[i + 1]; if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7), ext: 'jpeg' }; i += 2 + buf.readUInt16BE(i + 2); } }
  return null;
}

export function buildDocx(file, { title, author = '', synopsis = '', parts, script = false, titlePage = true, loadAsset, toc = null, headingShift = 0 }) {
  const rels = []; const media = []; let rid = 100, imgN = 0;
  const addRel = (type, target, external) => { const id = `rId${rid++}`; rels.push(`<Relationship Id="${id}" Type="${type}" Target="${X(target)}"${external ? ' TargetMode="External"' : ''}/>`); return id; };
  const font = script ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/>' : '';

  const runs = (text, base = '') => inline(text).map((t) => {
    if (t.img) {
      const m = /^asset:([0-9a-f-]{36})$/i.exec(t.img); const a = m && loadAsset?.(m[1]);
      const sz = a && imageSize(a);
      if (!sz) return `<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">[image: ${X(t.alt || 'image')}]</w:t></w:r>`;
      const n = ++imgN, name = `image${n}.${sz.ext}`; media.push({ name, buf: a });
      const r = addRel('http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', `media/${name}`);
      const k = Math.min(1, MAXW / sz.w, MAXH / sz.h), cx = Math.round(sz.w * k * EMU), cy = Math.round(sz.h * k * EMU);
      return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="${X(name)}" descr="${X(t.alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="${X(name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${r}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    }
    const pr = `${t.c ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>' : ''}${t.b ? '<w:b/>' : ''}${t.i ? '<w:i/>' : ''}${t.x ? '<w:strike/>' : ''}${t.href ? '<w:rStyle w:val="Hyperlink"/>' : ''}${base}`;
    const run = `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}<w:t xml:space="preserve">${X(t.s)}</w:t></w:r>`;
    if (t.href && /^(https?:|mailto:)/i.test(t.href)) return `<w:hyperlink r:id="${addRel('http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink', t.href, true)}">${run}</w:hyperlink>`;
    return run;
  }).join('');
  const para = (inner, ppr = '') => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${inner}</w:p>`;
  const style = (id) => `<w:pStyle w:val="${id}"/>`;

  const body = [];
  const heading = (level, text) => body.push(para(runs(text), style(`Heading${Math.min(3, level)}`)));
  if (titlePage) {
    body.push(para('', '<w:spacing w:before="2400"/>'));
    body.push(para(`<w:r><w:t xml:space="preserve">${X(title)}</w:t></w:r>`, style('Title')));
    if (author) body.push(para(`<w:r><w:t xml:space="preserve">${X(author)}</w:t></w:r>`, style('Subtitle')));
    if (synopsis) body.push(para(runs(synopsis), '<w:ind w:left="720" w:right="720"/><w:jc w:val="center"/>'));
    body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  }
  if (toc?.length) {
    // Contents: a real Word TOC field whose stored result is the plain list, so every viewer shows it and Word can refresh page numbers.
    body.push(para('<w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>Contents</w:t></w:r>', '<w:spacing w:after="240"/>'));
    toc.forEach((t, i) => {
      const lead = i === 0 ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-2" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' : '';
      const tail = i === toc.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : '';
      body.push(para(`${lead}<w:r>${t.level === 1 ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${X(t.text)}</w:t></w:r>${tail}`, `<w:spacing w:before="${t.level === 1 ? 160 : 0}" w:after="40"/><w:ind w:left="${t.level === 1 ? 0 : 360}"/>`));
    });
    body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  }
  let firstPart = true;
  for (const part of parts) {
    if (part.heading) { if (!firstPart && part.heading.level === 1) body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); heading(part.heading.level, part.heading.text); }
    firstPart = false;
    for (const b of blocks(part.md || '')) {
      switch (b.t) {
        case 'h': if (script) body.push(para(runs(b.text.toUpperCase(), '<w:b/>'), '<w:keepNext/><w:spacing w:before="240"/>')); else heading(Math.min(3, b.level + 1 + headingShift), b.text); break;
        case 'p': {
          const toks = inline(b.text), allBold = toks.length && toks.every((t) => t.b), allItalic = toks.length && toks.every((t) => t.i);
          if (script && allBold) body.push(para(runs(b.text), '<w:keepNext/><w:ind w:left="3000"/>'));
          else if (script && allItalic) body.push(para(runs(b.text), '<w:keepNext/><w:ind w:left="2000" w:right="2000"/>'));
          else if (script && /^\(.*\)$/.test(b.text)) body.push(para(runs(b.text), '<w:ind w:left="2000"/>'));
          else body.push(para(runs(b.text), script ? '<w:spacing w:after="120"/>' : '')); break;
        }
        case 'ul': for (const it of b.items) body.push(para(runs(it), `${style('ListParagraph')}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`)); break;
        case 'ol': for (const it of b.items) body.push(para(runs(it), `${style('ListParagraph')}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>`)); break;
        case 'quote': body.push(para(runs(b.text), style('Quote'))); break;
        case 'hr': body.push(para('<w:r><w:t>* * *</w:t></w:r>', '<w:jc w:val="center"/><w:spacing w:before="240" w:after="240"/>')); break;
        case 'code': for (const ln of b.text.split('\n')) body.push(para(`<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr><w:t xml:space="preserve">${X(ln)}</w:t></w:r>`, '<w:spacing w:after="0"/>')); break;
        case 'table': {
          const cell = (c, head) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${para(runs(c, head ? '<w:b/>' : ''))}</w:tc>`;
          body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr>${b.rows.map((r, i) => `<w:tr>${r.map((c) => cell(c, i === 0)).join('')}</w:tr>`).join('')}</w:tbl>`, para(''));
          break;
        }
        default: break;
      }
    }
  }
  const sect = '<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body.join('')}${sect}</w:body></w:document>`;

  const heading_ = (id, name, sz, extra = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/>${extra}<w:outlineLvl w:val="${id === 'Heading1' ? 0 : id === 'Heading2' ? 1 : 2}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${sz}"/></w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr>${font || '<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/>'}<w:sz w:val="${script ? 24 : 23}"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="${script ? 240 : 300}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
${heading_('Heading1', 'heading 1', 36)}${heading_('Heading2', 'heading 2', 30)}${heading_('Heading3', 'heading 3', 26)}
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="64"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720" w:right="720"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/></w:pPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:left w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:right w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="999999"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="999999"/></w:tblBorders></w:tblPr></w:style></w:styles>`;
  const num = (id, fmt, txt) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${txt}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${W}>${num(1, 'bullet', '•')}${num(2, 'decimal', '%1.')}<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num></w:numbering>`;
  const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W}><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${R}/footer" Target="footer1.xml"/>${rels.join('')}</Relationships>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${X(title)}</dc:title><dc:creator>${X(author || 'Mythos')}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const root = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const z = new ZipWriter(file);
  z.addBuffer('[Content_Types].xml', Buffer.from(types)); z.addBuffer('_rels/.rels', Buffer.from(root));
  z.addBuffer('word/document.xml', Buffer.from(documentXml)); z.addBuffer('word/styles.xml', Buffer.from(styles)); z.addBuffer('word/numbering.xml', Buffer.from(numbering)); z.addBuffer('word/footer1.xml', Buffer.from(footer));
  z.addBuffer('word/_rels/document.xml.rels', Buffer.from(docRels)); z.addBuffer('docProps/core.xml', Buffer.from(core));
  for (const m of media) z.addBuffer(`word/media/${m.name}`, m.buf);
  z.close();
}
export const readAssetFile = (world, id) => { const r = world.db.get('SELECT RelativePath FROM Assets WHERE AssetId = ?', id); if (!r) return null; try { return fs.readFileSync(`${world.dir}/${r.RelativePath}`); } catch { return null; } };
