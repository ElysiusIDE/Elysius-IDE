// Elysius IDE renderer entry point.
import { call, on, bus, startTelemetry } from './core/api.js';
import { loadSettings, settings } from './core/settings.js';
import { chooseTheme } from './core/welcome.js';
import { TOOL_KEYS, rememberClosed } from './core/keys.js';
import { openPaths } from './core/openpath.js';
import { wm } from './core/wm.js';
import { initShell, boot, applyPreset } from './core/shell.js';
import { initCanvas } from './core/canvas.js';
import { initBoards } from './core/boards.js';
import { initProject, openProject, project } from './core/project.js';
import { loadBreakpoints, loadMonaco, dirtyDocs } from './core/docs.js';
import { initWorkspaces, startWorkspaces } from './core/workspaces.js';
import { debounce } from './core/dom.js';
import { toast } from './core/ui.js';

import editor from './apps/editor.js';
import terminal from './apps/terminal.js';
import explorer from './apps/explorer.js';
import sysmon from './apps/sysmon.js';
import net from './apps/net.js';
import procs from './apps/procs.js';
import logs from './apps/logs.js';
import git from './apps/git.js';
import api from './apps/apitester.js';
import db from './apps/db.js';
import arch from './apps/arch.js';
import search from './apps/search.js';
import markdown from './apps/markdown.js';
import json from './apps/json.js';
import ssh from './apps/ssh.js';
import debug from './apps/debug.js';
import tests from './apps/tests.js';
import build from './apps/build.js';
import events from './apps/events.js';
import audit from './apps/audit.js';
import settingsApp from './apps/settings.js';
import diff from './apps/diff.js';
import collab from './apps/collab.js';
import agent from './apps/agent.js';
import orchestra from './apps/orchestra.js';
import webapp from './apps/webapp.js';
import nativeApp from './apps/native.js';
import agentlive from './apps/agentlive.js';
import preview from './apps/preview.js';

const APPS = [editor, terminal, explorer, sysmon, net, procs, logs, git, api, db, arch, search, markdown, json, ssh, debug, tests, build, events, audit, settingsApp, diff, collab, agent, orchestra, webapp, nativeApp, agentlive, preview];

window.addEventListener('error', (e) => { call('app:log', 'error', `${e.message} @ ${e.filename}:${e.lineno}`).catch(() => {}); });
window.addEventListener('unhandledrejection', (e) => { call('app:log', 'error', String(e.reason && e.reason.stack || e.reason)).catch(() => {}); });

// ───────── pop-out windows ─────────
// The main window sends a tool to its own OS window: it closes here (asking to save first, like any
// close) and opens there with the same state. A pop-out can dock back into the main window.
bus.on('wm:popout', async (win) => {
  let state = {};
  try { state = (win.instance && win.instance.serialize) ? win.instance.serialize() : {}; } catch { /* no state */ }
  const r = win.el.getBoundingClientRect();
  const spec = { app: win.app.id, state, title: win.title, width: r.width + 2, height: r.height + 2, project: project.root };
  if (!(await wm.close(win))) return;
  call('app:popout', spec).catch((e) => toast(e.message, 'error'));
});
on('app:adopt', (spec) => { wm.open(spec.app, { state: spec.state || {} }).catch(() => {}); });
// "Open with Elysius IDE" from Explorer (or a path on the command line) while this window is open.
on('app:openPaths', (paths) => { openPaths(paths); });

/** A pop-out window: this page shows just one tool, framed by the operating-system window. */
async function solo(token) {
  wm.solo = true;
  document.body.classList.add('solo');
  await loadSettings();
  wm.init(document.getElementById('desktop'));
  for (const a of APPS) wm.register(a);
  initShell();
  await initProject();
  const spec = await call('app:soloSpec', token).catch(() => null);
  if (!spec || !wm.apps.has(spec.app)) { document.body.insertAdjacentHTML('beforeend', '<div class="empty"><div><b>NOTHING TO SHOW</b>this pop-out has no tool (it may have been reloaded)</div></div>'); return; }
  if (spec.project) await openProject(spec.project, { silent: true });
  startTelemetry();
  loadBreakpoints().catch(() => {});
  loadMonaco();
  const win = await wm.open(spec.app, { state: spec.state || {}, maximized: true });
  if (spec.title && spec.title !== win.app.title) win.setTitle(spec.title);
  const syncTitle = () => { document.title = `${win.title}${win.sub ? ' — ' + win.sub : ''} · Elysius IDE`; call('app:setTitle', document.title).catch(() => {}); };
  syncTitle(); bus.on('wm:changed', debounce(syncTitle, 200));
  // Closing the tool closes its window; docking sends it back to the main Elysius IDE window.
  let closing = false;
  bus.on('wm:close', (w) => { if (w === win) { closing = true; call('app:close'); } });
  // Alt+F4 / the OS closing the window: unsaved files still get their "save changes?" prompt.
  addEventListener('beforeunload', (e) => { if (closing || !dirtyDocs().length) return; e.preventDefault(); e.returnValue = false; wm.close(win); });
  bus.on('wm:dock', async (w) => {
    let state = {};
    try { state = w.instance && w.instance.serialize ? w.instance.serialize() : {}; } catch { /* none */ }
    if (!(await wm.close(w))) return;
    await call('app:dock', { app: w.app.id, state, title: w.title }).catch(() => {});
  });
  // A tool opened from here (palette, links) goes to the main window, not into this pop-out.
  const open = wm.open.bind(wm);
  wm.open = (appId, opts = {}) => (appId === spec.app && !wm.windows.length ? open(appId, opts) : call('app:dock', { app: appId, state: opts.state || {} }).then(() => null));
}

// Every tool shows its Alt+letter (dock tooltips, palette); closed windows can be reopened.
function keyLabels() { for (const [l, [id]] of Object.entries(TOOL_KEYS)) { const a = wm.apps.get(id); if (a) a.key = 'Alt+' + l; } }
bus.on('wm:closing', rememberClosed);

async function main() {
  const token = new URLSearchParams(location.search).get('solo');
  if (token) return solo(token);
  await loadSettings();
  if (!settings.themeChosen) await chooseTheme(); // first launch: how should it look?
  wm.init(document.getElementById('desktop'));
  for (const a of APPS) wm.register(a);
  keyLabels();
  initShell();
  initCanvas();
  initBoards();
  const booting = boot();
  await initProject();
  await initWorkspaces(); // before windows are restored: it decides how many workspaces exist
  startTelemetry();
  loadBreakpoints().catch(() => {});
  loadMonaco(); // warm up in the background

  const session = await call('store:get', 'session', null).catch(() => null);
  if (session && session.project) await openProject(session.project, { silent: true });
  await booting;
  if (session && session.layout && session.layout.windows && session.layout.windows.length) {
    await wm.restoreLayout(session.layout, { replace: false });
  } else {
    if (!project.root) {
      const info = await call('fs:home');
      await openProject(info.cwd && info.cwd !== '/' ? info.cwd : info.home, { silent: true });
    }
    await applyPreset('Dev station', { replace: false });
    toast('Drag windows by their title bar. Throw them at screen edges to snap. Ctrl+Shift+P opens the command palette.', 'info', 'WELCOME TO ELYSIUS IDE', 9000);
  }

  await startWorkspaces();
  // Files and folders this launch was asked to open ("Open with Elysius IDE").
  openPaths(await call('app:takeOpenPaths').catch(() => []));
  // Tools docked back from pop-outs while this window was closed.
  for (const spec of await call('app:takeAdopted').catch(() => [])) wm.open(spec.app, { state: spec.state || {} }).catch(() => {});

  const persist = () => call('store:set', 'session', { project: project.root, layout: wm.serialize(), ts: Date.now() }).catch(() => {});
  bus.on('wm:persist', debounce(persist, 900));
  bus.on('project:changed', debounce(persist, 900));
  bus.on('wm:persist-now', persist);
  window.addEventListener('beforeunload', persist);
  setInterval(persist, 30000); // terminals' cwd and editor scroll positions drift without wm events
}

main().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;left:60px;top:60px;color:#ff3b5c;z-index:99999">Elysius IDE failed to start:\n${String(e.stack || e)}</pre>`);
});
