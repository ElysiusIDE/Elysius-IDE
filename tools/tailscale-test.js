'use strict';
// Live sessions over Tailscale: guests join with only the code, found among the tailnet computers.
// The tailnet is described by a file shaped like `tailscale status --json` whose "peer" is this
// computer's loopback address, so the real routing code runs without needing a second machine.
// Usage: node tools/tailscale-test.js
const os = require('os');
const fs = require('fs');
const path = require('path');
const fixture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'elysius-ts-')), 'status.json');
const tailnet = (state = 'Running') => ({
  BackendState: state,
  Self: { HostName: 'this-pc', DNSName: 'this-pc.tail.ts.net.', TailscaleIPs: ['100.64.0.1'] },
  Peer: {
    a: { HostName: 'sleeping', DNSName: 'sleeping.tail.ts.net.', TailscaleIPs: ['127.0.0.9'], Online: false },
    b: { HostName: 'nothing-there', DNSName: 'nothing-there.tail.ts.net.', TailscaleIPs: ['192.0.2.1'], Online: true },
    c: { HostName: 'friend-pc', DNSName: 'friend-pc.tail.ts.net.', TailscaleIPs: ['127.0.0.1'], Online: true }
  }
});
fs.writeFileSync(fixture, JSON.stringify(tailnet()));
process.env.ELYSIUS_TAILSCALE_JSON = fixture;
process.env.PHANTOM_P2P = '0'; // only the Tailscale route may succeed
process.env.ELYSIUS_COLLAB_PORT = '47457'; // own ports: a running Elysius may hold the usual ones

const { createCore } = require('../main/registry');
const { TextOperation, OTClient } = require('../renderer/js/shared/ot.js');
const ts = require('../main/tailscale');

const mk = () => {
  const msgs = []; const listeners = [];
  const core = createCore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'elysius-ts-core-')), emit: (ch, p) => { if (ch === 'collab:msg') { msgs.push(p); listeners.forEach((f) => f(p)); } } });
  return { core, msgs, listeners, call: (ch, ...a) => core.handlers.get(ch)(...a) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(30); } return false; };
let pass = 0; let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  \x1b[32m✓\x1b[0m', m); } else { fail++; console.log('  \x1b[31m✗\x1b[0m', m); } };
const throws = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };

(async () => {
  console.log('\ntailscale status parsing');
  const st = await ts.status();
  ok(st.running && st.ip === '100.64.0.1' && st.name === 'this-pc' && st.peers.filter((p) => p.online).length === 2, 'reads own address and online computers');
  ok(/sign|log in/i.test(ts.parse({ BackendState: 'NeedsLogin' }).reason), 'explains a signed-out Tailscale');
  ok(!ts.parse(null).running, 'unreadable status counts as not connected');

  console.log('\nlive session over Tailscale');
  const H = mk(); const G = mk(); const BAD = mk();
  const port = 47457;
  const session = await H.call('collab:host', { name: 'host', port });
  ok(session.tailscale && session.tailscale.running && session.tailscale.ip === '100.64.0.1' && session.port === port, `host reports its Tailscale address (${session.tailscale && session.tailscale.ip}:${session.port})`);

  const found = await G.call('collab:discover', { ms: 900 });
  ok(found.some((x) => x.port === port), 'FIND SESSIONS also asks tailnet computers');

  const t = Date.now();
  const w = await G.call('collab:join', { code: session.code.toLowerCase(), name: 'guest' });
  ok(w.host === 'Tailscale (friend-pc)' && w.peers.length === 2, `guest joined with only the code via ${w.host} in ${Date.now() - t} ms`);
  ok(await waitFor(() => H.msgs.some((m) => m.type === 'joined')), 'host sees the guest arrive');

  const text = 'print("hello")\n';
  await H.call('collab:send', { type: 'share', id: 'doc1', name: 'main.py', text });
  ok(await waitFor(() => G.msgs.some((m) => m.type === 'docs' && m.docs.length === 1)), 'shared file reaches the guest');
  await G.call('collab:send', { type: 'open', id: 'doc1' });
  await waitFor(() => G.msgs.some((m) => m.type === 'doc'));
  const doc = G.msgs.find((m) => m.type === 'doc');
  ok(doc && doc.text === text, 'guest opens it');
  const op = TextOperation.fromDiff(doc.text, doc.text + '# from the guest\n');
  new OTClient(doc.rev, (rev, o) => G.call('collab:send', { type: 'op', id: 'doc1', rev, op: o.toJSON() }), () => {}).applyClient(op);
  ok(await waitFor(() => H.msgs.some((m) => m.type === 'op' && m.id === 'doc1')), 'edits travel back to the host');
  await G.call('collab:send', { type: 'chat', text: 'hi over tailscale' });
  ok(await waitFor(() => H.msgs.some((m) => m.type === 'chat' && m.text === 'hi over tailscale')), 'chat works');

  const bad = await throws(BAD.call('collab:join', { code: 'AAAA-BBBB-CCCC-DDDD', name: 'intruder' }));
  ok(/none of your 2 online computers is hosting/i.test(bad), 'a wrong code gets in nowhere, with a clear message');

  await H.call('collab:leave');
  ok(await waitFor(() => G.msgs.some((m) => m.type === 'ended')), 'ending the session tells the guest');

  fs.writeFileSync(fixture, JSON.stringify(tailnet('Stopped')));
  const off = await throws(BAD.call('collab:join', { code: 'AAAA-BBBB-CCCC-DDDD', name: 'x' }));
  ok(/switched off/i.test(off), 'with Tailscale off, the join error says so');

  for (const n of [H, G, BAD]) await n.core.shutdown();
  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
