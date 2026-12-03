'use strict';
// Desktop apps inside Elysius IDE windows (Windows). A program is started normally; its main window is
// then re-parented into Elysius IDE's window and kept in sync with a Elysius IDE window frame: position,
// size, clipping (so other windows, menus and the canvas edges can cover it), visibility and focus.
// Releasing (or quitting Elysius IDE) hands the window back to the desktop unchanged.
const fs = require('fs');
const path = require('path');
const os = require('os');
const W = require('../native/win32');

const IGNORE_CLASSES = new Set(['Windows.UI.Core.CoreWindow', 'Shell_TrayWnd', 'Progman', 'WorkerW', 'Button']);
const UWP_HOST = 'ApplicationFrameWindow';

module.exports = (core) => {
  const a = W.load();
  const C = W.C;
  const embeds = new Map(); // id -> { id, hwnd, pid, tid, title, orig: {style, ex, rect}, last }
  let next = 1;
  let appsCache = null; let appsAt = 0;

  const host = () => (core.hooks.native ? core.hooks.native.hwnd() : 0);
  const supported = () => !!(a && host());
  const need = () => { if (!a) throw new Error(process.platform === 'win32' ? 'The koffi module is missing: run npm install' : 'Running desktop apps inside Elysius IDE is only available on Windows'); if (!host()) throw new Error('Not available in this runtime'); };
  const ourPids = () => (core.hooks.native ? core.hooks.native.pids() : [process.pid]);

  // ── installed apps (Start Menu shortcuts) ──
  function startMenuDirs() {
    return [path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'), path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')];
  }
  function walkLnk(dir, depth, out) {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 4) walkLnk(p, depth + 1, out);
      else if (/\.lnk$/i.test(e.name)) out.push(p);
    }
  }
  function listApps() {
    if (appsCache && Date.now() - appsAt < 5 * 60000) return appsCache;
    const files = []; for (const d of startMenuDirs()) walkLnk(d, 0, files);
    const seen = new Map();
    for (const f of files) {
      const name = path.basename(f).replace(/\.lnk$/i, '');
      if (/uninstall|readme|help|documentation|release notes|license|website|manual/i.test(name)) continue;
      let target = '';
      try { target = core.hooks.native && core.hooks.native.shortcut ? core.hooks.native.shortcut(f) : ''; } catch { /* unreadable */ }
      if (target && !/\.exe$/i.test(target)) continue; // shortcuts to documents, web pages, folders
      if (/\\(unins\w*|uninstall\w*)\.exe$/i.test(target)) continue;
      const key = name.toLowerCase();
      if (!seen.has(key)) seen.set(key, { name, path: f, target, folder: path.basename(path.dirname(f)) });
    }
    appsCache = [...seen.values()].sort((x, y) => x.name.localeCompare(y.name));
    appsAt = Date.now();
    return appsCache;
  }

  // ── finding the window a launch produced ──
  const candidate = (w) => w.framed && !IGNORE_CLASSES.has(w.cls) && w.rect.w >= 200 && w.rect.h >= 120;
  const exeName = (p) => path.basename(p || '').toLowerCase();

  async function waitForWindow(before, exe, timeout = 20000) {
    const t0 = Date.now();
    let found = null;
    while (Date.now() - t0 < timeout) {
      await new Promise((r) => setTimeout(r, 250));
      const now = W.topWindows(a, { excludePids: ourPids() }).filter(candidate);
      found = now.find((w) => !before.has(w.hwnd));
      if (found) {
        // Splash screens come and go: give the window a moment and make sure it is still there.
        await new Promise((r) => setTimeout(r, 600));
        const again = W.topWindows(a, { excludePids: ourPids() }).filter(candidate).filter((w) => !before.has(w.hwnd));
        found = again.find((w) => w.pid === found.pid) || again[0] || null;
        if (found) return found;
      }
      // Single-instance apps that were already open answer by showing their existing window.
      if (exe && Date.now() - t0 > 3500) {
        const same = now.find((w) => exeName(W.exeOf(a, w.pid)) === exeName(exe));
        if (same) return same;
      }
    }
    return null;
  }

  // ── embedding ──
  function describe(w) { return { hwnd: w.hwnd, title: w.title, pid: w.pid, exe: W.exeOf(a, w.pid), cls: w.cls }; }
  function pub(e) { return { id: e.id, hwnd: e.hwnd, title: e.title, pid: e.pid, exe: e.exe, alive: a.IsWindow(e.hwnd) }; }

  /** A program that is still starting up can ignore the change of owner: try a few times. */
  async function attachWithRetry(hwnd) {
    for (let i = 0; ; i++) {
      try { return attach(hwnd); }
      catch (err) { if (!err.retry || i >= 6) throw err; await new Promise((r) => setTimeout(r, 250)); }
    }
  }

  function attach(hwnd) {
    need();
    hwnd = Number(hwnd);
    if (!a.IsWindow(hwnd)) throw new Error('That window is gone');
    const h = host();
    if (hwnd === h || W.n(a.GetAncestor(hwnd, C.GA_ROOT)) === h) throw new Error('That is Elysius IDE itself');
    for (const e of embeds.values()) if (e.hwnd === hwnd) throw new Error('That window is already inside Elysius IDE');
    const { pid, tid } = W.pidOf(a, hwnd);
    if (ourPids().includes(pid)) throw new Error('That is Elysius IDE itself');
    const cls = W.className(a, hwnd);
    if (cls === UWP_HOST) throw new Error('Microsoft Store apps draw through a system frame and cannot be placed inside another window. It stays open on your desktop.');
    if (a.IsIconic(hwnd)) a.ShowWindow(hwnd, C.SW_RESTORE);
    const orig = { style: W.n(a.GetWindowLongPtrW(hwnd, C.GWL_STYLE)), ex: W.n(a.GetWindowLongPtrW(hwnd, C.GWL_EXSTYLE)), rect: W.rectOf(a, hwnd) };
    // The app stays a top-level window, owned by Elysius IDE's window: Windows keeps an owned window
    // directly above its owner, hides it when the owner is minimized and keeps it off the taskbar.
    // (A true child window would be painted over by Chromium's composited page.) Its frame goes;
    // Elysius IDE's window frame replaces it.
    const style = (orig.style & ~(C.WS_CAPTION | C.WS_THICKFRAME | C.WS_SYSMENU | C.WS_MINIMIZEBOX | C.WS_MAXIMIZEBOX)) | C.WS_POPUP;
    a.SetWindowLongPtrW(hwnd, C.GWL_STYLE, style);
    a.SetWindowLongPtrW(hwnd, C.GWL_EXSTYLE, orig.ex & ~C.WS_EX_APPWINDOW);
    a.SetWindowLongPtrW(hwnd, C.GWLP_HWNDPARENT, h);
    a.SetWindowPos(hwnd, C.HWND_TOP, 0, 0, 0, 0, C.SWP_NOMOVE | C.SWP_NOSIZE | C.SWP_NOZORDER | C.SWP_NOACTIVATE | C.SWP_FRAMECHANGED);
    if (W.n(a.GetWindow(hwnd, C.GW_OWNER)) !== h) {
      a.SetWindowLongPtrW(hwnd, C.GWLP_HWNDPARENT, 0);
      a.SetWindowLongPtrW(hwnd, C.GWL_STYLE, orig.style); a.SetWindowLongPtrW(hwnd, C.GWL_EXSTYLE, orig.ex);
      const err = new Error('Windows refused to move this window into Elysius IDE. Apps running as administrator can only be embedded when Elysius IDE also runs as administrator.');
      err.retry = true;
      throw err;
    }
    a.ShowWindow(hwnd, C.SW_HIDE); // shown by the first place() call, at the right spot
    const e = { id: next++, hwnd, pid, tid, cls, title: W.title(a, hwnd), exe: W.exeOf(a, pid), orig, last: null, visible: false, focused: false };
    embeds.set(e.id, e);
    core.event('APP', `embedded ${e.title} (${path.basename(e.exe)}, pid ${pid})`);
    return pub(e);
  }

  /** Give the window back to the desktop, where Elysius IDE's frame was (or where it came from). */
  function release(id) {
    const e = embeds.get(id);
    if (!e) return false;
    embeds.delete(id);
    if (!a.IsWindow(e.hwnd)) return true;
    const at = e.visible ? W.rectOf(a, e.hwnd) : null; // where the Elysius IDE frame showed it, in screen pixels
    a.SetWindowRgn(e.hwnd, 0, true);
    a.SetWindowLongPtrW(e.hwnd, C.GWLP_HWNDPARENT, 0);
    a.SetWindowLongPtrW(e.hwnd, C.GWL_STYLE, e.orig.style);
    a.SetWindowLongPtrW(e.hwnd, C.GWL_EXSTYLE, e.orig.ex);
    const r = at || e.orig.rect;
    a.SetWindowPos(e.hwnd, C.HWND_TOP, r.x, r.y, Math.max(200, r.w), Math.max(120, r.h), C.SWP_FRAMECHANGED | C.SWP_SHOWWINDOW);
    a.SetForegroundWindow(e.hwnd);
    return true;
  }
  function releaseAll() { for (const id of [...embeds.keys()]) { try { release(id); } catch { /* best effort */ } } }
  core.nativeReleaseAll = releaseAll; // main.js calls this before the window closes or reloads
  // Elysius IDE's own window moved or resized: the page coordinates are the same, the screen ones are not.
  core.nativeIsForeground = () => {
    if (!embeds.size) return false;
    const fg = W.n(a.GetForegroundWindow());
    for (const e of embeds.values()) if (fg && (fg === e.hwnd || W.n(a.GetAncestor(fg, C.GA_ROOT)) === e.hwnd)) return true;
    return false;
  };
  core.nativeReplaceAll = () => { for (const e of embeds.values()) if (e.params) { e.last = null; try { place(e.id, e.params); } catch { /* gone */ } } };
  core.onShutdown(releaseAll);

  /**
   * Position an embedded window. All values are CSS pixels relative to Elysius IDE's page; `dpr` converts
   * them to device pixels. `clip` is the part of the frame that may show (inside the desktop area);
   * `cover` lists rectangles (other windows, menus…) that must stay visible above it.
   */
  function place(id, params) {
    const { visible, rect, clip, cover = [], dpr = 1, top = false } = params;
    const e = embeds.get(id);
    if (!e || !a.IsWindow(e.hwnd)) return false;
    e.params = params;
    // Page coordinates → screen pixels: the page fills Elysius IDE's client area.
    const o = { x: 0, y: 0 }; a.ClientToScreen(host(), o);
    const px = (v) => Math.round(v * dpr);
    const sx = (v) => o.x + px(v); const sy = (v) => o.y + px(v);
    if (!visible || !rect || rect.w < 2 || rect.h < 2) {
      if (e.visible) { a.ShowWindow(e.hwnd, C.SW_HIDE); e.visible = false; e.last = null; }
      return true;
    }
    const R = { x: sx(rect.x), y: sy(rect.y), w: px(rect.w), h: px(rect.h) };
    e.want = R; e.dpr = dpr; e.frame = rect; // what the program should occupy
    const key = JSON.stringify([R, clip, cover, dpr]);
    if (e.last !== key || top) {
      const flags = C.SWP_NOACTIVATE | (e.visible ? 0 : C.SWP_SHOWWINDOW) | (top ? 0 : C.SWP_NOZORDER);
      a.SetWindowPos(e.hwnd, C.HWND_TOP, R.x, R.y, R.w, R.h, flags);
      // Region in the embedded window's own coordinates: the visible clip minus whatever covers it.
      const full = !clip || (clip.x <= rect.x && clip.y <= rect.y && clip.x + clip.w >= rect.x + rect.w && clip.y + clip.h >= rect.y + rect.h);
      if (full && !cover.length) a.SetWindowRgn(e.hwnd, 0, true);
      else {
        const c = clip || rect;
        const rgn = W.n(a.CreateRectRgn(sx(c.x) - R.x, sy(c.y) - R.y, sx(c.x + c.w) - R.x, sy(c.y + c.h) - R.y));
        for (const q of cover) {
          const or = W.n(a.CreateRectRgn(sx(q.x) - R.x, sy(q.y) - R.y, sx(q.x + q.w) - R.x, sy(q.y + q.h) - R.y));
          a.CombineRgn(rgn, rgn, or, C.RGN_DIFF);
          a.DeleteObject(or);
        }
        a.SetWindowRgn(e.hwnd, rgn, true); // the system owns the region from here on
      }
      if (!e.visible) { a.ShowWindow(e.hwnd, C.SW_SHOWNA); e.visible = true; }
      e.last = key;
    }
    return true;
  }

  // Watch embedded windows: closed by the app itself, title changes, keyboard focus moving into one.
  let lastFocus = null;
  const watch = setInterval(() => {
    if (!embeds.size) return;
    let focusId = null;
    const fg = W.n(a.GetForegroundWindow());
    for (const e of embeds.values()) if (fg && (fg === e.hwnd || W.n(a.GetAncestor(fg, C.GA_ROOT)) === e.hwnd)) focusId = e.id;
    if (focusId !== lastFocus) { lastFocus = focusId; if (focusId) core.emit('native:focus', { id: focusId }); }
    for (const e of [...embeds.values()]) {
      if (!a.IsWindow(e.hwnd)) { embeds.delete(e.id); core.emit('native:closed', { id: e.id }); core.event('APP', `${e.title} closed`); continue; }
      const t = W.title(a, e.hwnd);
      if (t && t !== e.title) { e.title = t; core.emit('native:title', { id: e.id, title: t }); }
    }
  }, 300);
  if (watch.unref) watch.unref();
  core.onShutdown(() => clearInterval(watch));

  // One window, not two: if the program resizes or moves itself (dragging its own edges, a minimum
  // size, maximizing), the Elysius frame follows it.
  const follow = setInterval(() => {
    if (!embeds.size) return;
    for (const e of embeds.values()) {
      if (!e.visible || !e.want || !a.IsWindow(e.hwnd) || a.IsIconic(e.hwnd)) continue;
      const r = W.rectOf(a, e.hwnd);
      if (Math.abs(r.x - e.want.x) < 3 && Math.abs(r.y - e.want.y) < 3 && Math.abs(r.w - e.want.w) < 3 && Math.abs(r.h - e.want.h) < 3) { e.drift = null; continue; }
      // Wait until the change is the same twice in a row, so our own move in progress isn't mistaken.
      const key = `${r.x},${r.y},${r.w},${r.h}`;
      if (e.drift !== key) { e.drift = key; continue; }
      e.drift = null;
      const dpr = e.dpr || 1;
      const delta = { dx: (r.x - e.want.x) / dpr, dy: (r.y - e.want.y) / dpr, dw: (r.w - e.want.w) / dpr, dh: (r.h - e.want.h) / dpr };
      e.want = r; e.last = null;
      core.emit('native:resized', { id: e.id, ...delta });
    }
  }, 70);
  if (follow.unref) follow.unref();
  core.onShutdown(() => clearInterval(follow));

  return {
    'native:supported': async () => ({ supported: supported(), platform: process.platform, reason: supported() ? null : (process.platform !== 'win32' ? 'Embedding desktop apps is available on Windows. On this system apps open in their own windows.' : !a ? 'The koffi module is missing (npm install).' : 'Not available in this runtime.') }),
    'native:apps': async (refresh) => { if (refresh) appsCache = null; return listApps(); },
    'native:icon': async (file) => (core.hooks.native && core.hooks.native.icon ? core.hooks.native.icon(String(file)) : null),
    'native:windows': async () => { need(); return W.topWindows(a, { excludePids: ourPids() }).filter(candidate).map(describe); },
    /** Start a program, document or shortcut and return the window it opened (not yet embedded). */
    'native:launch': async (target) => {
      need();
      if (typeof target !== 'string' || !target.trim()) throw new Error('Nothing to open');
      target = target.trim();
      if (!/^[a-z]:\\|^\\\\/i.test(target) || !fs.existsSync(target)) throw new Error('File not found: ' + target);
      let exe = /\.exe$/i.test(target) ? target : '';
      if (!exe && /\.lnk$/i.test(target) && core.hooks.native && core.hooks.native.shortcut) { try { exe = core.hooks.native.shortcut(target); } catch { /* unreadable */ } }
      const before = new Set(W.topWindows(a).map((w) => w.hwnd));
      const r = W.n(a.ShellExecuteW(0, 'open', target, null, path.dirname(target), C.SW_SHOWNORMAL));
      if (r <= 32) throw new Error(`Windows could not open it (error ${r})`);
      core.event('APP', `launched ${path.basename(target)}`);
      const w = await waitForWindow(before, exe);
      if (!w) throw new Error('The program started but no window appeared (it may run in the tray, need administrator rights, or open slowly). Use "Open windows" to pick it once it shows.');
      if (w.cls === UWP_HOST) return { ...describe(w), external: true, reason: 'Microsoft Store apps cannot be placed inside another window; it opened on your desktop.' };
      return describe(w);
    },
    'native:attach': async (hwnd) => attachWithRetry(hwnd),
    'native:place': async (id, p) => place(id, p || {}),
    'native:release': async (id) => release(id),
    'native:focus': async (id) => { const e = embeds.get(id); if (e && a.IsWindow(e.hwnd) && e.visible) a.SetForegroundWindow(e.hwnd); return !!e; },
    'native:close': async (id) => { const e = embeds.get(id); if (e && a.IsWindow(e.hwnd)) a.PostMessageW(e.hwnd, C.WM_CLOSE, 0, 0); return !!e; },
    // A Elysius IDE window was focused while a program inside Elysius IDE had the keyboard: take it back.
    'native:takeBack': async () => { if (core.nativeIsForeground()) a.SetForegroundWindow(host()); return true; },
    'native:list': async () => [...embeds.values()].map(pub)
  };
};
