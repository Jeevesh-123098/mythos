import { h, clear } from '../../lib/dom.js';

/**
 * Pan/zoom map viewer. Markers live inside the transformed stage and use normalized (0..1) coordinates,
 * so they stay locked to the image at every zoom level. Mouse wheel zooms at the cursor, drag pans,
 * keyboard: + / - zoom, 0 fits, arrow keys pan. Markers are focusable buttons (Enter opens them).
 *
 * opts: { imageUrl, width, height, alt, onMarkerClick(marker, el), onMarkerMove(marker, x, y), onPlace(x, y) }
 */
export function mapViewer(opts) {
  const W = opts.width, H = opts.height;
  const img = h('img', { src: opts.imageUrl, alt: opts.alt || 'Map', draggable: false, style: { width: '100%', height: '100%', display: 'block', userSelect: 'none', pointerEvents: 'none' } });
  const layer = h('div', { style: { position: 'absolute', inset: 0 } });
  const stage = h('div', { style: { position: 'absolute', left: 0, top: 0, width: `${W}px`, height: `${H}px`, transformOrigin: '0 0' } }, img, layer);
  const el = h('div', { class: 'map-viewport', tabIndex: 0, role: 'application', 'aria-label': `${opts.alt || 'Map'}. Use plus and minus to zoom, arrow keys to pan, zero to fit.`, style: { position: 'relative', overflow: 'hidden', flex: 1, minHeight: 0, background: 'var(--surface)', touchAction: 'none', cursor: 'grab' } }, stage);
  const view = { s: 1, x: 0, y: 0 };
  let markers = [], placeMode = false, selectedId = null, destroyed = false;

  const clampScale = (s) => Math.max(minScale() * 0.5, Math.min(10, s));
  const minScale = () => Math.min((el.clientWidth || W) / W, (el.clientHeight || H) / H);
  function apply() {
    stage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
    stage.style.setProperty('--inv', String(1 / view.s));
  }
  function fit() {
    const vw = el.clientWidth || 800, vh = el.clientHeight || 600;
    view.s = Math.min(vw / W, vh / H) * 0.96;
    view.x = (vw - W * view.s) / 2; view.y = (vh - H * view.s) / 2;
    apply();
  }
  function zoomAt(factor, px, py) {
    const ns = clampScale(view.s * factor);
    view.x = px - (px - view.x) * (ns / view.s); view.y = py - (py - view.y) * (ns / view.s); view.s = ns; apply();
  }
  const center = () => [el.clientWidth / 2, el.clientHeight / 2];
  const toNorm = (clientX, clientY) => { const r = el.getBoundingClientRect(); return [((clientX - r.left - view.x) / view.s) / W, ((clientY - r.top - view.y) / view.s) / H]; };
  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  el.addEventListener('wheel', (e) => { e.preventDefault(); const r = el.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  el.addEventListener('keydown', (e) => {
    if (e.target !== el) return;
    const [cx, cy] = center();
    if (e.key === '+' || e.key === '=') { zoomAt(1.25, cx, cy); e.preventDefault(); }
    else if (e.key === '-' || e.key === '_') { zoomAt(0.8, cx, cy); e.preventDefault(); }
    else if (e.key === '0') { fit(); e.preventDefault(); }
    else if (e.key.startsWith('Arrow')) { const d = 60; if (e.key === 'ArrowLeft') view.x += d; if (e.key === 'ArrowRight') view.x -= d; if (e.key === 'ArrowUp') view.y += d; if (e.key === 'ArrowDown') view.y -= d; apply(); e.preventDefault(); }
  });

  // pan / place
  let pan = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.map-marker')) return;
    pan = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
    el.setPointerCapture(e.pointerId); el.style.cursor = 'grabbing';
  });
  el.addEventListener('pointermove', (e) => {
    if (!pan) return;
    const dx = e.clientX - pan.sx, dy = e.clientY - pan.sy;
    if (Math.abs(dx) + Math.abs(dy) > 4) pan.moved = true;
    if (pan.moved) { view.x = pan.vx + dx; view.y = pan.vy + dy; apply(); }
  });
  const endPan = (e) => {
    if (!pan) return;
    const wasClick = !pan.moved; pan = null; el.style.cursor = placeMode ? 'crosshair' : 'grab';
    if (wasClick && placeMode) { const [nx, ny] = toNorm(e.clientX, e.clientY); if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) opts.onPlace?.(nx, ny); }
  };
  el.addEventListener('pointerup', endPan);
  el.addEventListener('pointercancel', () => { pan = null; });

  function renderMarkers() {
    clear(layer);
    for (const m of markers) {
      const label = h('span', { style: { display: 'block', fontSize: '12px', fontWeight: 600, background: 'var(--ink)', color: 'var(--parchment)', padding: '0 6px', borderRadius: '8px', whiteSpace: 'nowrap', marginTop: '-2px', pointerEvents: 'none' } }, m.name);
      const b = h('button', {
        class: `map-marker ${m.id === selectedId ? 'sel' : ''}`, type: 'button', dataset: { id: m.id }, title: m.name, 'aria-label': `${m.name} (${m.type})`,
        style: { position: 'absolute', left: `${m.x * 100}%`, top: `${m.y * 100}%`, transform: 'translate(-50%, -100%) scale(var(--inv, 1))', transformOrigin: '50% 100%', background: 'none', border: 0, padding: 0, cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', fontSize: '26px', lineHeight: 1, textShadow: '0 1px 3px rgba(0,0,0,.6)', filter: m.id === selectedId ? 'drop-shadow(0 0 4px var(--focus)) drop-shadow(0 0 2px var(--focus))' : 'none' },
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onMarkerClick?.(m, b); } },
      }, h('span', { 'aria-hidden': 'true' }, m.icon || '📍'), label);
      // drag to move; a click without movement opens the marker
      b.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation(); b.setPointerCapture(e.pointerId);
        const sx = e.clientX, sy = e.clientY; let dragging = false, nx = m.x, ny = m.y;
        const move = (ev) => {
          if (!dragging && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 5) dragging = true;
          if (!dragging) return;
          [nx, ny] = toNorm(ev.clientX, ev.clientY).map(clamp01);
          b.style.left = `${nx * 100}%`; b.style.top = `${ny * 100}%`;
        };
        const up = () => {
          b.removeEventListener('pointermove', move); b.removeEventListener('pointerup', up); b.removeEventListener('pointercancel', up);
          if (dragging) { m.x = nx; m.y = ny; opts.onMarkerMove?.(m, nx, ny); } else opts.onMarkerClick?.(m, b);
        };
        b.addEventListener('pointermove', move); b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
      });
      layer.append(b);
    }
  }

  const ro = new ResizeObserver(() => { if (!destroyed && !view.fitted && el.clientWidth) { view.fitted = true; fit(); } });
  ro.observe(el);
  apply();

  return {
    el,
    setMarkers(list) { markers = list; renderMarkers(); },
    select(id) { selectedId = id; renderMarkers(); },
    setPlaceMode(on) { placeMode = !!on; el.style.cursor = on ? 'crosshair' : 'grab'; },
    zoomIn() { zoomAt(1.25, ...center()); }, zoomOut() { zoomAt(0.8, ...center()); }, fit,
    centerOn(m) { view.x = el.clientWidth / 2 - m.x * W * view.s; view.y = el.clientHeight / 2 - m.y * H * view.s; apply(); },
    markerEl: (id) => layer.querySelector(`[data-id="${id}"]`),
    destroy() { destroyed = true; ro.disconnect(); },
  };
}
