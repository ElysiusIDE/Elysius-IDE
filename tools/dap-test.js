'use strict';
// Debugger test for the debug-adapter languages, against whatever is installed (plain Node).
// Python needs debugpy; the others are skipped when their tools are missing.
// Usage: node tools/dap-test.js
const os = require('os');
const fs = require('fs');
const path = require('path');
const { createCore } = require('../main/registry');
const { which, run } = require('../main/util');

let pass = 0; let fail = 0; let skip = 0;
async function t(name, fn) {
  try { const r = await fn(); if (r === 'skip') { console.log('  \x1b[33m-\x1b[0m', name, '(skipped: tool not installed)'); skip++; return; } console.log('  \x1b[32m✓\x1b[0m', name, r !== undefined ? `\x1b[2m${String(r).slice(0, 140)}\x1b[0m` : ''); pass++; }
  catch (e) { console.log('  \x1b[31m✗\x1b[0m', name, '\n     ', String(e.stack || e).split('\n').slice(0, 4).join('\n      ')); fail++; }
}
const assert = (c, m) => { if (!c) throw new Error('assert: ' + m); };

const waiters = [];
const core = createCore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-dap-')), emit: (ch, p) => { for (const w of [...waiters]) if (w.ch === ch && w.pred(p)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(p); } } });
const call = (ch, ...a) => core.handlers.get(ch)(...a);
const waitFor = (ch, pred = () => true, ms = 30000) => new Promise((resolve, reject) => { const w = { ch, pred, resolve }; waiters.push(w); setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error('timeout waiting for ' + ch)); } }, ms); });

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-dap-src-'));
  console.log('\npython (debugpy)');
  await t('breakpoint, variables, evaluate, step, continue', async () => {
    const file = path.join(dir, 'prog.py');
    fs.writeFileSync(file, ['def total(items):', '    s = 0', '    for i in items:', '        s += i', '    return s', '', 'data = [1, 2, 3, 4]', 'result = total(data)', "print('result is', result)", ''].join('\n'));
    await call('debug:setBreakpoints', file, [4]);
    const startP = call('debug:start', { program: file, cwd: dir });
    const paused = await waitFor('debug:paused');
    const s = await startP;
    assert(paused.id === s.id && paused.frames[0].line === 4 && paused.frames[0].fn === 'total', JSON.stringify(paused.frames[0]));
    const locals = paused.frames[0].scopes.find((x) => x.type === 'local');
    const vars = await call('debug:properties', s.id, locals.objectId);
    const v = Object.fromEntries(vars.map((x) => [x.name, x.value]));
    assert(v.s === '0' && v.i === '1', JSON.stringify(v));
    const ev = await call('debug:evaluate', s.id, paused.frames[0].id, 'sum(items) * 10');
    assert(ev.value === '100', JSON.stringify(ev));
    const items = vars.find((x) => x.name === 'items');
    const kids = await call('debug:properties', s.id, items.objectId);
    assert(kids.some((k) => k.value === '4'), 'expand list');
    await call('debug:setBreakpoints', file, []);
    const stepped = waitFor('debug:paused', (p) => p.id === s.id);
    await call('debug:stepOver', s.id);
    const p2 = await stepped;
    const printed = waitFor('debug:output', (p) => p.id === s.id && /result is 10/.test(p.data), 20000);
    const ended = waitFor('debug:ended', (p) => p.id === s.id, 20000);
    await call('debug:resume', s.id);
    await printed; await ended;
    return `paused at total():4 with s=0 i=1, eval=100, stepped to line ${p2.frames[0].line}, output + exit seen`;
  });
  await t('missing tool gives an install hint', async () => {
    const file = path.join(dir, 'main.go'); fs.writeFileSync(file, 'package main\nfunc main() {}\n');
    if (which('dlv')) return 'skip';
    try { await call('debug:start', { program: file }); } catch (e) { assert(/Delve|dlv/.test(e.message), e.message); return e.message.split('\n')[0]; }
    throw new Error('started without dlv');
  });
  await t('unsupported file type is refused clearly', async () => {
    const file = path.join(dir, 'notes.txt'); fs.writeFileSync(file, 'x');
    try { await call('debug:start', { program: file }); } catch (e) { return e.message; }
    throw new Error('accepted');
  });

  await core.shutdown();
  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped\n`);
  process.exit(fail ? 1 : 0);
})();
