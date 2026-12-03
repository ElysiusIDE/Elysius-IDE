'use strict';
// Runs the bundled Tailscale helper (tools/tsnet-helper, built into main/bin/): the host of a live
// session gets a public, encrypted address through Tailscale Funnel without installing Tailscale.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

function binary() {
  const fake = process.env.ELYSIUS_TSNET_BIN;
  if (fake !== undefined) return fake && fs.existsSync(fake) ? fake : null;
  const p = path.join(__dirname, 'bin', process.platform === 'win32' ? 'elysius-tsnet.exe' : 'elysius-tsnet')
    .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  return fs.existsSync(p) ? p : null;
}

const hostLabel = () => ('elysius-' + os.hostname().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')).slice(0, 40);
const firstUrl = (t) => ((/https:\/\/[^\s"')]+/.exec(String(t)) || [])[0] || '').replace(/[.,]$/, '') || null;

/**
 * Publish local `forward` (127.0.0.1:port). onState gets {state, url?, name?, port?, message?}:
 * starting → auth (url: sign in) → enable (url: one button, first time only) → publishing → ready (name, port), or funnelError / failed.
 */
function start({ stateDir, forward, onState }) {
  const bin = binary();
  if (!bin) { onState({ state: 'unavailable' }); return { stop() {} }; }
  fs.mkdirSync(stateDir, { recursive: true });
  const args = ['-state', stateDir, '-forward', forward, '-hostname', hostLabel()];
  const child = /\.js$/i.test(bin) ? spawn(process.execPath, [bin, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true }) : spawn(bin, args, { windowsHide: true });
  let stopped = false; let buf = ''; let last = { state: 'starting' };
  const set = (s) => { last = s; if (!stopped) onState(s); };
  onState(last);
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.type === 'auth' && /^https:\/\//.test(m.url)) set({ state: 'auth', url: m.url });
      else if (m.type === 'enable' && /^https:\/\//.test(m.url)) set({ state: 'enable', url: m.url });
      else if (m.type === 'waiting') set({ state: 'publishing', message: m.message });
      else if (m.type === 'running') set({ state: 'publishing', name: m.name });
      else if (m.type === 'funnelError') set({ state: 'funnelError', message: m.message, url: firstUrl(m.message) });
      else if (m.type === 'ready') set({ state: 'ready', name: m.name, port: m.port || 443 });
      else if (m.type === 'certError') set({ ...last, message: 'Certificate not ready yet: ' + m.message });
      else if (m.type === 'fatal') set({ state: 'failed', message: m.message });
    }
  });
  child.stderr.on('data', () => {});
  child.stdin.on('error', () => {});
  child.on('error', (e) => set({ state: 'failed', message: e.message }));
  child.on('exit', (code) => { if (!stopped && last.state !== 'failed') set({ state: 'failed', message: `the Tailscale helper stopped (${code})` }); });
  return {
    stop() {
      if (stopped) return; stopped = true;
      try { child.stdin.end(); } catch { /* gone */ }
      setTimeout(() => { if (child.exitCode === null) child.kill(); }, 1500).unref();
    }
  };
}

module.exports = { start, binary };
