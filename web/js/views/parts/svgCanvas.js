const NS = 'http://www.w3.org/2000/svg';
/** Create an SVG element: s('rect', {x:1}, children...) */
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) { if (v == null || v === false) continue; if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v); else el.setAttribute(k, v === true ? '' : v); }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const palette = () => ({ ink: cssVar('--ink'), soft: cssVar('--ink-soft'), gold: cssVar('--gold'), surface: cssVar('--surface-raised'), bg: cssVar('--surface'), border: cssVar('--border'), burgundy: cssVar('--burgundy'), focus: cssVar('--focus'), forest: cssVar('--forest') });

/** Pannable, zoomable SVG surface. Content goes into `.g`. Wheel = zoom at cursor; drag background = pan. */
export function createCanvas() {
  const svg = s('svg', { role: 'img', tabindex: 0 });
  const bg = s('rect', { x: -100000, y: -100000, width: 200000, height: 200000, fill: 'transparent', 'data-bg': '1' });
  const g = s('g');
  svg.append(bg, g);
  const t = { x: 0, y: 0, k: 1 };
  const apply = () => g.setAttribute('transform', `translate(${t.x} ${t.y}) scale(${t.k})`);
  const toWorld = (cx, cy) => { const r = svg.getBoundingClientRect(); return { x: (cx - r.left - t.x) / t.k, y: (cy - r.top - t.y) / t.k }; };
  const zoomAt = (f, px, py) => { const nk = Math.min(4, Math.max(0.1, t.k * f)); t.x = px - (px - t.x) * (nk / t.k); t.y = py - (py - t.y) * (nk / t.k); t.k = nk; apply(); };
  svg.addEventListener('wheel', (e) => { e.preventDefault(); const r = svg.getBoundingClientRect(); zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  let pan = null;
  svg.addEventListener('pointerdown', (e) => { if (e.target !== svg && e.target !== bg) return; pan = { x: e.clientX, y: e.clientY, tx: t.x, ty: t.y }; svg.setPointerCapture(e.pointerId); svg.classList.add('panning'); });
  svg.addEventListener('pointermove', (e) => { if (!pan) return; t.x = pan.tx + e.clientX - pan.x; t.y = pan.ty + e.clientY - pan.y; apply(); });
  const end = () => { pan = null; svg.classList.remove('panning'); };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  return {
    svg, g, t, toWorld,
    zoom: (f) => { const r = svg.getBoundingClientRect(); zoomAt(f, r.width / 2, r.height / 2); },
    fit(w, h, pad = 40) {
      const r = svg.getBoundingClientRect();
      if (!w || !h || !r.width) { t.x = 20; t.y = 20; t.k = 1; return apply(); }
      t.k = Math.min(1.5, Math.max(0.1, Math.min((r.width - pad * 2) / w, (r.height - pad * 2) / h)));
      t.x = (r.width - w * t.k) / 2; t.y = Math.max(pad / 2, (r.height - h * t.k) / 2); apply();
    },
  };
}

export function download(filename, blob) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
export function svgToPng(svgEl, w, h, scale = 2) {
  return new Promise((resolve, reject) => {
    const xml = new XMLSerializer().serializeToString(svgEl);
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); c.width = w * scale; c.height = h * scale; const x = c.getContext('2d'); x.scale(scale, scale); x.drawImage(img, 0, 0, w, h); c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png'); };
    img.onerror = () => reject(new Error('PNG export failed'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  });
}
