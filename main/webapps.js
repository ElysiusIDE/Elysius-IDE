'use strict';
// Web apps (YouTube, Spotify, ChatGPT, docs…) run inside Elysius IDE windows as <webview> guests.
// They are isolated from the IDE: their own persistent session (logins survive restarts), no
// preload, no Node, sandboxed, http(s) only. The IDE page itself stays locked down as before.
const { session, app } = require('electron');

const PARTITION = 'persist:apps';
const SAFE_URL = /^(https?:\/\/|about:blank$)/i;
// Permissions a web app may use without asking. Camera, microphone, location, notifications,
// USB/serial/HID and the like are refused.
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'speaker-selection']);

// IDE shortcuts that should still work while a web app has keyboard focus.
function forwardedKey(input) {
  const ctrl = input.control || input.meta;
  const k = input.key;
  if (input.type === 'keyUp') return k === 'Control' || k === 'Meta';
  if (k === 'F11' || k === 'F1') return true;
  if (!ctrl) return input.alt && /^Key[A-Z]$/.test(input.code); // Alt + letter opens tools
  if (k === 'Tab' || k === '`') return true;
  if (input.alt) return /^(Digit[1-9]|Arrow|Home$|KeyT$|KeyD$|KeyC$|KeyL$|KeyB$|PageUp$|PageDown$)/.test(input.code);
  if (input.shift) return /^Key[PADFWSTN]$/.test(input.code);
  return /^(KeyW|KeyO|KeyP|Digit[1-9]|Comma)$/.test(input.code);
}

function setupWebApps(getWindow) {
  const ses = session.fromPartition(PARTITION);
  // Some sites (Google sign-in among them) turn away browsers that announce themselves as Electron.
  ses.setUserAgent(app.userAgentFallback.replace(/\s(Electron|phantom-ide|PHANTOM|Elysius[- ]?IDE|elysius-ide)\/\S+/gi, ''));
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));

  const send = (channel, payload) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send(channel, payload); };

  app.on('web-contents-created', (_e, wc) => {
    // Only our own page may embed guests, and only on our terms.
    wc.on('will-attach-webview', (ev, prefs, params) => {
      // Only Elysius IDE's own pages (the main window or a pop-out) may embed guests.
      if (!wc.getURL().startsWith('app://phantom/') || params.partition !== PARTITION || !SAFE_URL.test(params.src || 'about:blank')) { ev.preventDefault(); return; }
      delete prefs.preload;
      delete prefs.preloadURL;
      Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, plugins: false, experimentalFeatures: false });
    });

    if (wc.getType() !== 'webview') return;
    // Messages go to the Elysius IDE window that hosts this web app (the main window or a pop-out).
    const sendHost = (ch, p) => { const h = wc.hostWebContents; if (h && !h.isDestroyed()) h.send(ch, p); else send(ch, p); };
    wc.on('will-navigate', (ev, url) => { if (!/^https?:/i.test(url)) ev.preventDefault(); });
    wc.on('will-redirect', (ev, url) => { if (!/^https?:/i.test(url)) ev.preventDefault(); });
    // Links that open a new window become a new web-app window in Elysius IDE.
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (/^https?:/i.test(url)) sendHost('webapps:open', { url, background: disposition === 'background-tab' });
      return { action: 'deny' };
    });
    wc.on('before-input-event', (ev, input) => {
      if (!forwardedKey(input)) return;
      if (input.type === 'keyDown') ev.preventDefault();
      sendHost('webapps:key', { type: input.type, key: input.key, code: input.code, ctrl: !!input.control, meta: !!input.meta, alt: !!input.alt, shift: !!input.shift });
    });
  });
}

module.exports = { setupWebApps, PARTITION };
