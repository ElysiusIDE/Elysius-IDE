// Elysius IDE window manager: floating, snapping, magnetic, multi-workspace windows.
import { h, icon, esc } from './dom.js';
import { bus, call } from './api.js';
import { settings } from './settings.js';
import { menu, prompt, toast } from './ui.js';

const TITLE_H = 24;
const DEFAULT_WORKSPACES = 4;
const MAX_WORKSPACES = 9;
const MIN_W = 140; const MIN_H = 80; // matches .pw min-width / min-height in wm.css
const EDGE = 8; // px from desktop edge that triggers snap zones
const CORNER = 48;

let nextId = 1;

class Win {
  constructor(wm, app, opts) {
    this.wm = wm; this.app = app; this.id = nextId++;
    this.ws = opts.workspace ?? wm.active;
    this.min = false; this.max = false; this.pinned = !!opts.pinned;
    this.snapZone = null; this.restoreRect = null;
    this.title = opts.title || app.title;
    this.rect = { x: 0, y: 0, w: app.size[0], h: app.size[1] };
    this.instance = null; this.resizeFns = new Set(); this.z = 0;
    this.build();
  }
  build() {
    // In a pop-out (solo) window the frame belongs to the operating-system window: its buttons drive that.
    const solo = this.wm.solo;
    const canPop = !this.app.noPopout;
    const ctrl = h('div.pw-ctrl',
      this.pinBtn = solo ? null : h('button.pin', { title: 'Always on top', html: icon('pin'), on: { click: () => this.wm.setPinned(this, !this.pinned) } }),
      canPop ? h('button.popb', { title: solo ? 'Put it back into Elysius IDE' : 'Open in its own window (keeps working when Elysius IDE is closed)', html: icon(solo ? 'dock' : 'popout'), on: { click: () => bus.emit(solo ? 'wm:dock' : 'wm:popout', this) } }) : null,
      h('button.minb', { title: 'Minimize', html: icon('min'), on: { click: () => (solo ? call('app:minimize') : this.wm.minimize(this)) } }),
      this.maxBtn = h('button.maxb', { title: 'Maximize', html: icon('max'), on: { click: () => (solo ? call('app:maximize') : this.wm.toggleMax(this)) } }),
      h('button.close', { title: 'Close', html: icon('close'), on: { click: () => this.wm.close(this) } })
    );
    this.titleEl = h('div.pw-title',
      h('span.pw-icon', { html: icon(this.app.icon) }),
      this.nameEl = h('span.pw-name', this.title),
      this.subEl = h('span.pw-sub', h('span')),
      this.badgeEl = h('span.pw-badge'),
      ctrl
    );
    this.body = h('div.pw-body');
    this.sizeEl = h('div.pw-size');
    this.el = h('div.pw', { 'data-app': this.app.id }, this.titleEl, this.body, this.sizeEl,
      ...['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => h('div.pw-rz.' + d, { 'data-dir': d })));
    this.el.addEventListener('pointerdown', () => this.wm.focus(this, { reveal: false }), true); // a click never moves the plane
    this.titleEl.addEventListener('pointerdown', (e) => { if (!solo && e.button === 0 && !e.target.closest('button')) this.wm.beginDrag(this, e); });
    this.titleEl.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) { if (solo) call('app:maximize'); else this.wm.toggleMax(this); } });
    this.titleEl.addEventListener('contextmenu', (e) => { e.preventDefault(); this.wm.windowMenu(this, e.clientX, e.clientY); });
    this.titleEl.addEventListener('auxclick', (e) => { if (e.button === 1) this.wm.close(this); });
    for (const rz of this.el.querySelectorAll('.pw-rz')) rz.addEventListener('pointerdown', (e) => { if (e.button === 0) this.wm.beginResize(this, e, rz.dataset.dir); });
    let raf = 0;
    this.ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { for (const f of this.resizeFns) { try { f(); } catch (err) { console.error(err); } } }); });
    this.ro.observe(this.body);
  }
  // ── API for apps ──
  setSub(text) { this.subEl.firstChild.textContent = text || ''; this.sub = text || ''; this.wm.changed('meta'); }
  setTitle(text) { this.title = text || this.app.title; this.nameEl.textContent = this.title; this.wm.changed('meta'); }
  setBadge(text) { this.badgeEl.textContent = text || ''; }
  onResize(fn) { this.resizeFns.add(fn); return () => this.resizeFns.delete(fn); }
  get visible() { return !this.min && this.ws === this.wm.active && !this.closed; }
  get focused() { return this.wm.focused === this; }
  close() { return this.wm.close(this); }
  focus() { this.wm.focus(this); }
  save() { this.wm.changed('state'); }
}

export class WindowManager {
  constructor() {
    this.apps = new Map(); this.windows = []; this.active = 0; this.focused = null; this.z = 10;
    this.history = []; // focus order (most recent last)
    this.count = DEFAULT_WORKSPACES;
    this.fsWin = null; // the window currently shown full screen
    this.label = (i) => `Workspace ${i + 1}`; // replaced by core/workspaces.js with the user's names
    // The desktop is an endless 2D plane. Each workspace has a camera: the world position of the
    // visible area's top-left corner. Floating windows live in world coordinates; snapped and
    // maximized windows are pinned to the screen.
    this.cams = [];
    this.zoom = 1; // < 1 only while zoomed out in free look (core/canvas.js)
    // Boards: screen-sized frames on the plane. A window dropped on one belongs to it (win.board) and
    // its snapping / maximizing is relative to the board, so it stays put while you move around.
    this.boards = []; this.nextBoard = 1;
  }

  // ───────── boards ─────────
  boardsOf(ws = this.active) { return this.boards.filter((b) => b.ws === ws).sort((a, b) => a.x - b.x || a.y - b.y); }
  boardById(id) { return this.boards.find((b) => b.id === id) || null; }
  boardAt(x, y, ws = this.active) { return this.boardsOf(ws).find((b) => x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h) || null; }
  /** The board that fills the screen right now (the one you are "on"), if any. */
  viewBoard() {
    if (!this.canvasOn() || this.zoom !== 1) return null;
    const c = this.cam();
    return this.boardsOf().find((b) => Math.abs(b.x - c.x) < 4 && Math.abs(b.y - c.y) < 4) || null;
  }
  membersOf(b) { return this.windows.filter((w) => w.board === b.id); }
  /** Put a floating window on the board under its centre (keeping it inside), or take it off. */
  assignBoard(win) {
    if (!this.canvasOn()) { win.board = null; return null; }
    if (this.onScreen(win)) return null;
    const r = win.rect;
    const b = this.boardAt(r.x + r.w / 2, r.y + Math.min(r.h, 60) / 2, win.ws) || this.boardAt(r.x + r.w / 2, r.y + r.h / 2, win.ws);
    win.board = b ? b.id : null;
    if (b) {
      const w = Math.min(r.w, b.w); const h2 = Math.min(r.h, b.h);
      win.rect = { x: Math.round(Math.max(b.x, Math.min(r.x, b.x + b.w - w))), y: Math.round(Math.max(b.y, Math.min(r.y, b.y + b.h - h2))), w: Math.round(w), h: Math.round(h2) };
      this.render(win);
    }
    return b;
  }
  /** New board the size of the screen. adopt: make it from what is on screen now; else an empty one. */
  createBoard({ name, adopt = false } = {}) {
    if (!this.canvasOn()) { toast('Boards need the endless desktop canvas (Settings → Window manager)', 'warn', 'Boards'); return null; }
    this.exitFullscreen();
    this.settle();
    const c = this.cam(); const here = this.windows.filter((w) => w.ws === this.active && !w.min);
    const inView = (r) => r.x + r.w > c.x && r.x < c.x + this.W && r.y + r.h > c.y && r.y < c.y + this.H;
    let x = c.x; let y = c.y;
    const overlapsBoard = this.boardsOf().some((b) => inView(b));
    if (adopt ? overlapsBoard : (overlapsBoard || here.some((w) => inView(this.worldRect(w))))) {
      const things = [...this.boardsOf(), ...here.map((w) => this.worldRect(w))];
      x = Math.round(Math.max(...things.map((t) => t.x + t.w)) + 80); y = this.boardsOf()[0] ? this.boardsOf()[0].y : c.y;
    }
    const id = this.nextBoard++;
    const board = { id, ws: this.active, name: name || `Board ${this.boardsOf().length + 1}`, x, y, w: this.W, h: this.H };
    const adopted = adopt && x === c.x && y === c.y ? here.filter((w) => inView(this.worldRect(w))) : [];
    for (const w of adopted) if (this.onScreen(w)) { w.rect = this.worldRect(w); w.max = false; w.snapZone = null; }
    this.boards.push(board);
    for (const w of adopted) { this.assignBoard(w); this.sync(w); }
    this.goToBoard(board);
    this.changed('board'); bus.emit('boards:changed');
    return board;
  }
  goToBoard(b, { animate = true } = {}) {
    if (typeof b === 'number') b = this.boardById(b);
    if (!b) return;
    if (b.ws !== this.active) this.switchWorkspace(b.ws);
    this.panTo(b.x, b.y, { animate });
    const top = this.membersOf(b).filter((w) => !w.min).sort((a, z) => z.z - a.z)[0];
    if (top) this.focus(top); else if (this.focused && this.focused.board !== b.id) { this.focused.el.classList.remove('focus'); this.focused = null; this.changed('focus', true); }
    bus.emit('boards:changed');
  }
  stepBoard(dir) {
    const list = this.boardsOf(); if (!list.length) return false;
    this.settle();
    const cur = this.viewBoard(); const c = this.cam();
    let i = cur ? list.indexOf(cur) + dir : (dir > 0 ? list.findIndex((b) => b.x > c.x + 4) : list.map((b) => b.x < c.x - 4).lastIndexOf(true));
    if (i < 0) i = cur ? list.length - 1 : (dir > 0 ? 0 : list.length - 1);
    this.goToBoard(list[((i % list.length) + list.length) % list.length]);
    return true;
  }
  renameBoard(b, name) { if (name && name.trim()) { b.name = name.trim().slice(0, 40); this.changed('board'); bus.emit('boards:changed'); } }
  /** Delete a board; its windows stay where they are as ordinary windows. */
  removeBoard(b) {
    for (const w of this.membersOf(b)) { w.board = null; w.max = false; w.snapZone = null; w.restoreRect = null; this.render(w); this.sync(w); }
    this.boards = this.boards.filter((x) => x !== b);
    this.changed('board'); bus.emit('boards:changed');
  }
  /** Move a board, windows and all. */
  moveBoard(b, x, y, { quiet = false } = {}) {
    const dx = Math.round(x) - b.x; const dy = Math.round(y) - b.y;
    if (!dx && !dy) return;
    b.x += dx; b.y += dy;
    for (const w of this.membersOf(b)) { w.rect = { ...w.rect, x: w.rect.x + dx, y: w.rect.y + dy }; if (w.restoreRect) w.restoreRect = { ...w.restoreRect, x: w.restoreRect.x + dx, y: w.restoreRect.y + dy }; this.render(w); }
    bus.emit('boards:changed');
    if (!quiet) this.changed('board');
  }

  // ───────── canvas (camera) ─────────
  canvasOn() { return settings.canvas !== false; }
  cam(ws = this.active) { return this.cams[ws] || (this.cams[ws] = { x: 0, y: 0 }); }
  onScreen(win) { return (win.max || !!win.snapZone) && !win.board; } // board windows live on the plane
  /** A window's rectangle in world coordinates. */
  worldRect(win) {
    const r = win.max && !win.board ? { x: 0, y: 0, w: this.W, h: this.H } : win.rect;
    if (!this.onScreen(win)) return { ...r };
    const c = this.cam(win.ws);
    return { x: r.x + c.x, y: r.y + c.y, w: r.w, h: r.h };
  }
  /** The visible area in world coordinates. */
  viewRect(ws = this.active) { const c = this.cam(ws); return { x: c.x, y: c.y, w: this.W / this.zoom, h: this.H / this.zoom }; }
  /** Scale of the plane. Floating windows are drawn scaled; snapped/maximized ones stay as they are. */
  setZoom(z) { this.zoom = z; document.body.classList.toggle('zoomed', z !== 1); }
  /** Move the camera of the active workspace. quiet: no persist/changed event (used while dragging). */
  panTo(x, y, { animate = false, quiet = false } = {}) {
    const c = this.cam();
    if (!this.canvasOn()) { x = 0; y = 0; }
    x = Math.round(x); y = Math.round(y);
    cancelAnimationFrame(this.panAnim); this.panRun = null; this.panFinish = null;
    if (animate && !settings.reduceMotion && (Math.abs(x - c.x) + Math.abs(y - c.y)) > 2) {
      const x0 = c.x; const y0 = c.y; const t0 = performance.now(); const D = 260;
      const run = (this.panRun = {}); // a newer pan supersedes this one
      const finish = () => { if (this.panRun !== run || run.done) return; run.done = true; cancelAnimationFrame(this.panAnim); this.applyPan(x, y); if (!quiet) this.changed('pan'); };
      const step = (t) => {
        if (this.panRun !== run) return;
        const k = Math.min(1, (t - t0) / D); const e = 1 - Math.pow(1 - k, 3);
        if (k >= 1) return finish();
        this.applyPan(x0 + (x - x0) * e, y0 + (y - y0) * e);
        this.panAnim = requestAnimationFrame(step);
      };
      this.panAnim = requestAnimationFrame(step);
      this.panFinish = finish;
      setTimeout(finish, D + 120); // frames don't run while Elysius IDE is hidden: finish anyway
      return;
    }
    this.applyPan(x, y);
    if (!quiet) this.changed('pan');
  }
  /** Jump to the end of a pan that is still moving, so what follows sees where it was going. */
  settle() { const f = this.panFinish; this.panFinish = null; if (f) f(); }
  panBy(dx, dy, opts) { const c = this.cam(); this.panTo(c.x + dx, c.y + dy, opts); }
  applyPan(x, y) {
    const c = this.cam(); c.x = Math.round(x); c.y = Math.round(y);
    for (const w of this.windows) if (w.ws === this.active && !this.onScreen(w)) this.render(w);
    this.renderPan();
  }
  renderPan() {
    const c = this.cam(); const z = this.zoom; const g = 32 * z;
    const grid = this.desk && this.desk.querySelector('#grid');
    if (grid) { // one layer moved by the GPU; only its pitch changes while zooming
      const mod = (v) => ((v % g) + g) % g;
      grid.style.backgroundSize = `${g}px ${g}px`;
      grid.style.translate = `${Math.round(mod(-c.x * z) - g)}px ${Math.round(mod(-c.y * z) - g)}px`;
    }
    bus.emit('wm:pan', c);
  }
  /** Bring a floating window into view if it is (mostly) off screen. */
  reveal(win, force = false) {
    if (!win || win.closed || win.ws !== this.active || this.onScreen(win) || !this.canvasOn()) return;
    const home = win.board ? this.boardById(win.board) : null;
    if (home) {
      const v2 = this.viewRect(); const vis = Math.min(win.rect.x + win.rect.w, v2.x + v2.w) - Math.max(win.rect.x, v2.x) >= Math.min(120, win.rect.w) && Math.min(win.rect.y + win.rect.h, v2.y + v2.h) - Math.max(win.rect.y, v2.y) >= Math.min(60, win.rect.h);
      if (force || !vis) this.panTo(home.x, home.y, { animate: true });
      return;
    }
    const r = win.rect; const v = this.viewRect();
    const ox = Math.min(r.x + r.w, v.x + v.w) - Math.max(r.x, v.x); const oy = Math.min(r.y + r.h, v.y + v.h) - Math.max(r.y, v.y);
    if (!force && ox >= Math.min(120, r.w) && oy >= Math.min(60, r.h)) return;
    this.panTo(r.x + r.w / 2 - this.W / 2, r.y + Math.min(r.h, this.H) / 2 - this.H / 2, { animate: true });
  }

  /** Pan so a window sits in the middle of the screen (its board, if it is on one). */
  center(win) {
    if (!win || win.closed || win.ws !== this.active || this.onScreen(win) || !this.canvasOn()) return;
    const home = win.board ? this.boardById(win.board) : null;
    if (home) { this.panTo(home.x, home.y, { animate: true }); return; }
    const r = win.rect;
    // A window taller than the screen keeps its title bar visible.
    this.panTo(r.x + r.w / 2 - this.W / 2, r.h + 32 > this.H ? r.y - 16 : r.y + r.h / 2 - this.H / 2, { animate: true });
  }
  /** Bring up a window the user asked for (shortcut, taskbar, dock, menu): show it and centre it. */
  go(win) {
    if (!win || win.closed) return;
    if (win.ws !== this.active) this.switchWorkspace(win.ws);
    this.restore(win);
    this.focus(win, { reveal: false });
    this.center(win);
  }
  /** Is enough of the window on screen to work with it? */
  inView(win) {
    if (this.onScreen(win) || !this.canvasOn()) return true;
    const r = win.rect; const v = this.viewRect(win.ws);
    return Math.min(r.x + r.w, v.x + v.w) - Math.max(r.x, v.x) >= Math.min(120, r.w) && Math.min(r.y + r.h, v.y + v.h) - Math.max(r.y, v.y) >= Math.min(60, r.h);
  }

  init(desktop) {
    this.desk = desktop;
    this.preview = desktop.querySelector('#snap-preview');
    this.guides = desktop.querySelector('#guides');
    new ResizeObserver(() => this.onDesktopResize()).observe(desktop);
    this.lastDesk = { w: desktop.clientWidth, h: desktop.clientHeight };
  }

  register(app) {
    app.size = app.size || [720, 460];
    app.min = app.min || [260, 140];
    this.apps.set(app.id, app);
  }

  get W() { return this.desk.clientWidth; }
  get H() { return this.desk.clientHeight; }

  // ───────── lifecycle ─────────
  async open(appId, opts = {}) {
    const app = this.apps.get(appId);
    if (!app) { toast(`unknown tool: ${appId}`, 'error'); return null; }
    if (app.singleton) {
      const ex = this.windows.find((w) => w.app.id === appId);
      if (ex) { if (ex.ws !== this.active) this.moveToWorkspace(ex, this.active); this.restore(ex); this.focus(ex); if (opts.state && ex.instance && ex.instance.apply) ex.instance.apply(opts.state); return ex; }
    }
    const win = new Win(this, app, opts);
    win.ws = Math.max(0, Math.min(win.ws, this.count - 1));
    win.board = opts.board && this.boardById(opts.board) ? opts.board : null;
    if (opts.rect) win.rect = { ...opts.rect };
    else win.rect = this.placeNew(app.size);
    if (opts.rect) this.fit(win);
    if (!this.restoring && !win.board && !opts.maximized && !opts.snap) this.assignBoard(win);
    this.windows.push(win);
    this.desk.appendChild(win.el);
    win.el.classList.add('opening');
    setTimeout(() => win.el.classList.remove('opening'), 200);
    if (win.pinned && win.pinBtn) win.pinBtn.classList.add('on'), win.el.classList.add('pinned');
    this.render(win);
    if (opts.maximized) this.maximize(win, true);
    else if (opts.snap) this.snap(win, opts.snap, true);
    if (opts.focus !== false) this.focus(win); else { win.z = ++this.z; this.stack(win); }
    try {
      win.instance = (await app.create(win, opts.state || {})) || {};
    } catch (e) {
      console.error(e);
      win.body.innerHTML = `<div class="empty"><div><b>This window crashed</b>${esc(e.message)}</div></div>`;
      win.instance = {};
    }
    if (opts.minimized) this.minimize(win, true);
    this.sync(win);
    this.changed('open');
    bus.emit('wm:open', win);
    return win;
  }

  async close(win, force = false) {
    if (win.closed) return true;
    if (!force && win.instance && win.instance.canClose) {
      const ok = await win.instance.canClose();
      if (!ok) return false;
    }
    if (this.fsWin === win) this.exitFullscreen();
    bus.emit('wm:closing', win); // lets Ctrl+Shift+T reopen it
    win.closed = true;
    try { win.instance && win.instance.destroy && win.instance.destroy(); } catch (e) { console.error(e); }
    win.ro.disconnect();
    this.windows = this.windows.filter((w) => w !== win);
    this.history = this.history.filter((w) => w !== win);
    win.el.classList.add('closing');
    setTimeout(() => win.el.remove(), 130);
    if (this.focused === win) { this.focused = null; this.focusTop(); }
    this.changed('close');
    bus.emit('wm:close', win);
    return true;
  }

  async closeAll(ws = null) {
    for (const w of [...this.windows]) if (ws === null || w.ws === ws) if (!(await this.close(w))) return false;
    return true;
  }

  placeNew([w, hgt]) {
    this.settle();
    const W = this.W; const H = this.H;
    w = Math.min(w, W - 20); hgt = Math.min(hgt, H - 20);
    // Cascade from the focused window, otherwise centre-ish with jitter.
    const vis = this.windows.filter((x) => x.visible);
    const c = this.cam();
    let x; let y;
    if (this.focused && this.focused.visible && !this.focused.max) { const fr = this.worldRect(this.focused); x = fr.x - c.x + 28; y = fr.y - c.y + 28; }
    else { x = (W - w) / 2 + (vis.length % 5) * 24 - 48; y = (H - hgt) / 2.4 + (vis.length % 5) * 24 - 48; }
    if (x + w > W - 4 || y + hgt > H - 4) { x = 20 + (vis.length % 6) * 24; y = 16 + (vis.length % 6) * 24; }
    return { x: Math.max(0, Math.round(x)) + c.x, y: Math.max(0, Math.round(y)) + c.y, w: Math.round(w), h: Math.round(hgt) };
  }

  // ───────── rendering ─────────
  render(win) {
    const r = win.max && !win.board ? { x: 0, y: 0, w: this.W, h: this.H } : win.rect;
    const pinned = this.onScreen(win);
    const c = pinned ? { x: 0, y: 0 } : this.cam(win.ws);
    const z = pinned || win.ws !== this.active ? 1 : this.zoom;
    const s = win.el.style;
    s.translate = `${Math.round((r.x - c.x) * z)}px ${Math.round((r.y - c.y) * z)}px`;
    s.scale = z === 1 ? '' : String(z);
    s.width = r.w + 'px'; s.height = r.h + 'px';
  }
  stack(win) { win.el.style.zIndex = String((win.pinned ? 20000 : 0) + win.z); }
  sync(win) {
    const vis = win.visible;
    const was = win.el.style.display !== 'none';
    win.el.style.display = vis ? '' : 'none';
    win.el.classList.toggle('max', win.max);
    win.maxBtn.innerHTML = icon(win.max ? 'restore' : 'max');
    if (vis && !was && win.instance && win.instance.onShow) setTimeout(() => win.instance.onShow(), 0);
    if (!vis && was && win.instance && win.instance.onHide) win.instance.onHide();
  }

  focus(win, { reveal = true } = {}) {
    if (!win || win.closed) return;
    if (this.fsWin && this.fsWin !== win) this.exitFullscreen();
    if (this.focused !== win) {
      if (this.focused) this.focused.el.classList.remove('focus');
      this.focused = win;
      win.el.classList.add('focus');
      this.history = this.history.filter((w) => w !== win); this.history.push(win);
      if (win.instance && win.instance.onFocus) win.instance.onFocus();
      bus.emit('wm:focus', win);
    }
    if (reveal && !this.restoring) this.reveal(win);
    if (win.z !== this.z) { win.z = ++this.z; this.stack(win); }
    if (this.z > 15000) this.normalizeZ();
    this.changed('focus', true);
  }
  normalizeZ() {
    const sorted = [...this.windows].sort((a, b) => a.z - b.z);
    sorted.forEach((w, i) => { w.z = 10 + i; this.stack(w); });
    this.z = 10 + sorted.length;
  }
  focusTop() {
    let cands = this.history.filter((w) => w.visible);
    if (!cands.length) cands = this.windows.filter((w) => w.visible).sort((a, b) => (a.pinned - b.pinned) || a.z - b.z);
    const top = cands.filter((w) => this.inView(w)).pop(); // never move the view just to pick a window
    if (top) this.focus(top, { reveal: false }); else if (this.focused) { this.focused.el.classList.remove('focus'); this.focused = null; this.changed('focus', true); }
  }
  /** Most recently focused window of an app on the current workspace (null if it has none). */
  recent(appId) {
    const list = this.history.filter((w) => w.app.id === appId && !w.closed).reverse();
    const rest = this.windows.filter((w) => w.app.id === appId && !list.includes(w)).sort((a, b) => b.z - a.z);
    const all = [...list, ...rest];
    return all.find((w) => w.ws === this.active && !w.min) || all.find((w) => w.ws === this.active) || null;
  }
  ofApp(appId) { return this.windows.filter((w) => w.app.id === appId); }

  // ───────── state changes ─────────
  minimize(win, instant = false) {
    if (win.min) return;
    if (this.fsWin === win) this.exitFullscreen();
    const btn = document.querySelector(`#taskbar .task[data-win="${win.id}"]`);
    if (!instant && btn && !settings.reduceMotion) {
      const a = win.el.getBoundingClientRect(); const b = btn.getBoundingClientRect();
      win.el.classList.add('minimizing');
      win.el.style.transformOrigin = '0 0';
      win.el.style.transform = `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width}, ${b.height / a.height})`;
      win.minT = setTimeout(() => { win.el.classList.remove('minimizing'); win.el.style.transform = ''; this.sync(win); }, 180);
    } else { win.min = true; this.sync(win); }
    win.min = true;
    if (this.focused === win) { win.el.classList.remove('focus'); this.focused = null; this.history = this.history.filter((w) => w !== win); this.history.unshift(win); this.focusTop(); }
    this.changed('min');
  }
  restore(win) {
    if (!win.min) return;
    clearTimeout(win.minT); win.el.classList.remove('minimizing'); win.el.style.transform = ''; // restored mid-animation
    win.min = false;
    win.el.classList.add('opening');
    setTimeout(() => win.el.classList.remove('opening'), 200);
    this.sync(win); this.changed('restore');
  }
  // ───────── full screen (one window covers the whole screen; the chrome is hidden) ─────────
  toggleFullscreen(win) { if (this.fsWin === win) this.exitFullscreen(); else this.enterFullscreen(win); }
  enterFullscreen(win) {
    if (!win || win.closed) return;
    this.exitFullscreen();
    this.restore(win);
    this.fsWin = win;
    win.el.classList.add('fullscreen'); document.body.classList.add('win-full');
    this.focus(win);
    bus.emit('wm:fullscreen', true);
  }
  exitFullscreen() {
    const win = this.fsWin; if (!win) return;
    this.fsWin = null;
    win.el.classList.remove('fullscreen'); document.body.classList.remove('win-full');
    this.render(win);
    bus.emit('wm:fullscreen', false);
  }

  maximize(win, quiet) {
    if (this.fsWin === win) this.exitFullscreen();
    this.settle();
    const b = (win.board && this.boardById(win.board)) || this.viewBoard();
    if (!win.max) {
      if (b) { if (!win.snapZone) win.restoreRect = { ...win.rect }; win.board = b.id; win.rect = { x: b.x, y: b.y, w: b.w, h: b.h }; }
      // A snapped window's rect is in screen coordinates: go back to its place on the plane first.
      else if (win.snapZone) { win.rect = win.restoreRect || this.worldRect(win); win.restoreRect = null; }
      win.max = true; win.snapZone = null; this.animate(win); this.render(win); this.sync(win); if (!quiet) this.changed('max');
    }
  }
  unmaximize(win) {
    if (this.fsWin === win) this.exitFullscreen();
    if (win.max) {
      win.max = false;
      if (win.board) { const b = this.boardById(win.board); win.rect = win.restoreRect || { x: b.x + b.w * 0.15, y: b.y + b.h * 0.1, w: b.w * 0.7, h: b.h * 0.8 }; win.restoreRect = null; }
      else { this.settle(); win.rect = this.intoView(win.rect, win.ws); win.restoreRect = null; } // you may have moved since
      this.animate(win); this.render(win); this.sync(win); this.changed('max');
    }
  }
  /** The same rect if it can be seen, otherwise moved to the middle of the current view. */
  intoView(r, ws) {
    const v = this.viewRect(ws); const w = Math.min(r.w, this.W); const hh = Math.min(r.h, this.H);
    const seen = r.x + w > v.x + 80 && r.x < v.x + this.W - 80 && r.y >= v.y && r.y < v.y + this.H - TITLE_H;
    return seen ? { x: r.x, y: r.y, w, h: hh } : { x: Math.round(v.x + (this.W - w) / 2), y: Math.round(v.y + (this.H - hh) / 2), w, h: hh };
  }
  toggleMax(win) { win.max ? this.unmaximize(win) : this.maximize(win); }
  setPinned(win, v) {
    win.pinned = v;
    if (win.pinBtn) win.pinBtn.classList.toggle('on', v); win.el.classList.toggle('pinned', v);
    this.stack(win); this.changed('pin');
    toast(v ? `${win.title}: always on top` : `${win.title}: normal stacking`, 'info', 'Window', 1500);
  }
  animate(win) {
    if (settings.reduceMotion) return;
    win.el.classList.add('animate-rect');
    clearTimeout(win.animT); win.animT = setTimeout(() => win.el.classList.remove('animate-rect'), 200);
  }

  zoneRect(zone, W = this.W, H = this.H) {
    const hw = Math.round(W / 2); const hh = Math.round(H / 2);
    const t3 = Math.round(W / 3);
    return {
      left: { x: 0, y: 0, w: hw, h: H }, right: { x: hw, y: 0, w: W - hw, h: H },
      top: { x: 0, y: 0, w: W, h: hh }, bottom: { x: 0, y: hh, w: W, h: H - hh },
      tl: { x: 0, y: 0, w: hw, h: hh }, tr: { x: hw, y: 0, w: W - hw, h: hh },
      bl: { x: 0, y: hh, w: hw, h: H - hh }, br: { x: hw, y: hh, w: W - hw, h: H - hh },
      l3: { x: 0, y: 0, w: t3, h: H }, c3: { x: t3, y: 0, w: t3, h: H }, r3: { x: 2 * t3, y: 0, w: W - 2 * t3, h: H },
      center: { x: Math.round(W * 0.15), y: Math.round(H * 0.1), w: Math.round(W * 0.7), h: Math.round(H * 0.8) },
      max: { x: 0, y: 0, w: W, h: H }
    }[zone];
  }
  snap(win, zone, quiet) {
    if (this.fsWin === win) this.exitFullscreen();
    if (zone === 'max') return this.maximize(win, quiet);
    this.settle();
    const b = (win.board && this.boardById(win.board)) || this.viewBoard();
    let r = this.zoneRect(zone, b ? b.w : this.W, b ? b.h : this.H); if (!r) return;
    if (!win.snapZone && !(win.max && win.restoreRect)) win.restoreRect = { ...win.rect };
    if (b) { win.board = b.id; r = { ...r, x: r.x + b.x, y: r.y + b.y }; }
    win.max = false; win.snapZone = zone; win.rect = { ...r };
    this.animate(win); this.render(win); this.sync(win);
    if (!quiet) this.changed('snap');
  }

  /** Leave a snapped / maximized state and return to the size the window had before it was snapped. */
  unsnap(win) {
    if (win.max) { this.unmaximize(win); return; }
    if (!win.snapZone) return;
    if (win.board) {
      const b = this.boardById(win.board);
      win.rect = win.restoreRect || { x: b.x + b.w * 0.15, y: b.y + b.h * 0.1, w: b.w * 0.7, h: b.h * 0.8 };
      win.snapZone = null; win.restoreRect = null; this.animate(win); this.render(win); this.sync(win); this.changed('snap'); return;
    }
    this.settle();
    const c = this.cam(win.ws);
    const z = this.zoneRect('center');
    const r = win.restoreRect || { ...z, x: z.x + c.x, y: z.y + c.y };
    win.snapZone = null; win.restoreRect = null;
    win.rect = this.intoView(r, win.ws);
    this.animate(win); this.render(win); this.sync(win); this.changed('snap');
  }
  /** Win+arrow style arrangement of one window (bound to Win+arrows and Ctrl+Alt+arrows). */
  arrowSnap(win, key) {
    if (!win || win.closed || win.min) return;
    if (this.fsWin === win) { this.exitFullscreen(); if (key === 'ArrowDown') return; }
    const z = win.max ? 'max' : win.snapZone;
    const go = (zone) => (zone === 'restore' ? this.unsnap(win) : zone === 'min' ? this.minimize(win) : this.snap(win, zone));
    const table = {
      ArrowLeft: { right: 'restore', tr: 'tl', br: 'bl', tl: 'tl', bl: 'bl', left: 'left', r3: 'c3', c3: 'l3', l3: 'l3' },
      ArrowRight: { left: 'restore', tl: 'tr', bl: 'br', tr: 'tr', br: 'br', right: 'right', l3: 'c3', c3: 'r3', r3: 'r3' },
      ArrowUp: { left: 'tl', right: 'tr', bl: 'left', br: 'right', bottom: 'restore', tl: 'tl', tr: 'tr', max: 'max' },
      ArrowDown: { max: 'restore', left: 'bl', right: 'br', tl: 'left', tr: 'right', top: 'restore', bl: 'bl', br: 'br' }
    }[key];
    if (!table) return;
    const fallback = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'max', ArrowDown: z ? 'restore' : 'min' }[key];
    go(table[z] || fallback);
  }

  // ───────── workspaces ─────────
  switchWorkspace(i) {
    if (i === this.active || i < 0 || i >= this.count) return;
    this.exitFullscreen();
    this.settle();
    this.active = i;
    for (const w of this.windows) { this.render(w); this.sync(w); }
    this.renderPan();
    this.focusTop();
    this.changed('workspace');
    bus.emit('wm:workspace', i);
  }
  moveToWorkspace(win, i) {
    if (i < 0 || i >= this.count) return; if (this.fsWin === win) this.exitFullscreen();
    if (win.board && i !== win.ws) { win.board = null; win.max = false; win.snapZone = null; win.restoreRect = null; }
    if (!this.onScreen(win) && i !== win.ws) { const a = this.cam(win.ws); const b = this.cam(i); win.rect = { ...win.rect, x: win.rect.x - a.x + b.x, y: win.rect.y - a.y + b.y }; this.render(win); }
    win.ws = i; this.sync(win); if (this.focused === win && i !== this.active) this.focusTop(); this.changed('workspace'); }
  workspaceCount() { return this.count; }
  maxWorkspaces() { return MAX_WORKSPACES; }
  setWorkspaceCount(n) { this.count = Math.max(1, Math.min(MAX_WORKSPACES, n | 0)); }
  /** Close a workspace's windows (each may veto) and renumber the ones after it. */
  async removeWorkspace(i) {
    if (this.count <= 1 || i < 0 || i >= this.count) return false;
    for (const w of [...this.windows]) if (w.ws === i && !(await this.close(w))) return false;
    this.exitFullscreen();
    this.settle();
    for (const w of this.windows) if (w.ws > i) w.ws--;
    this.cams.splice(i, 1);
    this.boards = this.boards.filter((b) => b.ws !== i);
    for (const b of this.boards) if (b.ws > i) b.ws--;
    this.count--;
    if (this.active > i || this.active >= this.count) this.active = Math.max(0, this.active - 1);
    for (const w of this.windows) { this.render(w); this.sync(w); }
    this.renderPan();
    this.focusTop();
    this.changed('workspace');
    return true;
  }

  // ───────── arrangement ─────────
  /** Windows that Tile / Cascade arrange: those of the board you are on, else the loose ones. */
  arrangeable() { const b = this.viewBoard(); return this.windows.filter((w) => w.visible && (b ? w.board === b.id : !w.board)); }
  tile() {
    this.exitFullscreen();
    this.settle();
    const vis = this.arrangeable();
    if (!vis.length) return;
    const n = vis.length; const cols = Math.ceil(Math.sqrt(n * (this.W / this.H) / 1.4)); const rows = Math.ceil(n / cols);
    const gap = 6;
    vis.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x).forEach((w, i) => {
      const c = i % cols; const r = Math.floor(i / cols);
      const colsInRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
      const cw = (this.W - gap * (colsInRow + 1)) / colsInRow; const rh = (this.H - gap * (rows + 1)) / rows;
      w.max = false; w.snapZone = null; w.restoreRect = null;
      const cm = this.cam();
      w.rect = { x: Math.round(gap + c * (cw + gap)) + cm.x, y: Math.round(gap + r * (rh + gap)) + cm.y, w: Math.round(cw), h: Math.round(rh) };
      this.animate(w); this.render(w); this.sync(w);
    });
    this.changed('tile');
  }
  cascade() {
    this.exitFullscreen();
    this.settle();
    const vis = this.arrangeable().sort((a, b) => a.z - b.z);
    vis.forEach((w, i) => {
      w.max = false; w.snapZone = null; w.restoreRect = null;
      const ww = Math.min(w.app.size[0], this.W - 200); const hh = Math.min(w.app.size[1], this.H - 160);
      const cm = this.cam();
      w.rect = { x: 24 + (i % 10) * 30 + cm.x, y: 16 + (i % 10) * 28 + cm.y, w: ww, h: hh };
      this.animate(w); this.render(w); this.sync(w);
    });
    this.changed('cascade');
  }
  showDesktop() {
    const vis = this.windows.filter((w) => w.visible);
    if (vis.length) { this._shown = vis; vis.forEach((w) => this.minimize(w, true)); }
    else if (this._shown) { this._shown.forEach((w) => this.restore(w)); this._shown = null; this.focusTop(); }
  }
  cycle(dir = 1) {
    const vis = this.windows.filter((w) => w.ws === this.active && !w.closed).sort((a, b) => a.id - b.id);
    if (!vis.length) return;
    const i = vis.indexOf(this.focused);
    const next = vis[(i + dir + vis.length) % vis.length];
    this.restore(next); this.focus(next);
  }

  // ───────── drag & resize ─────────
  magnetEdges(win) {
    const c = this.cam(win.ws);
    const xs = [c.x, c.x + this.W]; const ys = [c.y, c.y + this.H];
    for (const w of this.windows) {
      if (w === win || !w.visible || w.max) continue;
      const r = this.worldRect(w);
      xs.push(r.x, r.x + r.w); ys.push(r.y, r.y + r.h);
    }
    return { xs, ys };
  }
  snapAxis(a, b, cands, t) {
    // a, b: the two edges of the moving rect on this axis. Returns {delta, at} or null.
    let best = null;
    for (const c of cands) {
      for (const e of [a, b]) {
        const d = c - e;
        if (Math.abs(d) <= t && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, at: c };
      }
    }
    return best;
  }
  showGuides(gx, gy) {
    this.guides.innerHTML = '';
    const c = this.cam();
    if (gx !== null && gx !== undefined) this.guides.appendChild(h('i.v', { style: { left: (gx - c.x) + 'px' } }));
    if (gy !== null && gy !== undefined) this.guides.appendChild(h('i.h', { style: { top: (gy - c.y) + 'px' } }));
  }
  detectZone(px, py) {
    if (!settings.snap) return null;
    const W = this.W; const H = this.H;
    const L = px <= EDGE; const R = px >= W - EDGE; const T = py <= EDGE; const B = py >= H - EDGE;
    if ((L && py < CORNER) || (T && px < CORNER)) return 'tl';
    if ((R && py < CORNER) || (T && px > W - CORNER)) return 'tr';
    if ((L && py > H - CORNER) || (B && px < CORNER)) return 'bl';
    if ((R && py > H - CORNER) || (B && px > W - CORNER)) return 'br';
    if (T) return 'max';
    if (L) return 'left';
    if (R) return 'right';
    if (B) return 'bottom';
    return null;
  }
  showPreview(zone) {
    const p = this.preview;
    if (!zone) { p.classList.remove('on'); return; }
    const r = this.zoneRect(zone);
    Object.assign(p.style, { left: r.x + 4 + 'px', top: r.y + 4 + 'px', width: r.w - 8 + 'px', height: r.h - 8 + 'px' });
    p.dataset.label = { max: 'Maximize', left: 'Left half', right: 'Right half', bottom: 'Bottom half', tl: 'Top left', tr: 'Top right', bl: 'Bottom left', br: 'Bottom right' }[zone] || zone.toUpperCase();
    p.classList.add('on');
  }

  beginDrag(win, e) {
    if (this.fsWin === win) return;
    e.preventDefault();
    this.settle();
    const deskR = this.desk.getBoundingClientRect();
    const sx = e.clientX; const sy = e.clientY;
    const cam = this.cam(win.ws); const c0 = { ...cam };
    let r0 = this.worldRect(win);
    let moved = false; let zone = null; let last = null; let edgeLoop = 0;
    // Alt (or snapping turned off) + pointer at a screen edge carries the window across the canvas.
    const edgePan = () => {
      edgeLoop = 0;
      if (!last || !this.canvasOn() || !(last.altKey || !settings.snap)) return;
      const px = last.clientX - deskR.left; const py = last.clientY - deskR.top; const E = 28; const sp = 14;
      const vx = px < E ? -sp : px > this.W - E ? sp : 0; const vy = py < E ? -sp : py > this.H - E ? sp : 0;
      if (!vx && !vy) return;
      this.panBy(vx, vy, { quiet: true });
      move(last);
    };
    const target = e.currentTarget; target.setPointerCapture(e.pointerId);
    const move = (ev) => {
      last = ev;
      const dx = ev.clientX - sx + (cam.x - c0.x); const dy = ev.clientY - sy + (cam.y - c0.y);
      if (!moved) {
        if (Math.hypot(dx, dy) < 4) return;
        moved = true;
        document.body.classList.add('wm-busy'); win.el.classList.add('dragging');
        if (win.max || win.snapZone) {
          // Tear out of maximized/snapped state, keeping the grab point proportional.
          const rr = win.restoreRect || { w: win.app.size[0], h: win.app.size[1] };
          const ratio = (sx - deskR.left - (r0.x - c0.x)) / r0.w;
          r0 = { x: Math.round(sx - deskR.left + c0.x - ratio * rr.w), y: r0.y, w: rr.w, h: rr.h };
          win.max = false; win.snapZone = null; win.restoreRect = null;
          this.sync(win);
        }
      }
      let x = r0.x + dx; let y = r0.y + dy;
      let gx = null; let gy = null;
      if (settings.magnet > 0 && !ev.altKey) {
        const { xs, ys } = this.magnetEdges(win);
        const mx = this.snapAxis(x, x + r0.w, xs, settings.magnet); if (mx) { x += mx.delta; gx = mx.at; }
        const my = this.snapAxis(y, y + r0.h, ys, settings.magnet); if (my) { y += my.delta; gy = my.at; }
      }
      y = Math.max(cam.y, Math.min(y, cam.y + this.H - TITLE_H));
      x = Math.max(cam.x - r0.w + 80, Math.min(x, cam.x + this.W - 80));
      win.rect = { x: Math.round(x), y: Math.round(y), w: r0.w, h: r0.h };
      this.render(win);
      this.showGuides(gx, gy);
      zone = ev.altKey ? null : this.detectZone(ev.clientX - deskR.left, ev.clientY - deskR.top);
      this.showPreview(zone);
      if (edgeLoop === 0) edgeLoop = requestAnimationFrame(edgePan);
    };
    const up = () => {
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up);
      document.body.classList.remove('wm-busy'); win.el.classList.remove('dragging');
      cancelAnimationFrame(edgeLoop); edgeLoop = -1; last = null;
      this.showPreview(null); this.showGuides();
      if (cam.x !== c0.x || cam.y !== c0.y) this.changed('pan', true);
      if (moved) {
        win.board = null; // decided again by where it was dropped
        if (!zone) this.assignBoard(win);
        if (zone) { win.restoreRect = { ...r0, x: win.rect.x, y: win.rect.y }; this.snap(win, zone); if (zone === 'max') win.restoreRect = { ...r0 }; }
        this.changed('move');
      }
    };
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', up); target.addEventListener('pointercancel', up);
  }

  beginResize(win, e, dir) {
    e.preventDefault(); e.stopPropagation();
    if (win.max || this.fsWin === win) return;
    this.settle();
    this.focus(win, { reveal: false });
    const target = e.currentTarget; target.setPointerCapture(e.pointerId);
    if (win.snapZone) win.rect = this.worldRect(win); // leaves the screen-pinned state below
    const cam = this.cam(win.ws);
    const sx = e.clientX; const sy = e.clientY; const r0 = { ...win.rect };
    const [minW, minH] = win.app.min;
    const edges = this.magnetEdges(win);
    document.body.classList.add('wm-busy'); win.el.classList.add('resizing');
    win.snapZone = null;
    const move = (ev) => {
      const dx = ev.clientX - sx; const dy = ev.clientY - sy;
      let { x, y, w, h: hh } = r0; let gx = null; let gy = null;
      const t = ev.altKey ? 0 : settings.magnet;
      const near = (v, cands) => { for (const c of cands) if (Math.abs(c - v) <= t) return c; return null; };
      if (dir.includes('e')) { let right = r0.x + r0.w + dx; const c = near(right, edges.xs); if (c !== null) { right = c; gx = c; } w = Math.max(minW, right - x); }
      if (dir.includes('s')) { let bottom = r0.y + r0.h + dy; const c = near(bottom, edges.ys); if (c !== null) { bottom = c; gy = c; } hh = Math.max(minH, Math.min(bottom, cam.y + this.H) - y); }
      if (dir.includes('w')) { let left = r0.x + dx; const c = near(left, edges.xs); if (c !== null) { left = c; gx = c; } left = Math.min(left, r0.x + r0.w - minW); w = r0.x + r0.w - left; x = left; }
      if (dir.includes('n')) { let top = Math.max(cam.y, r0.y + dy); const c = near(top, edges.ys); if (c !== null) { top = c; gy = c; } top = Math.min(top, r0.y + r0.h - minH); hh = r0.y + r0.h - top; y = top; }
      win.rect = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(hh) };
      this.render(win);
      this.showGuides(gx, gy);
      win.sizeEl.textContent = `${win.rect.w}×${win.rect.h}`;
    };
    const up = () => {
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up);
      document.body.classList.remove('wm-busy'); win.el.classList.remove('resizing');
      this.showGuides();
      win.board = null; this.assignBoard(win);
      this.changed('resize');
    };
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', up); target.addEventListener('pointercancel', up);
  }

  /** Keep a window entirely on the desktop (shrinking it if it is bigger than the desktop). */
  fit(win) {
    const W = this.W; const H = this.H; const r = win.rect;
    if (!W || !H) return;
    // Never narrower/shorter than the CSS minimum, or the window would hang off the edge on tiny screens.
    r.w = Math.min(Math.max(r.w, MIN_W), W); r.h = Math.min(Math.max(r.h, MIN_H), H);
    if (this.canvasOn() && (!win.snapZone || win.board)) return; // on the canvas a window may live anywhere
    r.x = Math.max(0, Math.min(r.x, W - r.w)); r.y = Math.max(0, Math.min(r.y, H - r.h));
  }
  onDesktopResize() {
    const W = this.W; const H = this.H;
    if (!W || !H) return;
    // Scale floating windows with the desktop so an arrangement keeps its shape on any screen size.
    const last = this.lastDesk; const sx = last && last.w ? W / last.w : 1; const sy = last && last.h ? H / last.h : 1;
    // Boards keep matching the screen: scale them (and their windows) with it, and stay on the one you were on.
    const on = this.boards.find((b) => b.ws === this.active && Math.abs(b.x - this.cam().x) < 4 && Math.abs(b.y - this.cam().y) < 4);
    for (const b of this.boards) {
      const o = { ...b };
      Object.assign(b, { x: Math.round(b.x * sx), y: Math.round(b.y * sy), w: Math.round(b.w * sx), h: Math.round(b.h * sy) });
      for (const w of this.membersOf(b)) w.rect = { x: Math.round(b.x + (w.rect.x - o.x) * sx), y: Math.round(b.y + (w.rect.y - o.y) * sy), w: Math.round(w.rect.w * sx), h: Math.round(w.rect.h * sy) };
    }
    if (on) { const c = this.cam(); c.x = on.x; c.y = on.y; }
    for (const w of this.windows) {
      if (w.board) { this.render(w); continue; }
      if (w.snapZone) w.rect = this.zoneRect(w.snapZone);
      else {
        const c = this.cam(w.ws); // scale around the camera so the visible arrangement keeps its shape
        w.rect = { x: c.x + (w.rect.x - c.x) * sx, y: c.y + (w.rect.y - c.y) * sy, w: w.rect.w * sx, h: w.rect.h * sy };
        this.fit(w);
      }
      this.render(w);
    }
    this.lastDesk = { w: W, h: H };
    bus.emit('boards:changed');
  }

  // ───────── menus ─────────
  windowMenu(win, x, y, opts = {}) {
    const wsItems = [];
    for (let i = 0; i < this.count; i++) wsItems.push({ label: `Move to ${this.label(i)}`, check: win.ws === i, action: () => this.moveToWorkspace(win, i), key: `⇧⌥${i + 1}` });
    menu(x, y, [
      { header: win.title },
      { label: 'Always on top', check: win.pinned, action: () => this.setPinned(win, !win.pinned) },
      { label: this.fsWin === win ? 'Exit full screen' : 'Full screen', action: () => this.toggleFullscreen(win), key: '⌃⇧F' },
      { label: win.max ? 'Restore' : 'Maximize', action: () => this.toggleMax(win), key: '⌃↑' },
      { label: 'Minimize', action: () => this.minimize(win), key: '⌃↓' },
      '-',
      { label: 'Snap left half', action: () => this.snap(win, 'left'), key: '⌃←' },
      { label: 'Snap right half', action: () => this.snap(win, 'right'), key: '⌃→' },
      { label: 'Snap top / bottom', action: () => this.snap(win, win.snapZone === 'top' ? 'bottom' : 'top') },
      { label: 'Snap quarter', action: () => this.snap(win, ['tl', 'tr', 'br', 'bl'][(['tl', 'tr', 'br', 'bl'].indexOf(win.snapZone) + 1) % 4]) },
      { label: 'Snap thirds', action: () => this.snap(win, ['l3', 'c3', 'r3'][(['l3', 'c3', 'r3'].indexOf(win.snapZone) + 1) % 3]) },
      { label: 'Center', action: () => this.snap(win, 'center') },
      '-',
      ...wsItems,
      '-',
      { label: 'Duplicate window', action: () => this.duplicate(win), disabled: !!win.app.singleton, key: '⌃⇧D' },
      { label: 'Rename…', action: async () => { const t = await prompt('Rename window', win.title); if (t !== null) win.setTitle(t.trim()); } },
      '-',
      { label: 'Close', danger: true, action: () => this.close(win), key: '⌃W' }
    ], opts);
  }
  duplicate(win) {
    const state = win.instance && win.instance.serialize ? win.instance.serialize() : {};
    const r = this.worldRect(win);
    return this.open(win.app.id, { state, rect: { ...r, x: r.x + 28, y: r.y + 28 } });
  }

  // ───────── persistence ─────────
  serialize() {
    return {
      v: 1, active: this.active, desk: { w: this.W, h: this.H },
      cams: Array.from({ length: this.count }, (_, i) => ({ ...this.cam(i) })),
      boards: this.boards.map((b) => ({ ...b })),
      windows: [...this.windows].sort((a, b) => a.z - b.z).map((w) => {
        let state = {};
        try { state = w.instance && w.instance.serialize ? w.instance.serialize() : {}; } catch (e) { console.error(e); }
        return { app: w.app.id, ws: w.ws, board: w.board || undefined, rect: w.rect, restoreRect: w.restoreRect, min: w.min, max: w.max, pinned: w.pinned, snap: w.snapZone, title: w.title !== w.app.title ? w.title : undefined, state, focused: w === this.focused };
      })
    };
  }
  async restoreLayout(layout, { replace = true } = {}) {
    if (!layout || !Array.isArray(layout.windows)) return;
    if (replace && !(await this.closeAll())) return;
    const sx = layout.desk && layout.desk.w ? this.W / layout.desk.w : 1;
    const sy = layout.desk && layout.desk.h ? this.H / layout.desk.h : 1;
    const scale = (r) => r && ({ x: Math.round(r.x * sx), y: Math.round(r.y * sy), w: Math.round(r.w * sx), h: Math.round(r.h * sy) });
    this.restoring = true;
    let focusWin = null;
    this.active = Math.max(0, Math.min(this.count - 1, layout.active || 0));
    // Layouts saved with cameras are in world coordinates. Presets and older layouts are in screen
    // coordinates: they are placed in the current view of their workspace.
    const hasCams = Array.isArray(layout.cams);
    if (hasCams) layout.cams.forEach((c, i) => { if (c && i < this.count) this.cams[i] = { x: Math.round((c.x || 0) * sx), y: Math.round((c.y || 0) * sy) }; });
    const place = (r, ws) => { if (!r || hasCams) return r; const c = this.cam(Math.max(0, Math.min(this.count - 1, ws ?? this.active))); return { ...r, x: r.x + c.x, y: r.y + c.y }; };
    if (Array.isArray(layout.boards)) {
      this.boards = layout.boards.filter((b) => b && b.ws < this.count).map((b) => ({ ...b, ...scale(b) }));
      this.nextBoard = Math.max(0, ...this.boards.map((b) => b.id)) + 1;
    }
    for (const w of layout.windows) {
      if (!this.apps.has(w.app)) continue;
      if (w.board && this.boardById(w.board)) {
        const win = await this.open(w.app, { rect: scale(w.rect), board: w.board, workspace: w.ws, pinned: w.pinned, minimized: w.min, title: w.title, state: w.state, focus: false });
        if (win) { win.max = !!w.max; win.snapZone = w.snap || null; win.restoreRect = w.restoreRect ? scale(w.restoreRect) : null; if (w.focused) focusWin = win; }
        continue;
      }
      const win = await this.open(w.app, { rect: w.snap ? scale(w.rect) : place(scale(w.rect), w.ws), workspace: w.ws, pinned: w.pinned, minimized: w.min, title: w.title, state: w.state, focus: false });
      if (win) { win.max = !!w.max; win.snapZone = w.snap || null; if (w.restoreRect) win.restoreRect = place(scale(w.restoreRect), w.ws); if (w.focused) focusWin = win; }
    }
    this.restoring = false;
    if (!Array.isArray(layout.boards)) for (const w of this.windows) if (!w.board) this.assignBoard(w); // presets applied onto a board
    for (const w of this.windows) { this.render(w); this.sync(w); }
    this.renderPan();
    bus.emit('boards:changed');
    if (focusWin && focusWin.visible) this.focus(focusWin); else this.focusTop();
    this.changed('restore');
  }

  changed(kind, light = false) {
    bus.emit('wm:changed', kind);
    if (!light && !this.restoring) bus.emit('wm:persist');
  }
}

export const wm = new WindowManager();
