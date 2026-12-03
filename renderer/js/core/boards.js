// Boards on screen: the frames drawn on the plane (with a name tab you can drag, rename or delete) and
// the board bar at the bottom for jumping between them. The rules live in the window manager.
import { h } from './dom.js';
import { bus } from './api.js';
import { wm } from './wm.js';
import { menu, prompt, confirm, toast } from './ui.js';

let layer = null; let bar = null; let raf = 0;

export function newBoard(opts = {}) {
  const b = wm.createBoard(opts);
  if (b) toast(opts.adopt ? `${b.name}: your windows are on it now` : `${b.name}: open tools or drag windows here — they stay on it`, 'info', 'BOARD', 3500);
  return b;
}

async function rename(b) { const n = await prompt('Rename board', b.name, { label: 'Name' }); if (n !== null) wm.renameBoard(b, n); }
async function remove(b) {
  const n = wm.membersOf(b).length;
  if (!n || await confirm('Delete board', `Delete "${b.name}"? Its ${n} window${n > 1 ? 's stay' : ' stays'} open on the plane.`, { ok: 'DELETE BOARD', danger: true })) wm.removeBoard(b);
}
function boardMenu(b, x, y) {
  menu(x, y, [
    { header: b.name },
    { label: 'Go to this board', action: () => wm.goToBoard(b) },
    { label: 'Tile its windows', action: () => { wm.goToBoard(b, { animate: false }); wm.tile(); } },
    { label: 'Rename…', action: () => rename(b) },
    '-',
    { label: 'Delete board', danger: true, action: () => remove(b) }
  ]);
}

/** The board whose name tab is under a screen point (used by free look). */
export function boardLabelAt(x, y) {
  for (const el of document.querySelectorAll('#boards .bd-label')) {
    const r = el.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return wm.boardById(Number(el.dataset.id));
  }
  return null;
}

/** Drag a board (with its windows) by `el`; a click without moving calls onClick. */
export function dragBoard(el, e, b, onClick) {
  const sx = e.clientX; const sy = e.clientY; const x0 = b.x; const y0 = b.y; let moved = false;
  el.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = ev.clientX - sx; const dy = ev.clientY - sy;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true; document.body.classList.add('wm-busy');
    wm.moveBoard(b, x0 + dx / wm.zoom, y0 + dy / wm.zoom, { quiet: true });
  };
  const up = (ev) => {
    el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
    document.body.classList.remove('wm-busy');
    if (moved) wm.changed('board'); else if (onClick && ev.type === 'pointerup') onClick();
  };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
}

function draw() {
  const on = wm.canvasOn() && !wm.fsWin;
  layer.hidden = !on; bar.hidden = !on;
  if (!on) return;
  const c = wm.cam(); const z = wm.zoom; const list = wm.boardsOf(); const cur = wm.viewBoard();
  // Frames: reuse elements so a drag in progress keeps its pointer capture.
  const keep = new Set();
  for (const b of list) {
    keep.add(String(b.id));
    let el = layer.querySelector(`.bd[data-id="${b.id}"]`);
    if (!el) {
      const label = h('div.bd-label', { 'data-id': b.id, title: 'Drag to move the board · click to go there · double-click to rename' });
      label.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); const bb = wm.boardById(b.id); if (bb) dragBoard(label, e, bb, () => wm.goToBoard(bb)); });
      label.addEventListener('dblclick', (e) => { e.stopPropagation(); const bb = wm.boardById(b.id); if (bb) rename(bb); });
      label.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); const bb = wm.boardById(b.id); if (bb) boardMenu(bb, e.clientX, e.clientY); });
      el = h('div.bd', { 'data-id': b.id }, label);
      layer.append(el);
    }
    Object.assign(el.style, { left: (b.x - c.x) * z + 'px', top: (b.y - c.y) * z + 'px', width: b.w * z + 'px', height: b.h * z + 'px' });
    el.classList.toggle('on', !!cur && cur.id === b.id);
    const n = wm.membersOf(b).length;
    el.firstChild.textContent = `${b.name}${n ? ` · ${n}` : ''}`;
  }
  for (const el of [...layer.children]) if (!keep.has(el.dataset.id)) el.remove();
  // The bar.
  bar.innerHTML = '';
  for (const b of list) {
    bar.append(h('button.bd-chip' + (cur && cur.id === b.id ? '.on' : ''), {
      title: 'Go to this board (right-click: rename, delete)',
      on: { click: () => wm.goToBoard(b), contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); boardMenu(b, e.clientX, e.clientY - 8); } }
    }, b.name));
  }
  bar.append(h('button.bd-chip.add', { title: 'New empty board (Ctrl+Alt+B) · right-click for more', on: {
    click: () => newBoard(),
    contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); menu(e.clientX, e.clientY - 8, [{ label: 'New empty board', key: 'Ctrl+Alt+B', action: () => newBoard() }, { label: 'New board from these windows', key: 'Ctrl+Alt+Shift+B', action: () => newBoard({ adopt: true }) }]); }
  } }, list.length ? '+' : '+ board'));
}

export function initBoards() {
  const desk = document.getElementById('desktop');
  layer = h('div#boards'); bar = h('div#boardbar');
  desk.insertBefore(layer, document.getElementById('wallpaper').nextSibling);
  desk.append(bar);
  const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); clearTimeout(later.t); later.t = setTimeout(draw, 60); };
  for (const ev of ['wm:pan', 'wm:changed', 'wm:workspace', 'boards:changed', 'settings:changed', 'wm:fullscreen']) bus.on(ev, later);
  draw();
}
