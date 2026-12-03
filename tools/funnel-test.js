'use strict';
// Live sessions through the built-in Tailscale, offline: a stand-in helper plays the role of
// elysius-tsnet (reports ready, forwards connections with the PROXY line) so the host's handling and a
// guest joining through it are tested for real. Usage: node tools/funnel-test.js
const os = require('os');
const fs = require('fs');
const path = require('path');
const net = require('net');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elysius-funnel-'));
const portFile = path.join(dir, 'port');
const fake = path.join(dir, 'fake-tsnet.js');
fs.writeFileSync(fake, `
const net = require('net'); const fs = require('fs');
const a = process.argv; const fwd = a[a.indexOf('-forward') + 1].split(':');
const out = (o) => console.log(JSON.stringify(o));
out({ type: 'auth', url: 'https://login.tailscale.com/a/test' });
const srv = net.createServer((c) => { const l = net.connect(Number(fwd[1]), fwd[0], () => { l.write('PROXY 203.0.113.7\\n'); c.pipe(l); l.pipe(c); }); l.on('error', () => c.destroy()); c.on('error', () => l.destroy()); });
srv.listen(0, '127.0.0.1', () => { fs.writeFileSync(${JSON.stringify(portFile)}, String(srv.address().port)); setTimeout(() => { out({ type: 'running', name: 'elysius-test.tail.ts.net' }); out({ type: 'enable', url: 'https://login.tailscale.com/f/funnel?node=test' }); out({ type: 'ready', name: 'elysius-test.tail.ts.net', port: 443 }); }, 300); });
process.stdin.on('end', () => process.exit(0)); process.stdin.resume();
`);
process.env.ELYSIUS_TSNET_BIN = fake;
process.env.ELYSIUS_TAILSCALE_JSON = path.join(dir, 'none.json'); // installed Tailscale: not connected
process.env.PHANTOM_P2P = '0';

const { createCore } = require('../main/registry');
const mk = () => {
  const msgs = []; const secs = [];
  const core = createCore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'elysius-funnel-core-')), emit: (ch, p) => { if (ch === 'collab:msg') msgs.push(p); } });
  core.bus.on('event', (e) => { if (e.source === 'SEC') secs.push(e.message); });
  return { core, msgs, secs, call: (ch, ...a) => core.handlers.get(ch)(...a) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(40); } return false; };
let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  \x1b[32m✓\x1b[0m', m); } else { fail++; console.log('  \x1b[31m✗\x1b[0m', m); } };
const throws = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };

(async () => {
  console.log('\nlive session through the built-in Tailscale (stand-in helper)');
  const H = mk(); const G = mk(); const BAD = mk();
  const session = await H.call('collab:host', { name: 'host', port: 49500 });
  ok(session.funnel && ['starting', 'auth'].includes(session.funnel.state), 'hosting starts the built-in Tailscale');
  ok(await waitFor(() => H.msgs.some((m) => m.type === 'funnel' && m.funnel.state === 'auth' && /login\.tailscale\.com/.test(m.funnel.url))), 'the sign-in link reaches the window');
  ok(await waitFor(() => H.msgs.some((m) => m.type === 'funnel' && m.funnel.state === 'ready')), 'then it reports ready with the public name');
  ok(H.msgs.some((m) => m.type === 'funnel' && m.funnel.state === 'enable' && /f\/funnel/.test(m.funnel.url)), 'the one-button enable page reaches the window');
  const port = Number(fs.readFileSync(portFile, 'utf8'));

  const w = await G.call('collab:join', { code: session.code, address: `127.0.0.1:${port}`, name: 'guest' });
  ok(w.peers.length === 2, `guest joins through the helper's forwarding (${w.host})`);
  ok(await waitFor(() => H.msgs.some((m) => m.type === 'joined')), 'host sees the guest');
  await G.call('collab:send', { type: 'chat', text: 'through the funnel' });
  ok(await waitFor(() => H.msgs.some((m) => m.type === 'chat' && m.text === 'through the funnel')), 'messages pass');

  const e = await throws(BAD.call('collab:join', { code: 'AAAA-BBBB-CCCC-DDDD', address: `127.0.0.1:${port}`, name: 'x' }));
  ok(/code is probably wrong/i.test(e), 'a wrong code is refused');
  ok(await waitFor(() => H.secs.some((m) => /203\.0\.113\.7/.test(m))), 'and logged with the real source address, not 127.0.0.1');

  const t = await throws(BAD.call('collab:join', { code: 'AAAA-BBBB-CCCC-DDDD', address: 'nobody-here.example.ts.net', name: 'x' }));
  ok(/ts\.net:443/.test(t), 'a Tailscale link without a port is tried on 443');

  await H.call('collab:leave');
  ok(await waitFor(() => G.msgs.some((m) => m.type === 'ended')), 'ending the session tells the guest');
  await H.call('collab:funnelForget');
  ok(true, 'sign-in can be forgotten');
  for (const n of [H, G, BAD]) await n.core.shutdown();
  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
