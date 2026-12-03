// Endless desktop: right-drag the empty background (or middle-drag, or scroll) to pan around a 2D plane
// of windows. Free look (Ctrl+Shift+F) takes the focus off every window: then you can drag anywhere
// to move around and zoom out with the mouse wheel to see the whole plane; click a window to go back
// to it. Ctrl+Shift+A / D / W / S jump to the nearest window left / right / up / down.
import { h } from './dom.js';
import { bus } from './api.js';
import { wm } from './wm.js';
import { settings } from './settings.js';
import { boardLabelAt, dragBoard } from './boards.js';

const MIN_ZOOM = 0.1; const MAX_ZOOM = 1;
const isBackground = (t) => t && (t.id === 'desktop' || t.id === 'wallpaper' || !!t.closest('#wallpaper'));

let layer = null; let free = false; let zoomAnim = 0; let zoomTimer = 0; let prevFocus = null; let prevBoard = null;

export function initCanvas() {
  const desk = document.getElementById('desktop');

  // ── hold the right button (or the middle one) on the background to move around ──
  desk.addEventListener('pointerdown', (e) => {
    if (!wm.canvasOn() || wm.fsWin || free) return;
    if (!(e.button === 2 || e.button === 1) || !isBackground(e.target)) return;
    e.preventDefault();
    // A right click that doesn't move still opens the desktop menu.
    dragPan(desk, e, e.button === 2 ? (ev) => bus.emit('desktop:menu', ev.clientX, ev.clientY) : null);
  });
  desk.addEventListener('auxclick', (e) => { if (e.button === 1 && isBackground(e.target)) e.preventDefault(); });

  // ── scroll the background to pan (Shift = sideways) ──
  let wheelT = 0;
  desk.addEventListener('wheel', (e) => {
    if (!wm.canvasOn() || wm.fsWin || free || !isBackground(e.target) || e.ctrlKey) return;
    e.preventDefault();
    const k = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? wm.H : 1;
    let dx = e.deltaX * k; let dy = e.deltaY * k;
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    wm.panBy(dx, dy, { quiet: true });
    clearTimeout(wheelT); wheelT = setTimeout(() => wm.changed('pan'), 300);
  }, { passive: false });

  // ── free look ──
  layer = h('div#free-layer', h('div.fl-hint', h('b', 'FREE LOOK'), ' right-drag to move · scroll to zoom · click a window to open it · Esc to leave'), h('div.fl-zoom'));
  layer.hidden = true;
  desk.appendChild(layer);
  layer.addEventListener('pointerdown', (e) => {
    if (e.button > 2) return;
    e.preventDefault();
    if (e.button !== 0) { dragPan(layer, e); return; } // right (or middle) drag moves around
    const label = boardLabelAt(e.clientX, e.clientY);
    if (label) { dragBoard(layer, e, label, () => setFree(false, { board: label })); return; }
    // Left click picks a window (or a board) and zooms back to it.
    const w = windowAt(e.clientX, e.clientY);
    if (w) { setFree(false, { focus: w, at: { x: e.clientX, y: e.clientY } }); return; }
    const b = wm.desk.getBoundingClientRect(); const c = wm.cam();
    const hit = wm.boardAt(c.x + (e.clientX - b.left) / wm.zoom, c.y + (e.clientY - b.top) / wm.zoom);
    if (hit) setFree(false, { board: hit, at: { x: e.clientX, y: e.clientY } });
  });
  layer.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
  layer.addEventListener('wheel', (e) => {
    e.preventDefault();
    const d = (e.deltaMode === 1 ? 32 : 1) * (e.deltaY || e.deltaX);
    const b = desk.getBoundingClientRect();
    zoomAt(wm.zoom * Math.exp(-d * 0.0015), e.clientX - b.left, e.clientY - b.top);
  }, { passive: false });
  addEventListener('keydown', (e) => { if (free && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setFree(false); } }, true);
  // Anything that focuses a window (taskbar, Ctrl+Tab, opening one) ends free look.
  bus.on('wm:focus', (w) => { if (free && w) setFree(false, { focus: w, quietFocus: true }); });
  bus.on('wm:workspace', () => { if (free) setFree(false); });
  bus.on('settings:changed', (key, on) => {
    if (key !== 'canvas' || on) return;
    if (free) setFree(false);
    // Turning the canvas off folds every workspace back onto the screen, keeping what was visible in place.
    for (const w of wm.windows) { if (wm.onScreen(w)) continue; const c = wm.cam(w.ws); w.rect = { ...w.rect, x: w.rect.x - c.x, y: w.rect.y - c.y }; }
    wm.cams = [];
    for (const w of wm.windows) { wm.fit(w); wm.render(w); }
    wm.renderPan(); wm.changed('pan');
  });
}

/** Pointer-drag panning on `el`; `onClick(ev)` runs when the pointer did not move. */
function dragPan(el, e, onClick) {
  const sx = e.clientX; const sy = e.clientY; const c0 = { ...wm.cam() }; const z = wm.zoom;
  let moved = false; let lastT = performance.now(); let vx = 0; let vy = 0; let lx = sx; let ly = sy;
  el.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = ev.clientX - sx; const dy = ev.clientY - sy;
    if (!moved && Math.hypot(dx, dy) < 3) return;
    if (!moved) { moved = true; document.body.classList.add('panning'); }
    const now = performance.now(); const dt = Math.max(1, now - lastT);
    vx = 0.8 * ((lx - ev.clientX) / dt) + 0.2 * vx; vy = 0.8 * ((ly - ev.clientY) / dt) + 0.2 * vy;
    lx = ev.clientX; ly = ev.clientY; lastT = now;
    wm.panTo(c0.x - dx / z, c0.y - dy / z, { quiet: true });
  };
  const up = (ev) => {
    el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
    document.body.classList.remove('panning');
    if (!moved) { if (onClick && ev.type === 'pointerup') onClick(ev); return; }
    if (!settings.reduceMotion && performance.now() - lastT < 60 && Math.hypot(vx, vy) > 0.4) { // a little momentum after a flick
      const c = wm.cam(); const cap = (v) => Math.max(-360, Math.min(360, v * 110)) / wm.zoom;
      wm.panTo(c.x + cap(vx), c.y + cap(vy), { animate: true });
    } else wm.changed('pan');
  };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}

function windowAt(x, y) {
  const hits = wm.windows.filter((w) => w.visible).filter((w) => { const r = w.el.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
  return hits.sort((a, b) => (Number(b.el.style.zIndex) || 0) - (Number(a.el.style.zIndex) || 0))[0] || null;
}

/** Zoom keeping the world point under (px, py), desktop coordinates, where it is. */
function zoomAt(z, px, py, { animate = false, done } = {}) {
  z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  cancelAnimationFrame(zoomAnim); cancelAnimationFrame(wm.panAnim); wm.panRun = null;
  const z0 = wm.zoom; const c = wm.cam();
  const wx = c.x + px / z0; const wy = c.y + py / z0; // world point under the cursor
  const apply = (zz) => { wm.setZoom(zz); wm.applyPan(wx - px / zz, wy - py / zz); if (layer) layer.querySelector('.fl-zoom').textContent = `${Math.round(zz * 100)}%`; };
  if (!animate || settings.reduceMotion) { apply(z); wm.changed('pan', true); if (done) done(); return; }
  const t0 = performance.now(); const D = 280;
  let finished = false;
  const finish = () => { if (finished) return; finished = true; cancelAnimationFrame(zoomAnim); clearTimeout(zoomTimer); apply(z); wm.changed('pan'); if (done) done(); };
  const step = (t) => {
    const k = Math.min(1, (t - t0) / D); const e = 1 - Math.pow(1 - k, 3);
    if (k >= 1) return finish();
    apply(z0 + (z - z0) * e);
    zoomAnim = requestAnimationFrame(step);
  };
  zoomAnim = requestAnimationFrame(step);
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(finish, D + 120); // frames don't run while Elysius IDE is hidden: finish anyway
}

export const isFree = () => free;

/** Enter / leave free look. Leaving zooms back to 100%, around the window you picked (if any). */
export function setFree(on, { focus = null, at = null, quietFocus = false, board = null } = {}) {
  if (on === free || !layer) return;
  if (on && !wm.canvasOn()) return;
  if (on && wm.fsWin) wm.exitFullscreen();
  free = on;
  document.body.classList.toggle('free-look', on);
  layer.hidden = !on;
  if (on) {
    // Windows stuck to the screen edges (snapped / maximized) become ordinary windows on the plane,
    // where they are, so they move and zoom with everything else.
    for (const w of wm.windows) {
      if (!w.visible || !wm.onScreen(w)) continue;
      w.rect = wm.worldRect(w);
      w.max = false; w.snapZone = null; w.restoreRect = null;
      wm.assignBoard(w);
      wm.render(w); wm.sync(w);
    }
    wm.changed('snap');
    prevFocus = wm.focused;
    prevBoard = wm.viewBoard() || prevBoard;
    if (wm.focused) { wm.focused.el.classList.remove('focus'); wm.focused = null; wm.changed('focus', true); }
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    layer.querySelector('.fl-zoom').textContent = `${Math.round(wm.zoom * 100)}%`;
    return;
  }
  const b = wm.desk.getBoundingClientRect();
  let px = wm.W / 2; let py = wm.H / 2;
  if (at) { px = at.x - b.left; py = at.y - b.top; }
  else if (focus) { const r = focus.el.getBoundingClientRect(); px = r.left + r.width / 2 - b.left; py = r.top + r.height / 2 - b.top; }
  const target = focus || (prevFocus && !prevFocus.closed && prevFocus.visible ? prevFocus : null);
  prevFocus = null;
  const back = !focus && !at && prevBoard && wm.boardById(prevBoard.id) ? prevBoard : null;
  prevBoard = null;
  zoomAt(1, px, py, { animate: wm.zoom !== 1, done: () => {
    // Picking a board, or a window on one, lands exactly on that board.
    const goBoard = board || (target && target.board ? wm.boardById(target.board) : null) || back;
    if (target) { if (!quietFocus) wm.focus(target); if (!goBoard) wm.reveal(target); }
    if (goBoard) wm.panTo(goBoard.x, goBoard.y, { animate: true });
  } });
}
export function toggleFree() { setFree(!free); }

export function goHome() { if (free) setFree(false); wm.panTo(0, 0, { animate: true }); }

/** Pan by most of a screen (Ctrl+Alt+Shift+arrows). */
export function panStep(dir) {
  const step = { ArrowLeft: [-0.8, 0], ArrowRight: [0.8, 0], ArrowUp: [0, -0.8], ArrowDown: [0, 0.8] }[dir];
  if (step) wm.panBy(step[0] * wm.W / wm.zoom, step[1] * wm.H / wm.zoom, { animate: true });
}

/**
 * Focus the nearest window in a direction on the plane (Ctrl+Shift+A/D/W/S), wrapping around at the
 * end, and pan so it is fully in view.
 */
export function focusDir(dir) {
  const wins = wm.windows.filter((w) => w.visible);
  if (!wins.length) return;
  const center = (w) => { const r = wm.worldRect(w); return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; };
  const cur = wm.focused && wm.focused.visible ? wm.focused : (prevFocus && prevFocus.visible ? prevFocus : null);
  const v = wm.viewRect();
  const ref = cur ? center(cur) : { x: v.x + wm.W / wm.zoom / 2, y: v.y + wm.H / wm.zoom / 2 };
  const ax = dir === 'left' || dir === 'right' ? 'x' : 'y'; const other = ax === 'x' ? 'y' : 'x';
  const sign = dir === 'right' || dir === 'down' ? 1 : -1;
  let best = null; let bestScore = Infinity;
  for (const w of wins) {
    if (w === cur) continue;
    const c = center(w); const d = (c[ax] - ref[ax]) * sign;
    if (d <= 4) continue;
    const score = d + Math.abs(c[other] - ref[other]) * 2;
    if (score < bestScore) { bestScore = score; best = w; }
  }
  if (!best) { // wrap around: the farthest window the other way
    let far = -Infinity;
    for (const w of wins) { if (w === cur) continue; const d = -(center(w)[ax] - ref[ax]) * sign; if (d > far) { far = d; best = w; } }
  }
  if (!best) return;
  if (free) setFree(false, { focus: best }); else { wm.focus(best); if (best.board) wm.goToBoard(best.board); else showWhole(best); }
}

/** Pan the least needed to show a whole window (centre it if it is bigger than the screen). */
function showWhole(w) {
  if (!wm.canvasOn() || wm.onScreen(w)) return;
  const r = w.rect; const c = wm.cam(); const pad = 16;
  let x = c.x; let y = c.y;
  if (r.w + pad * 2 > wm.W) x = r.x + r.w / 2 - wm.W / 2; else if (r.x - pad < c.x) x = r.x - pad; else if (r.x + r.w + pad > c.x + wm.W) x = r.x + r.w + pad - wm.W;
  if (r.h + pad * 2 > wm.H) y = r.y - pad; else if (r.y - pad < c.y) y = r.y - pad; else if (r.y + r.h + pad > c.y + wm.H) y = r.y + r.h + pad - wm.H;
  if (x !== c.x || y !== c.y) wm.panTo(x, y, { animate: true });
}
