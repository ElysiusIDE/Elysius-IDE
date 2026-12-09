'use strict';
const { app, BrowserWindow, ipcMain, protocol, shell, dialog, net, session, Menu, screen, safeStorage, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { createCore } = require('./registry');

// The app was called PHANTOM before it became Elysius IDE: keep using that data folder (settings,
// sessions, layouts, encrypted API keys) when it exists, instead of starting over.
{
  const legacy = path.join(app.getPath('appData'), 'PHANTOM');
  if (fs.existsSync(legacy) && !app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', legacy);
}
const winkeys = require('./native/winkeys');
const { setupWebApps } = require('./webapps');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'renderer');
const NM = path.join(ROOT, 'node_modules');
const ORIGIN = 'app://phantom';
const DEV = process.argv.includes('--dev');

// Static mounts served over the privileged app:// scheme. Nothing outside these roots is reachable.
const MOUNTS = [
  ['/vendor/monaco/', path.join(NM, 'monaco-editor', 'min')],
  ['/vendor/xterm/', path.join(NM, '@xterm', 'xterm')],
  ['/vendor/xterm-fit/', path.join(NM, '@xterm', 'addon-fit')],
  ['/vendor/xterm-search/', path.join(NM, '@xterm', 'addon-search')],
  ['/vendor/xterm-links/', path.join(NM, '@xterm', 'addon-web-links')],
  ['/vendor/marked/', path.join(NM, 'marked')],
  ['/vendor/dompurify/', path.join(NM, 'dompurify')],
  ['/', RENDERER]
];

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }
]);

// ── graphics: draw on the GPU, and fall back to software on machines where the GPU keeps crashing ──
const gpuFile = () => path.join(app.getPath('userData'), 'gpu.json');
const readJsonSync = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return {}; } };
const gpuState = readJsonSync(gpuFile());
const userSettings = readJsonSync(path.join(app.getPath('userData'), 'store', 'settings.json'));
const useGpu = userSettings.hardwareAcceleration !== false && !(gpuState.crashes >= 3);
if (useGpu) {
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');
  app.commandLine.appendSwitch('force_high_performance_gpu'); // laptops with two graphics chips
  app.commandLine.appendSwitch('enable-features', 'CanvasOopRasterization');
} else app.disableHardwareAcceleration();
app.on('child-process-gone', (_e, d) => {
  if (d.type !== 'GPU' || d.reason === 'clean-exit' || d.reason === 'killed') return;
  gpuState.crashes = (gpuState.crashes || 0) + 1;
  try { fs.mkdirSync(path.dirname(gpuFile()), { recursive: true }); fs.writeFileSync(gpuFile(), JSON.stringify(gpuState)); } catch { /* read-only profile */ }
});

// ── never die silently: write problems to crash.log and keep running ──
function crashLog(kind, err) {
  const line = `${new Date().toISOString()} ${kind}: ${(err && err.stack) || err}\n`;
  console.error(line);
  try { const f = path.join(app.getPath('userData'), 'crash.log'); if (fs.existsSync(f) && fs.statSync(f).size > 1e6) fs.rmSync(f); fs.appendFileSync(f, line); } catch { /* nowhere to write */ }
}
process.on('uncaughtException', (e) => crashLog('uncaughtException', e));
process.on('unhandledRejection', (e) => crashLog('unhandledRejection', e));
// A second launch (e.g. Explorer's "Open with Elysius IDE") hands its paths to the running copy and leaves at once.
if (!app.requestSingleInstanceLock()) app.exit(0);

// "Open with Elysius IDE" (Explorer) and "elysius <file>" pass paths on the command line. They are
// opened by the running window: files in the editor, programs as desktop apps, folders as projects.
const pendingOpen = [];
function pathsFromArgv(argv, cwd) {
  // Packaged: [exe, ...args]. Development: [electron, appDir, ...args]. Chromium may add or move
  // switches (especially for a second launch), so skip only the program itself and our own folder.
  const rest = argv.slice(1).filter((a) => a && !a.startsWith('-'));
  const out = [];
  for (const a of rest) {
    const p = path.resolve(cwd || process.cwd(), a);
    if (path.resolve(p) === path.resolve(app.getAppPath())) continue;
    try { fs.statSync(p); out.push(p); } catch { /* not a path */ }
  }
  return out;
}
pendingOpen.push(...pathsFromArgv(process.argv, process.cwd()));
function openRequested(paths) {
  if (!paths.length) return;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send('app:openPaths', paths);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show(); mainWindow.focus();
  } else { pendingOpen.push(...paths); if (app.isReady() && (!mainWindow || mainWindow.isDestroyed())) createWindow(); }
}

let mainWindow = null;
let core = null;
// Every Elysius IDE window: the main desktop plus any tool popped out into its own window.
const appWindows = new Set();
const pendingSolo = new Map(); // token -> spec for a pop-out that is loading
const pendingAdopt = []; // tools docked back while the main window was closed
let nextSolo = 1;
// The window whose page made the current backend call (window controls and dialogs act on it).
const callerWindow = () => (core && core.currentWindow && !core.currentWindow.isDestroyed() ? core.currentWindow : (mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getFocusedWindow()));

const WEB_PREFS = () => ({
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webviewTag: true, // only for web-app windows; every attach is vetted in webapps.js
  spellcheck: false,
  devTools: true
});
function guardPage(win) {
  // A crashed page is reloaded instead of leaving a blank window.
  let lastReload = 0;
  win.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    crashLog('render-process-gone', d.reason);
    if (Date.now() - lastReload < 10000 || win.isDestroyed()) return;
    lastReload = Date.now();
    setTimeout(() => { if (!win.isDestroyed()) win.webContents.reload(); }, 500);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) e.preventDefault(); });
  appWindows.add(win);
  win.on('closed', () => appWindows.delete(win));
}

/** A tool in its own window: the same page in "solo" mode, showing just that one tool. */
function createPopout(spec) {
  const token = String(nextSolo++);
  pendingSolo.set(token, spec);
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(Math.max(420, Math.round(spec.width || 900)), area.width);
  const h = Math.min(Math.max(260, Math.round(spec.height || 600)), area.height);
  const win = new BrowserWindow({
    width: w, height: h, minWidth: 320, minHeight: 200,
    x: Math.round(area.x + (area.width - w) / 2 + (nextSolo % 6) * 24), y: Math.round(area.y + (area.height - h) / 3 + (nextSolo % 6) * 24),
    backgroundColor: '#050807', frame: false, show: false, title: spec.title || 'Elysius IDE',
    webPreferences: WEB_PREFS()
  });
  guardPage(win);
  win.on('closed', () => pendingSolo.delete(token));
  win.once('ready-to-show', () => win.show());
  win.loadURL(ORIGIN + '/index.html?solo=' + token);
  return true;
}
function dockBack(spec) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:adopt', spec);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } else { pendingAdopt.push(spec); createWindow(); }
  return true;
}

function resolveAsset(urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  for (const [prefix, dir] of MOUNTS) {
    if (!clean.startsWith(prefix)) continue;
    const rel = clean.slice(prefix.length) || 'index.html';
    const full = path.normalize(path.join(dir, rel));
    if (full !== dir && !full.startsWith(dir + path.sep)) return null; // traversal attempt
    return full;
  }
  return null;
}

function registerProtocol() {
  protocol.handle('app', async (req) => {
    const u = new URL(req.url);
    if (u.host !== 'phantom') return new Response('not found', { status: 404 });
    const file = resolveAsset(u.pathname);
    if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function createWindow() {
  // Never open bigger than the screen; on screens smaller than the preferred size, start maximized.
  const area = screen.getPrimaryDisplay().workAreaSize;
  const small = area.width <= 1600 || area.height <= 960;
  mainWindow = new BrowserWindow({
    width: Math.min(1600, area.width), height: Math.min(960, area.height),
    minWidth: Math.min(900, area.width), minHeight: Math.min(560, area.height),
    backgroundColor: '#050807', icon: path.join(ROOT, 'build', 'icon.png'),
    frame: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : undefined,
    show: false,
    webPreferences: WEB_PREFS()
  });
  guardPage(mainWindow);
  mainWindow.once('ready-to-show', () => { if (small) mainWindow.maximize(); mainWindow.show(); if (DEV) mainWindow.webContents.openDevTools({ mode: 'detach' }); });
  mainWindow.on('maximize', () => core && core.emit('app:windowState', { maximized: true }));
  mainWindow.on('unmaximize', () => core && core.emit('app:windowState', { maximized: false }));
  // Desktop apps embedded in Elysius IDE are child windows: hand them back before ours closes or reloads,
  // or Windows would destroy them together with it.
  mainWindow.on('close', () => { if (core && core.nativeReleaseAll) core.nativeReleaseAll(); });
  for (const ev of ['move', 'resize', 'maximize', 'unmaximize', 'restore']) mainWindow.on(ev, () => { if (core && core.nativeReplaceAll) core.nativeReplaceAll(); });
  mainWindow.webContents.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument && core && core.nativeReleaseAll) core.nativeReleaseAll(); });
  mainWindow.loadURL(ORIGIN + '/index.html');
}

function hardenSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write' || permission === 'clipboard-read'));
  ses.webRequest.onHeadersReceived((details, cb) => {
    if (!details.url.startsWith(ORIGIN)) return cb({ responseHeaders: details.responseHeaders });
    cb({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
          "font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'"
        ]
      }
    });
  });
}

app.whenReady().then(() => {
  // Elysius IDE owns all keybindings (Ctrl+W, Ctrl+R… are editor/WM shortcuts). macOS keeps a minimal
  // menu so system clipboard shortcuts and Cmd+Q keep working.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]) : null);
  registerProtocol();
  hardenSession();

  core = createCore({
    dataDir: app.getPath('userData'),
    emit: (channel, payload) => {
      for (const w of appWindows) if (!w.isDestroyed()) w.webContents.send(channel, payload);
    },
    platformHooks: {
      trash: (p) => shell.trashItem(p),
      reveal: (p) => shell.showItemInFolder(p),
      openExternal: (url) => shell.openExternal(url),
      openPath: (p) => shell.openPath(p),
      pickFolder: async (title) => {
        const r = await dialog.showOpenDialog(callerWindow(), { title: title || 'Open folder', properties: ['openDirectory', 'createDirectory'] });
        return r.canceled ? null : r.filePaths[0];
      },
      pickFile: async (title, filters) => {
        const r = await dialog.showOpenDialog(callerWindow(), { title: title || 'Open file', properties: ['openFile'], filters });
        return r.canceled ? null : r.filePaths[0];
      },
      saveFile: async (title, defaultPath) => {
        const r = await dialog.showSaveDialog(callerWindow(), { title, defaultPath });
        return r.canceled ? null : r.filePath;
      },
      // Window controls act on the window whose page asked (the main desktop or a pop-out).
      window: {
        minimize: () => callerWindow().minimize(),
        toggleMaximize: () => { const w = callerWindow(); if (w.isMaximized()) w.unmaximize(); else w.maximize(); },
        close: () => callerWindow().close(),
        devtools: () => callerWindow().webContents.toggleDevTools(),
        fullscreen: (on) => { const w = callerWindow(); const was = w.isFullScreen(); w.setFullScreen(typeof on === 'boolean' ? on : !was); return was; },
        isMaximized: () => callerWindow().isMaximized(),
        setTitle: (t) => callerWindow().setTitle(String(t).slice(0, 200))
      },
      // Pop-out windows.
      popout: (spec) => createPopout(spec),
      soloSpec: (token) => pendingSolo.get(String(token)) || null, // kept while the window lives, so a reload works
      dock: (spec) => dockBack(spec),
      takeAdopted: () => pendingAdopt.splice(0),
      takeOpenPaths: () => pendingOpen.splice(0),
      // How Explorer should start this app ("Open with Elysius IDE").
      launchCommand: () => ({ exe: process.execPath, args: process.defaultApp ? [app.getAppPath()] : [], packaged: !process.defaultApp }),
      openMain: () => { if (mainWindow && !mainWindow.isDestroyed()) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } else createWindow(); return true; },
      // API keys for agents are encrypted with the OS keychain (DPAPI / Keychain / libsecret).
      // Newer Electron versions replace the blocking safeStorage calls with async ones; use whichever exists.
      secrets: {
        available: async () => {
          try { return typeof safeStorage.isAsyncEncryptionAvailable === 'function' ? await safeStorage.isAsyncEncryptionAvailable() : safeStorage.isEncryptionAvailable(); } catch (e) { crashLog('safeStorage', e); return false; }
        },
        encrypt: async (s) => (typeof safeStorage.encryptStringAsync === 'function' ? await safeStorage.encryptStringAsync(s) : safeStorage.encryptString(s)).toString('base64'),
        decrypt: async (b) => {
          const buf = Buffer.from(b, 'base64');
          if (typeof safeStorage.decryptStringAsync === 'function') {
            try { const r = await safeStorage.decryptStringAsync(buf); return typeof r === 'string' ? r : r.result; }
            catch (e) { if (typeof safeStorage.decryptString !== 'function') throw e; } // saved by an older version
          }
          return safeStorage.decryptString(buf);
        }
      },
      // Embedding desktop apps (services/native.js): our window handle and processes, shortcut targets, icons.
      native: {
        hwnd: () => (mainWindow && !mainWindow.isDestroyed() ? Number(mainWindow.getNativeWindowHandle().readBigUInt64LE(0)) : 0),
        pids: () => app.getAppMetrics().map((m) => m.pid),
        shortcut: (p) => (process.platform === 'win32' ? shell.readShortcutLink(p).target || '' : ''),
        icon: async (p) => { try { return (await app.getFileIcon(p, { size: 'large' })).toDataURL(); } catch { return null; } }
      },
      gpu: () => ({ enabled: useGpu, crashes: gpuState.crashes || 0, status: app.getGPUFeatureStatus() }),
      gpuReset: () => { gpuState.crashes = 0; try { fs.writeFileSync(gpuFile(), JSON.stringify(gpuState)); } catch { /* ignore */ } },
      versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }
    }
  });

  for (const [channel, fn] of core.handlers) {
    ipcMain.handle(channel, async (event, ...args) => {
      // Only our own top-level page may call the backend.
      const url = event.senderFrame && event.senderFrame.url;
      if (!url || !url.startsWith(ORIGIN + '/')) return { __err: 'forbidden origin' };
      core.currentWindow = BrowserWindow.fromWebContents(event.sender);
      try { return { __ok: true, v: await fn(...args) }; }
      catch (err) { return { __err: (err && err.message) || String(err) }; }
    });
  }

  setupWebApps(() => mainWindow); // vets every <webview> attach and isolates web apps in their own session
  createWindow();
  startCanvasShortcuts();
  startSnapKeys();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

// Moving around the plane must work whatever has the keyboard: the editor, a terminal, a web app, or a
// desktop program running inside Elysius IDE (which Elysius IDE's page never hears). While Elysius IDE or one of its
// programs is the foreground window these keys are registered system-wide; otherwise they are released
// so other applications keep them. Ctrl+Shift+S is only taken while a program inside Elysius IDE is in
// front: in Elysius IDE's own page it stays the editor's "Save as" there.
// Win+arrows belong to Windows and can't be registered, so they come from a keyboard hook (winkeys.js)
// that is only in place while Elysius IDE has the keyboard.
function startSnapKeys() {
  const hook = winkeys.start({
    wanted: () => !!mainWindow && !mainWindow.isDestroyed() && (mainWindow.isFocused() || !!(core && core.nativeIsForeground && core.nativeIsForeground())),
    onArrow: (key) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:shortcut', { action: 'snap', key }); }
  });
  if (!hook) return;
  mainWindow.on('focus', hook.sync); mainWindow.on('blur', hook.sync);
  app.on('will-quit', hook.stop);
}
const CANVAS_KEYS = { 'CommandOrControl+Shift+A': 'left', 'CommandOrControl+Shift+D': 'right', 'CommandOrControl+Shift+W': 'up', 'CommandOrControl+Shift+S': 'down', 'CommandOrControl+Shift+F': 'free' };
function startCanvasShortcuts() {
  const held = new Set();
  const sync = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const ours = mainWindow.isFocused();
    const program = !ours && !!(core && core.nativeIsForeground && core.nativeIsForeground());
    for (const [accel, action] of Object.entries(CANVAS_KEYS)) {
      const want = (ours || program) && (action !== 'down' || program);
      if (want && !held.has(accel)) {
        try { if (globalShortcut.register(accel, () => mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.send('app:shortcut', { action }))) held.add(accel); } catch { /* taken by another app */ }
      } else if (!want && held.has(accel)) { globalShortcut.unregister(accel); held.delete(accel); }
    }
  };
  const t = setInterval(sync, 200);
  mainWindow.on('focus', sync); mainWindow.on('blur', sync);
  app.on('will-quit', () => { clearInterval(t); globalShortcut.unregisterAll(); });
  sync();
}

app.on('second-instance', (_e, argv, cwd) => {
  const paths = pathsFromArgv(argv, cwd);
  if (paths.length) { openRequested(paths); return; }
  if (mainWindow && !mainWindow.isDestroyed()) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } else if (app.isReady()) createWindow();
});

let quitting = false;
app.on('before-quit', async (e) => {
  if (quitting || !core) return;
  e.preventDefault();
  quitting = true;
  await core.shutdown();
  app.quit();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
