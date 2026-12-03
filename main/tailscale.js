'use strict';
// What Tailscale knows: is this computer on a tailnet, which address does it have there, and which
// other computers are on it. Read from the official `tailscale status --json` command.
const fs = require('fs');
const path = require('path');
const { run, which } = require('./util');

function cli() {
  const found = which('tailscale');
  if (found) return found;
  const guesses = process.platform === 'win32'
    ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe')]
    : ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/usr/bin/tailscale'];
  return guesses.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

const ipv4 = (ips) => (ips || []).find((i) => /^\d+\.\d+\.\d+\.\d+$/.test(i)) || null;
const shortName = (p) => String((p.DNSName || '').replace(/\.$/, '').split('.')[0] || p.HostName || '?');

function parse(j) {
  if (!j || j.BackendState !== 'Running') {
    const state = j && j.BackendState;
    const reason = state === 'NeedsLogin' ? 'Tailscale is not signed in. Open Tailscale and log in.'
      : state === 'Stopped' ? 'Tailscale is switched off. Open Tailscale and connect.'
        : 'Tailscale is not connected yet (it may still be starting, or has no internet).';
    return { installed: true, running: false, reason, ip: null, name: null, peers: [] };
  }
  const self = j.Self || {};
  const peers = Object.values(j.Peer || {}).map((p) => ({ name: shortName(p), ip: ipv4(p.TailscaleIPs), online: !!p.Online, os: p.OS || '' })).filter((p) => p.ip);
  return { installed: true, running: true, reason: null, ip: ipv4(self.TailscaleIPs), name: shortName(self), peers };
}

/** { installed, running, reason, ip, name, peers: [{name, ip, online, os}] } — never throws. */
async function status() {
  // Tests point this at a file shaped like `tailscale status --json`.
  const fake = process.env.ELYSIUS_TAILSCALE_JSON;
  if (fake) { try { return parse(JSON.parse(fs.readFileSync(fake, 'utf8'))); } catch { return parse(null); } }
  const bin = cli();
  if (!bin) return { installed: false, running: false, reason: 'Tailscale is not installed. Get it from tailscale.com/download.', ip: null, name: null, peers: [] };
  const r = await run(bin, ['status', '--json'], { timeout: 8000 });
  try { return parse(JSON.parse(r.stdout)); } catch { return parse(null); }
}

module.exports = { status, cli, parse };
