// Desktop App window: run any installed program (or open any file with its program) inside a
// Elysius IDE window on the canvas. The program's real window is placed into this frame and follows it:
// moving, resizing, panning, minimizing, other windows and menus covering it.
import { h, esc, basename } from '../core/dom.js';
import { call, on, bus } from '../core/api.js';
import { wm } from '../core/wm.js';
import { toast, fail, confirm, arrowNav } from '../core/ui.js';

const icons = new Map(); // file -> Promise<dataURL|null>
const iconOf = (file) => { if (!icons.has(file)) icons.set(file, call('native:icon', file).catch(() => null)); return icons.get(file); };
let support = null;
const supported = () => (support || (support = call('native:supported').catch(() => ({ supported: false, reason: 'unavailable' }))));

let pointerDown = false;
addEventListener('pointerdown', () => { pointerDown = true; }, true);
addEventListener('pointerup', () => { pointerDown = false; }, true);
addEventListener('pointercancel', () => { pointerDown = false; }, true);

const byId = new Map(); // embed id -> window instance hooks
on('native:focus', ({ id }) => { const x = byId.get(id); if (x) x.focused(); });
on('native:title', ({ id, title }) => { const x = byId.get(id); if (x) x.title(title); });
on('native:closed', ({ id }) => { const x = byId.get(id); if (x) x.closed(); });
on('native:resized', (d) => { const x = byId.get(d.id); if (x) x.resized(d); });
// Focusing any other Elysius IDE window must also move the keyboard back from an embedded program.
bus.on('wm:focus', (w) => { if (w && w.app.id !== 'native' && byId.size) call('native:takeBack').catch(() => {}); });

/** Open something (exe, shortcut or any file) in a new Desktop App window. */
export function openDesktop(target, name) { return wm.open('native', { state: target ? { target, name, autostart: true } : {} }); }

const inter = (a, b) => { const x = Math.max(a.x, b.x); const y = Math.max(a.y, b.y); const r = Math.min(a.x + a.w, b.x + b.w); const btm = Math.min(a.y + a.h, b.y + b.h); return r > x && btm > y ? { x, y, w: r - x, h: btm - y } : null; };
const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };

export default {
  id: 'native', noPopout: true, title: 'Desktop App', icon: 'native', desc: 'Run any program or open any file inside Elysius IDE', size: [940, 620], min: [320, 200],
  async create(win, state) {
    const sup = await supported();
    let embed = null; // { id, title, exe }
    let launching = false;
    let raf = 0; let lastKey = ''; let lastChange = 0;
    const head = h('div.toolbar.na-bar');
    const host = h('div.na-host');
    const panel = h('div.na-panel.scroll');
    arrowNav(panel, '.na-tile, .na-row');
    win.body.append(head, host, panel);

    // ───────── launcher ─────────
    let tab = state.tab || 'apps'; let query = '';
    async function renderLauncher(msg) {
      stopSync();
      host.hidden = true; panel.hidden = false;
      head.innerHTML = '';
      win.setTitle('Desktop App'); win.setSub(''); win.setBadge('');
      const search = h('input.inp.na-search', { placeholder: tab === 'apps' ? 'Search installed apps…' : 'Filter windows…', value: query, spellcheck: false });
      const tabBtn = (id, label) => h('button.btn' + (tab === id ? '.on' : ''), { on: { click: () => { tab = id; win.save(); renderLauncher(); } } }, label);
      head.append(tabBtn('apps', 'Installed apps'), tabBtn('windows', 'Open windows'), h('button.btn', { title: 'Run a program or open any file with its program', on: { click: browse } }, 'Browse…'), search,
        h('button.btn.ghost', { title: 'Rescan', on: { click: () => { icons.clear(); renderLauncher(); } } }, '↻'));
      panel.innerHTML = '';
      if (msg) panel.append(h('div.na-msg', msg));
      if (!sup.supported) { panel.append(h('div.empty', h('div', h('b', 'Desktop apps'), sup.reason, h('br'), 'Browse… still opens files and programs in their own windows.'))); return; }
      const list = h('div.na-grid');
      panel.append(list);
      const filter = () => {
        const q = search.value.trim().toLowerCase();
        for (const el of list.children) el.hidden = q && !el.dataset.k.includes(q);
      };
      search.addEventListener('input', () => { query = search.value; filter(); });
      // ↓ goes to the results, Enter opens the first match.
      search.addEventListener('keydown', (e) => {
        const first = [...list.children].find((x) => !x.hidden);
        if (e.key === 'ArrowDown' && first) { e.preventDefault(); first.focus(); }
        else if (e.key === 'Enter' && first) { e.preventDefault(); first.click(); }
      });
      setTimeout(() => search.focus(), 0);
      if (tab === 'apps') {
        let apps = [];
        try { apps = await call('native:apps', false); } catch (e) { panel.append(h('div.na-msg.c-red', e.message)); return; }
        if (!apps.length) panel.append(h('div.empty', 'No apps found. Use Browse.'));
        for (const a of apps) {
          const img = h('img.na-ic', { alt: '' });
          const el = h('button.na-tile', { title: a.target || a.path, 'data-k': (a.name + ' ' + a.folder).toLowerCase(), on: { click: () => launch(a.path, a.name) } }, img, h('span', a.name));
          iconOf(a.target || a.path).then((u) => { if (u) img.src = u; else img.replaceWith(h('span.na-ic.na-mono', a.name[0])); });
          list.append(el);
        }
      } else {
        let wins = [];
        try { wins = await call('native:windows'); } catch (e) { panel.append(h('div.na-msg.c-red', e.message)); return; }
        list.className = 'na-list';
        if (!wins.length) panel.append(h('div.empty', 'no other program windows are open'));
        for (const w of wins) {
          const img = h('img.na-ic', { alt: '' });
          const el = h('button.na-row', { 'data-k': (w.title + ' ' + basename(w.exe)).toLowerCase(), on: { click: () => adopt(w) } }, img, h('span.na-t', w.title), h('span.c-dim', basename(w.exe)), h('span.na-go', 'Add'));
          if (w.exe) iconOf(w.exe).then((u) => { if (u) img.src = u; else img.remove(); });
          list.append(el);
        }
      }
      filter();
    }

    async function browse() {
      let f = null;
      try { f = await call('fs:pickFile', 'Open a program or any file'); } catch (e) { fail(e); return; }
      if (!f) return;
      if (!sup.supported) { call('fs:openNative', f).catch(fail); return; }
      launch(f, basename(f).replace(/\.(lnk|exe)$/i, ''));
    }

    async function launch(target, name) {
      if (launching) return;
      launching = true;
      state.target = target; state.name = name; win.save();
      panel.innerHTML = ''; head.innerHTML = '';
      panel.append(h('div.empty', h('div', h('span.spin'), ' ', h('b', `STARTING ${esc(name || basename(target)).toUpperCase()}`), 'waiting for its window…')));
      win.setTitle(name || basename(target)); win.setBadge('…');
      try {
        const w = await call('native:launch', target);
        if (w.external) { launching = false; renderLauncher(w.reason); return; }
        await adopt(w, name);
      } catch (e) { renderLauncher(e.message); }
      launching = false;
    }

    async function adopt(w, name) {
      try {
        const e = await call('native:attach', w.hwnd);
        embed = { ...e, name: name || e.title };
        if (!state.target && e.exe) { state.target = e.exe; state.name = basename(e.exe).replace(/\.exe$/i, ''); }
        win.save();
        showEmbed();
      } catch (e) { renderLauncher(e.message); }
    }

    // ───────── embedded ─────────
    function showEmbed() {
      panel.hidden = true; host.hidden = false;
      head.innerHTML = '';
      const img = h('img.na-ic.sm', { alt: '' });
      if (embed.exe) iconOf(embed.exe).then((u) => { if (u) img.src = u; else img.remove(); });
      head.append(img, h('span.na-name', basename(embed.exe || '') || embed.title), h('span.sp'),
        h('button.btn.ghost', { title: 'Give the program its own window on the desktop again', on: { click: release } }, '⇱ release to desktop'),
        h('button.btn.ghost', { title: 'Ask the program to close (it may ask to save)', on: { click: () => call('native:close', embed.id) } }, '✕ close app'));
      win.setTitle(embed.title || embed.name); win.setSub(basename(embed.exe || '')); win.setBadge('');
      byId.set(embed.id, {
        focused: () => { if (wm.focused !== win) wm.focus(win, { reveal: false }); },
        title: (t) => { embed.title = t; win.setTitle(t); },
        resized: ({ dx, dy, dw, dh }) => {
          // The program changed its own size or position: move and size this window by the same amount.
          if (wm.fsWin === win || !win.visible) { lastKey = ''; return; }
          const r = wm.worldRect(win);
          if (win.max || win.snapZone) { win.max = false; win.snapZone = null; win.restoreRect = null; }
          const [minW, minH] = win.app.min;
          win.rect = { x: Math.round(r.x + dx), y: Math.round(r.y + dy), w: Math.max(minW, Math.round(r.w + dw)), h: Math.max(minH, Math.round(r.h + dh)) };
          wm.render(win); wm.sync(win); wm.changed('resize'); lastKey = ''; lastChange = Date.now();
        },
        closed: () => { byId.delete(embed.id); embed = null; stopSync(); showClosed(); }
      });
      lastKey = '';
      startSync();
    }
    function showClosed() {
      host.hidden = true; panel.hidden = false; head.innerHTML = '';
      panel.innerHTML = '';
      panel.append(h('div.empty', h('div', h('b', 'The program closed'),
        h('div.na-actions', state.target ? h('button.btn.primary', { on: { click: () => launch(state.target, state.name) } }, `RELAUNCH ${esc(state.name || '')}`) : null,
          h('button.btn', { on: { click: () => renderLauncher() } }, 'Choose another'), h('button.btn.ghost', { on: { click: () => win.close() } }, 'close window')))));
      win.setBadge('');
    }
    async function release() {
      if (!embed) return;
      const id = embed.id; byId.delete(id); embed = null; stopSync();
      await call('native:release', id).catch(fail);
      renderLauncher();
    }

    // Keep the program's window glued to this frame. Runs every frame while embedded; only talks to
    // the main process when something actually changed.
    function schedule() {
      const moving = document.body.classList.contains('panning') || document.body.classList.contains('wm-busy') || Date.now() - lastChange < 400;
      if (moving) raf = requestAnimationFrame(sync); else raf = setTimeout(sync, 120);
    }
    function sync() {
      schedule();
      if (!embed) return;
      const mine = Number(win.el.style.zIndex) || 0;
      const full = wm.fsWin === win;
      // Hidden while the plane is zoomed out (a program window can't be drawn scaled).
      let p = { visible: win.visible && !host.hidden && !(wm.fsWin && !full) && !document.hidden && wm.zoom === 1 && !document.body.classList.contains('free-look') };
      if (p.visible) {
        const r = box(host);
        const area = full ? { x: 0, y: 0, w: innerWidth, h: innerHeight } : box(wm.desk);
        const clip = inter(r, area);
        if (!clip) p.visible = false;
        else {
          const cover = [];
          if (!full) {
            for (const w of wm.windows) {
              if (w === win || !w.visible || (Number(w.el.style.zIndex) || 0) <= mine) continue;
              const o = inter(box(w.el), clip); if (o) cover.push(o);
            }
            for (const sel of ['#snap-preview.on']) { const el = document.querySelector(sel); if (el) { const o = inter(box(el), clip); if (o) cover.push(o); } }
          }
          for (const el of document.getElementById('overlay-root').children) { if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue; const o = inter(box(el), clip); if (o) cover.push(o); }
          p = { visible: true, rect: r, clip, cover: cover.map((c) => ({ x: Math.floor(c.x), y: Math.floor(c.y), w: Math.ceil(c.w), h: Math.ceil(c.h) })), dpr: devicePixelRatio };
        }
      }
      const key = JSON.stringify(p);
      if (key === lastKey) return;
      lastKey = key; lastChange = Date.now();
      call('native:place', embed.id, p).catch(() => {});
    }
    function startSync() { stopSync(); lastChange = Date.now(); raf = requestAnimationFrame(sync); }
    function stopSync() { cancelAnimationFrame(raf); clearTimeout(raf); raf = 0; }

    if (state.target && sup.supported) {
      // Restored from a saved layout: programs don't survive a restart inside Elysius IDE.
      panel.append(h('div.empty', h('div', h('b', esc(state.name || basename(state.target)).toUpperCase()), 'was open here last time',
        h('div.na-actions', h('button.btn.primary', { on: { click: () => launch(state.target, state.name) } }, 'Start again'), h('button.btn', { on: { click: () => renderLauncher() } }, 'Choose another')))));
      host.hidden = true;
      win.setTitle(state.name || 'Desktop App');
      if (state.autostart) { delete state.autostart; launch(state.target, state.name); }
    } else renderLauncher();

    return {
      serialize: () => ({ target: state.target, name: state.name, tab }),
      apply: (s) => { if (s && s.target) launch(s.target, s.name); },
      // Hand the keyboard to the program, but never in the middle of a press (that would cancel a
      // window drag): wait for the button to come up.
      onFocus: () => {
        const give = () => { if (embed && wm.focused === win && !document.body.classList.contains('wm-busy')) call('native:focus', embed.id).catch(() => {}); };
        if (pointerDown) addEventListener('pointerup', () => setTimeout(give, 0), { once: true, capture: true }); else give();
      },
      async canClose() {
        if (!embed) return true;
        const ok = await confirm('Close window', `${embed.title} keeps running: it goes back to its own window on the desktop. (Use "close app" in the toolbar to quit it.)`, { ok: 'Release and close' });
        return ok;
      },
      destroy() { stopSync(); if (embed) { byId.delete(embed.id); call('native:release', embed.id).catch(() => {}); } }
    };
  }
};
