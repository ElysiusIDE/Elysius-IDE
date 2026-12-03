// Web App window: run a website as an app beside your code (YouTube, Spotify, ChatGPT, docs, your
// dev server…). Each window is one isolated browser view; logins persist in their own session.
import { h } from '../core/dom.js';
import { call, on, bus } from '../core/api.js';
import { wm } from '../core/wm.js';
import { toast, form, confirm, menu, fail, arrowNav } from '../core/ui.js';
import { project } from '../core/project.js';

const HAS_WEBVIEW = !!(window.phantom && window.phantom.webview);
const PARTITION = 'persist:apps';

export const CATALOG = [
  ['Media', [
    ['YouTube', 'https://www.youtube.com/', '#ff0033'], ['YouTube Music', 'https://music.youtube.com/', '#ff0033'],
    ['Spotify', 'https://open.spotify.com/', '#1ed760'], ['SoundCloud', 'https://soundcloud.com/', '#ff5500'],
    ['Twitch', 'https://www.twitch.tv/', '#9146ff'], ['lofi radio', 'https://www.youtube.com/results?search_query=lofi+hip+hop+radio', '#b78cff']
  ]],
  ['AI', [
    ['ChatGPT', 'https://chatgpt.com/', '#10a37f'], ['Claude', 'https://claude.ai/', '#d97757'],
    ['Gemini', 'https://gemini.google.com/', '#4d8bf5'], ['Copilot', 'https://copilot.microsoft.com/', '#2e8fe6']
  ]],
  ['Dev', [
    ['GitHub', 'https://github.com/', 'var(--fg-hi)'], ['MDN', 'https://developer.mozilla.org/', '#5ff2ff'],
    ['Stack Overflow', 'https://stackoverflow.com/', '#f48024'], ['DevDocs', 'https://devdocs.io/', '#8bc34a'],
    ['npm', 'https://www.npmjs.com/', '#cb3837'], ['regex101', 'https://regex101.com/', '#2a9fd6'],
    ['Can I use', 'https://caniuse.com/', '#d8a057'], ['Excalidraw', 'https://excalidraw.com/', '#6965db']
  ]],
  ['Work', [
    ['Gmail', 'https://mail.google.com/', '#ea4335'], ['Calendar', 'https://calendar.google.com/', '#4285f4'],
    ['Notion', 'https://www.notion.so/', 'var(--fg-hi)'], ['Figma', 'https://www.figma.com/', '#a259ff'],
    ['Discord', 'https://discord.com/app', '#5865f2'], ['Slack', 'https://app.slack.com/', '#e01e5a']
  ]]
];

let custom = null; // [{name, url, color}]
async function loadCustom() { if (!custom) custom = (await call('store:get', 'webapps', []).catch(() => [])) || []; return custom; }
function saveCustom() { call('store:set', 'webapps', custom).catch(() => {}); bus.emit('webapps:custom'); }

/** Turn what the user typed into a URL (adds https://, searches for plain words). */
export function toUrl(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  if (/^https?:\/\//i.test(t)) return t;
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(t) || /^:\d+$/.test(t)) return 'http://' + (t.startsWith(':') ? 'localhost' + t : t);
  if (!/\s/.test(t) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(t)) return 'https://' + t;
  return 'https://www.google.com/search?q=' + encodeURIComponent(t);
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
const nameFor = (u) => {
  for (const [, apps] of CATALOG) for (const [n, url] of apps) if (hostOf(url) === hostOf(u)) return n;
  const c = (custom || []).find((a) => hostOf(a.url) === hostOf(u));
  return c ? c.name : hostOf(u).replace(/^www\./, '');
};

/** Open a web app in a new window, next to the focused one when there is room on the canvas. */
export function openWebApp(url, opts = {}) {
  return wm.open('web', { state: { url: toUrl(url) }, focus: !opts.background });
}

function tile(name, url, color, extra) {
  const mono = name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || '?';
  const el = h('button.wa-tile', { title: url, ...(extra || {}) },
    h('span.wa-mono', mono[0].toUpperCase() + (mono[1] || '').toLowerCase()), h('span.wa-name', name));
  el.style.setProperty('--c', color || 'var(--accent)'); // custom properties need setProperty
  return el;
}

export default {
  id: 'web', title: 'Web App', icon: 'web', desc: 'Run YouTube, Spotify, ChatGPT, docs or your dev server beside your code', size: [820, 540], min: [320, 220],
  async create(win, state) {
    await loadCustom();
    let url = state.url ? toUrl(state.url) : '';
    let muted = !!state.muted; let zoom = state.zoom || 1;
    let view = null; let ready = false; let playing = false;
    const offs = [];

    // ── toolbar ──
    const btn = (label, title, fn) => h('button.btn.ghost.icon.wa-nav', { title, on: { click: fn } }, label);
    const back = btn('‹', 'Back (Alt+←)', () => ready && view.canGoBack() && view.goBack());
    const fwd = btn('›', 'Forward (Alt+→)', () => ready && view.canGoForward() && view.goForward());
    const reload = btn('↻', 'Reload', () => { if (!ready) return; if (view.isLoading()) view.stop(); else view.reload(); });
    const homeBtn = btn('⌂', 'Apps', () => showHome(true));
    const addr = h('input.inp.wa-addr', { value: url, placeholder: 'Search or type a URL — youtube.com, localhost:3000…', spellcheck: false });
    const sound = btn('', 'Mute', () => setMuted(!muted));
    const more = btn('⋯', 'More', (e) => moreMenu(e));
    const bar = h('div.toolbar.wa-bar', back, fwd, reload, homeBtn, addr, sound, more);
    const loading = h('div.wa-progress');
    const stage = h('div.wa-stage');
    const home = h('div.wa-home.scroll');
    arrowNav(home, '.wa-tile');
    win.body.append(bar, loading, stage, home);

    addr.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(addr.value); addr.blur(); } if (e.key === 'Escape') { addr.value = url; addr.blur(); } });
    addr.addEventListener('focus', () => addr.select());

    function syncSound() { sound.textContent = muted ? '🔇' : playing ? '🔊' : '🔈'; sound.title = muted ? 'Unmute' : 'Mute'; sound.classList.toggle('on', playing && !muted); }
    function setMuted(v) { muted = v; if (ready) view.setAudioMuted(v); syncSound(); win.save(); }
    function setZoom(z) { zoom = Math.max(0.3, Math.min(3, Math.round(z * 10) / 10)); if (ready) view.setZoomFactor(zoom); win.save(); toast(`zoom ${Math.round(zoom * 100)}%`, 'info', nameFor(url) || 'WEB APP', 1200); }
    function syncNav() {
      back.disabled = !(ready && view.canGoBack()); fwd.disabled = !(ready && view.canGoForward());
      if (document.activeElement !== addr) addr.value = url;
      win.setSub(hostOf(url));
    }
    function setBadge() { win.setBadge(playing && !muted ? '♪' : ''); }

    function ensureView() {
      if (view) return view;
      if (HAS_WEBVIEW) {
        view = document.createElement('webview');
        view.setAttribute('partition', PARTITION);
        view.setAttribute('allowpopups', '');
        view.setAttribute('webpreferences', 'contextIsolation=yes, sandbox=yes');
        view.className = 'wa-view';
        view.addEventListener('dom-ready', () => { const first = !ready; ready = true; if (first) { view.setAudioMuted(muted); view.setZoomFactor(zoom); } syncNav(); });
        view.addEventListener('did-start-loading', () => { loading.classList.add('on'); reload.textContent = '✕'; });
        view.addEventListener('did-stop-loading', () => { loading.classList.remove('on'); reload.textContent = '↻'; syncNav(); });
        const nav = (e) => { if (e.isMainFrame === false) return; url = e.url; syncNav(); win.save(); };
        view.addEventListener('did-navigate', nav);
        view.addEventListener('did-navigate-in-page', nav);
        view.addEventListener('page-title-updated', (e) => win.setTitle(`${nameFor(url)} — ${e.title}`.slice(0, 90)));
        view.addEventListener('did-fail-load', (e) => {
          if (e.errorCode === -3 || !e.isMainFrame) return; // aborted by a new navigation
          showError(`${e.errorDescription || 'Failed to load'} (${e.errorCode})`, e.validatedURL || url);
        });
        view.addEventListener('media-started-playing', () => { playing = true; syncSound(); setBadge(); });
        view.addEventListener('media-paused', () => { playing = false; syncSound(); setBadge(); });
        view.addEventListener('enter-html-full-screen', () => wm.enterFullscreen(win));
        view.addEventListener('leave-html-full-screen', () => { if (wm.fsWin === win) wm.exitFullscreen(); });
        view.addEventListener('focus', () => wm.focus(win)); // clicks inside the guest never reach the window frame
        view.addEventListener('render-process-gone', () => showError('The page crashed.', url));
      } else {
        // Browser preview (dev bridge): plain iframe; many sites refuse to be framed.
        view = h('iframe.wa-view', { referrerpolicy: 'no-referrer', allow: 'autoplay; fullscreen; encrypted-media; picture-in-picture' });
        Object.assign(view, { canGoBack: () => false, canGoForward: () => false, isLoading: () => false, reload() { this.src = this.src; }, stop() {}, setAudioMuted() {}, setZoomFactor() {}, loadURL(u) { this.src = u; } });
        view.addEventListener('load', () => { ready = true; loading.classList.remove('on'); syncNav(); });
      }
      stage.append(view);
      return view;
    }

    function go(text) {
      const u = toUrl(text);
      if (!u) return;
      url = u;
      showHome(false);
      clearError();
      const v = ensureView();
      loading.classList.add('on');
      if (HAS_WEBVIEW && !ready) { v.src = u; return; }
      if (HAS_WEBVIEW) v.loadURL(u).catch(() => {}); else v.src = u;
      win.setTitle(nameFor(u));
      syncNav(); win.save();
    }

    let errBox = null;
    function clearError() { if (errBox) { errBox.remove(); errBox = null; } }
    function showError(msg, u) {
      clearError();
      errBox = h('div.wa-error', h('b', 'COULD NOT LOAD'), h('div', msg), h('div.c-dim', u),
        h('div.wa-error-act', h('button.btn', { on: { click: () => go(u) } }, 'RETRY'), h('button.btn.ghost', { on: { click: () => call('app:openExternal', u).catch(fail) } }, 'open in browser')));
      stage.append(errBox);
    }

    // ── launcher ──
    function renderHome() {
      home.innerHTML = '';
      const open = (u) => go(u);
      const grid = (apps) => h('div.wa-grid', apps);
      home.append(h('div.wa-hero', h('b', 'LAUNCH AN APP'), h('span.c-dim', 'it opens in this window · Shift+click opens a new window beside it · logins are remembered')));
      const click = (u) => (e) => { if (e.shiftKey) openBeside(u); else open(u); };
      for (const [group, apps] of CATALOG) {
        home.append(h('div.hdr', group), grid(apps.map(([n, u, c]) => tile(n, u, c, { on: { click: click(u) } }))));
      }
      const mine = custom.map((a, i) => tile(a.name, a.url, a.color, {
        on: { click: click(a.url), contextmenu: (e) => { e.preventDefault(); e.stopPropagation(); menu(e.clientX, e.clientY, [{ header: a.name }, { label: 'Open in new window', action: () => openBeside(a.url) }, { label: 'Remove', danger: true, action: async () => { if (await confirm('Remove app', `Remove ${a.name}?`, { danger: true, ok: 'REMOVE' })) { custom.splice(i, 1); saveCustom(); } } }]); } }
      }));
      mine.push(h('button.wa-tile.wa-add', { title: 'Add a website as an app', on: { click: () => addApp() } }, h('span.wa-mono', '+'), h('span.wa-name', 'Add app')));
      if (project.root) mine.push(tile('Dev server', 'http://localhost:3000', 'var(--cyan)', { title: 'Your local dev server (asks for the port)', on: { click: async () => { const v = await form('Dev server', [{ key: 'port', label: 'Port of your local server', value: state.port || '3000' }], { ok: 'OPEN' }); if (v && /^\d{2,5}$/.test(v.port.trim())) { state.port = v.port.trim(); open(`http://localhost:${state.port}`); } } } }));
      home.append(h('div.hdr', 'YOUR APPS'), grid(mine));
      home.append(h('div.hdr', 'DESKTOP PROGRAMS'), grid([tile('Desktop app', 'any installed program or file', 'var(--amber)', { title: 'Run an installed program (Spotify, Photoshop, Excel…) inside Elysius IDE', on: { click: () => wm.open('native') } })]));
    }
    async function addApp(prefill) {
      const v = await form('Add app', [{ key: 'name', label: 'Name', value: prefill ? nameFor(prefill) : '' }, { key: 'url', label: 'URL', value: prefill || '', placeholder: 'https://…' }], { ok: 'ADD' });
      if (!v || !v.url.trim()) return;
      const u = toUrl(v.url);
      custom.push({ name: (v.name || hostOf(u)).trim().slice(0, 40), url: u, color: ['#00ff66', '#00e5ff', '#ffb000', '#b78cff', '#ff3b5c'][custom.length % 5] });
      saveCustom();
      toast(`${v.name || hostOf(u)} added to your apps`);
    }
    function openBeside(u) {
      const r = wm.worldRect(win);
      wm.open('web', { state: { url: toUrl(u) }, rect: { x: r.x + r.w + 12, y: r.y, w: r.w, h: r.h } });
    }
    function showHome(v) {
      home.hidden = !v; stage.hidden = v;
      homeBtn.classList.toggle('on', v);
      if (v) { renderHome(); win.setTitle('Web App'); win.setSub(''); }
    }

    function moreMenu(e) {
      const b = e.currentTarget.getBoundingClientRect();
      menu(b.left, b.bottom + 2, [
        { header: hostOf(url) || 'WEB APP' },
        { label: 'Open in new window beside', action: () => url && openBeside(url), disabled: !url },
        { label: 'Open in system browser', action: () => url && call('app:openExternal', url).catch(fail), disabled: !url },
        { label: 'Copy URL', action: () => url && navigator.clipboard.writeText(url), disabled: !url },
        { label: 'Add to your apps…', action: () => addApp(url), disabled: !url },
        '-',
        { label: 'Zoom in', key: 'Ctrl+=', action: () => setZoom(zoom + 0.1), disabled: !ready },
        { label: 'Zoom out', key: 'Ctrl+-', action: () => setZoom(zoom - 0.1), disabled: !ready },
        { label: 'Reset zoom', action: () => setZoom(1), disabled: !ready },
        '-',
        { label: 'Developer tools', action: () => ready && view.openDevTools && view.openDevTools(), disabled: !ready || !HAS_WEBVIEW }
      ]);
    }

    offs.push(bus.on('webapps:custom', () => { if (!home.hidden) renderHome(); }));
    syncSound();
    if (url) { showHome(false); go(url); } else showHome(true);
    if (!HAS_WEBVIEW && url) toast('Browser preview: sites that refuse to be framed stay blank. The desktop app shows every site.', 'warn', 'WEB APP', 5000);

    return {
      serialize: () => ({ url, muted, zoom, port: state.port }),
      apply: (s) => { if (s && s.url) go(s.url); },
      onFocus: () => { if (!home.hidden) return; if (ready && view.focus) setTimeout(() => view.focus(), 0); },
      destroy() { offs.forEach((f) => f()); if (view) view.remove(); }
    };
  }
};

// ── global wiring ──
// Links that a web app opens in a new window, and IDE shortcuts pressed while a web app has focus.
on('webapps:open', ({ url, background }) => { if (/^https?:\/\//i.test(url)) openWebApp(url, { background }); });
on('webapps:key', (k) => {
  const ev = new KeyboardEvent(k.type === 'keyUp' ? 'keyup' : 'keydown', { key: k.key, code: k.code, ctrlKey: k.ctrl, metaKey: k.meta, altKey: k.alt, shiftKey: k.shift, bubbles: true, cancelable: true });
  document.dispatchEvent(ev);
});
