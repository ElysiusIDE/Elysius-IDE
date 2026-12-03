// Preview: see the project running while you code. Shows your dev server if one is running (Vite,
// Next, React, Angular, Flask…) or serves the project folder itself, reloads when you save, and can
// show the page at phone / tablet / laptop widths.
import { h } from '../core/dom.js';
import { call, bus } from '../core/api.js';
import { wm } from '../core/wm.js';
import { project } from '../core/project.js';
import { fail, menu } from '../core/ui.js';

const HAS_WEBVIEW = !!(window.phantom && window.phantom.webview);
const WIDTHS = [['Responsive', 0], ['Phone · 375', 375], ['Phone L · 430', 430], ['Tablet · 768', 768], ['Laptop · 1280', 1280]];

export default {
  id: 'preview', title: 'Preview', icon: 'preview', desc: 'Live preview of your project: dev server or the project files, reloads on save', size: [820, 600], min: [320, 240],
  async create(win, state) {
    let source = state.source || 'auto'; // 'auto' | 'files' | url
    let url = ''; let auto = state.auto !== false; let width = state.width || 0;
    let view = null; let ready = false;
    const offs = [];

    const srcBtn = h('button.btn', { title: 'What to preview', on: { click: (e) => pickSource(e) } }, '…');
    const addr = h('input.inp.wa-addr', { spellcheck: false, placeholder: 'URL or path inside the project, e.g. /about.html' });
    const reloadBtn = h('button.btn.ghost.icon.wa-nav', { title: 'Reload (Ctrl+R in the page)', on: { click: () => reload() } }, '↻');
    const autoBox = h('input', { type: 'checkbox', checked: auto });
    const widthSel = h('select.inp', { title: 'Page width' }, WIDTHS.map(([n, v]) => h('option', { value: v, selected: v === width }, n)));
    const moreBtn = h('button.btn.ghost.icon.wa-nav', { title: 'More', on: { click: (e) => more(e) } }, '⋯');
    const stage = h('div.pv-stage');
    const frame = h('div.pv-frame');
    const status = h('div.pv-status');
    stage.append(frame);
    win.body.append(h('div.toolbar.wa-bar', srcBtn, reloadBtn, addr, h('label.chk', { title: 'Reload when you save a file in the project' }, autoBox, 'reload on save'), widthSel, moreBtn), stage, status);

    autoBox.addEventListener('change', () => { auto = autoBox.checked; win.save(); });
    widthSel.addEventListener('change', () => { width = Number(widthSel.value); applyWidth(); win.save(); });
    addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(addr.value.trim()); addr.blur(); } });

    function applyWidth() { frame.style.width = width ? width + 'px' : '100%'; frame.classList.toggle('fixed', !!width); }
    function setStatus(t) { status.textContent = t; }

    function ensureView() {
      if (view) return view;
      if (HAS_WEBVIEW) {
        view = document.createElement('webview');
        view.setAttribute('partition', 'persist:apps');
        view.setAttribute('webpreferences', 'contextIsolation=yes, sandbox=yes');
        view.className = 'wa-view';
        view.addEventListener('dom-ready', () => { ready = true; });
        view.addEventListener('did-navigate', (e) => { url = e.url; addr.value = url; win.save(); });
        view.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) { url = e.url; addr.value = url; } });
        view.addEventListener('page-title-updated', (e) => win.setSub(e.title));
        view.addEventListener('did-fail-load', (e) => { if (e.isMainFrame && e.errorCode !== -3) setStatus(`could not load ${e.validatedURL}: ${e.errorDescription} — is the server running?`); });
        view.addEventListener('focus', () => wm.focus(win));
        view.addEventListener('console-message', (e) => { if (e.level >= 2 && !/Electron Security Warning/.test(e.message)) setStatus(`console ${e.level === 3 ? 'error' : 'warning'}: ${e.message}`.slice(0, 300)); });
      } else {
        view = h('iframe.wa-view', { referrerpolicy: 'no-referrer' });
        view.addEventListener('load', () => { ready = true; });
      }
      frame.append(view);
      return view;
    }
    function load(u) {
      url = u; addr.value = u; setStatus('');
      const v = ensureView();
      if (HAS_WEBVIEW && ready) v.loadURL(u).catch(() => {}); else v.src = u;
      win.save();
    }
    function reload() { if (!view) return; if (HAS_WEBVIEW && ready) view.reloadIgnoringCache(); else view.src = view.src; }

    async function filesUrl() {
      if (!project.root) throw new Error('Open a project folder first');
      return (await call('preview:serve', project.root)).url;
    }
    async function go(text) {
      if (!text) return;
      if (/^https?:\/\//i.test(text)) { source = text; return load(text); }
      if (/^(localhost|127\.0\.0\.1)(:\d+)?/i.test(text) || /^:\d+$/.test(text)) { const u = 'http://' + (text.startsWith(':') ? 'localhost' + text : text); source = u; return load(u); }
      // A path inside the project: serve the files and open it.
      try { const base = await filesUrl(); source = 'files'; load(base + text.replace(/^[\\/]+/, '').split('\\').join('/')); } catch (e) { fail(e); }
    }
    async function start() {
      try {
        if (source === 'files') { srcBtn.textContent = 'PROJECT FILES'; return load(await filesUrl()); }
        if (source !== 'auto') { srcBtn.textContent = 'URL'; return load(source); }
        setStatus('looking for a running dev server…');
        const found = await call('preview:detect').catch(() => []);
        if (found.length) { srcBtn.textContent = `DEV :${found[0].port}`; setStatus(`dev server on port ${found[0].port}${found[0].title ? ' — ' + found[0].title : ''} · other sources in the first button`); return load(found[0].url); }
        srcBtn.textContent = 'PROJECT FILES';
        setStatus('no dev server running — serving the project folder (start one, then pick it from the first button)');
        load(await filesUrl());
      } catch (e) { setStatus(e.message); }
    }
    async function pickSource(e) {
      const b = e.currentTarget.getBoundingClientRect();
      const found = await call('preview:detect').catch(() => []);
      const ed = wm.recent('editor'); const cur = ed && ed.instance && ed.instance.activeFile ? ed.instance.activeFile() : null;
      const items = [{ header: 'PREVIEW' }];
      for (const f of found) items.push({ label: `Dev server :${f.port}`, key: f.title || '', action: () => { source = f.url; srcBtn.textContent = `DEV :${f.port}`; load(f.url); } });
      if (!found.length) items.push({ label: 'No dev server running', disabled: true });
      items.push('-', { label: 'Project files', key: project.name || '', action: async () => { source = 'files'; srcBtn.textContent = 'PROJECT FILES'; try { load(await filesUrl()); } catch (err) { fail(err); } } });
      if (cur && /\.(html?|svg)$/i.test(cur) && project.root && cur.startsWith(project.root)) items.push({ label: 'The file open in the editor', key: cur.slice(project.root.length + 1), action: () => go(cur.slice(project.root.length + 1)) });
      menu(b.left, b.bottom + 2, items);
    }
    function more(e) {
      const b = e.currentTarget.getBoundingClientRect();
      menu(b.left, b.bottom + 2, [
        { label: 'Open in system browser', action: () => url && call('app:openExternal', url).catch(fail), disabled: !url },
        { label: 'Copy URL', action: () => url && navigator.clipboard.writeText(url), disabled: !url },
        { label: 'Developer tools', action: () => view && view.openDevTools && view.openDevTools(), disabled: !HAS_WEBVIEW || !ready }
      ]);
    }

    // Reload when files in the project change (debounced; ignores dependency and build folders).
    let t = 0;
    offs.push(bus.on('fs:changed', (paths) => {
      if (!auto || !view || !paths.some((p) => !/[\\/](\.git|node_modules|\.next|\.cache|coverage)[\\/]/.test(p))) return;
      clearTimeout(t); t = setTimeout(() => { reload(); setStatus(`reloaded ${new Date().toTimeString().slice(0, 8)}`); }, 350);
    }));
    offs.push(bus.on('project:changed', () => { if (source === 'files' || source === 'auto') start(); }));
    applyWidth();
    start();
    return {
      serialize: () => ({ source, auto, width }),
      destroy() { offs.forEach((f) => f()); if (view) view.remove(); }
    };
  }
};
