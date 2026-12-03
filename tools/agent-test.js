'use strict';
// Agents backend test (plain Node, offline). Real git sandboxes and tools; the model is replaced
// by a scripted fake so planning, work, review rounds, merging and applying run deterministically.
// Set PHANTOM_LIVE_COPILOT=1 to also run one real turn through the GitHub Copilot CLI.
// Usage: node tools/agent-test.js
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const P = require('../main/agents/providers');
const SB = require('../main/agents/sandbox');
const tools = require('../main/agents/tools');
const { extractJson, normalizePlan } = require('../main/services/orchestra');

let pass = 0; let fail = 0;
async function t(name, fn) {
  try { const r = await fn(); console.log('  \x1b[32m✓\x1b[0m', name, r !== undefined ? `\x1b[2m${String(r).slice(0, 110)}\x1b[0m` : ''); pass++; }
  catch (e) { console.log('  \x1b[31m✗\x1b[0m', name, '\n     ', String(e.stack).split('\n').slice(0, 4).join('\n      ')); fail++; }
}
const assert = (c, m) => { if (!c) throw new Error('assert: ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

function makeRepo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-agent-proj-'));
  g(d, 'init', '-q');
  fs.writeFileSync(path.join(d, 'a.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(d, '.gitignore'), 'node_modules/\n');
  g(d, 'add', '-A'); g(d, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(d, 'a.js'), 'module.exports = 2; // uncommitted\n');
  fs.writeFileSync(path.join(d, 'new.txt'), 'untracked\n');
  fs.mkdirSync(path.join(d, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(d, 'node_modules', 'dep', 'index.js'), 'x');
  return d;
}

(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-agent-work-'));

  console.log('\nsandbox');
  const repo = makeRepo();
  const userStatus = g(repo, 'status', '--porcelain');
  let base; let wt;
  await t('snapshot includes uncommitted + untracked, leaves the checkout alone', async () => {
    base = await SB.prepareBase(repo, path.join(work, 'b1'));
    assert(base.kind === 'git', 'kind');
    wt = await SB.addWorktree(base, path.join(work, 'b1', 'wt'));
    assert(fs.readFileSync(path.join(wt.dir, 'a.js'), 'utf8').includes('uncommitted'), 'uncommitted content');
    assert(fs.existsSync(path.join(wt.dir, 'new.txt')), 'untracked file');
    assert(g(repo, 'status', '--porcelain') === userStatus, 'user status changed');
    assert(fs.existsSync(path.join(wt.dir, 'node_modules', 'dep', 'index.js')), 'node_modules linked');
    return base.base.slice(0, 10);
  });
  await t('changes / diff / apply / conflict / revert', async () => {
    fs.writeFileSync(path.join(wt.dir, 'a.js'), 'module.exports = 3;\n');
    fs.writeFileSync(path.join(wt.dir, 'b.js'), 'new file\n');
    fs.writeFileSync(path.join(wt.dir, 'node_modules', 'dep', 'extra.js'), 'y'); // must not be proposed
    fs.unlinkSync(path.join(wt.dir, 'new.txt'));
    const ch = await SB.changes(wt.dir);
    const m = Object.fromEntries(ch.map((c) => [c.path, c.status]));
    assert(m['a.js'] === 'M' && m['b.js'] === 'A' && m['new.txt'] === 'D' && ch.length === 3, JSON.stringify(ch));
    assert((await SB.fileDiff(wt.dir, 'a.js')).includes('+module.exports = 3;'), 'diff');
    const r1 = await SB.applyFile(base, wt.dir, 'b.js', 'HEAD');
    assert(r1.applied === 'written' && fs.readFileSync(path.join(repo, 'b.js'), 'utf8') === 'new file\n', 'apply new');
    fs.writeFileSync(path.join(repo, 'a.js'), 'user edited meanwhile\n');
    const r2 = await SB.applyFile(base, wt.dir, 'a.js', 'HEAD');
    assert(r2.conflict, 'conflict detected');
    assert(fs.readFileSync(path.join(repo, 'a.js'), 'utf8') === 'user edited meanwhile\n', 'not overwritten');
    const r3 = await SB.applyFile(base, wt.dir, 'new.txt', 'HEAD');
    assert(r3.applied === 'deleted' && !fs.existsSync(path.join(repo, 'new.txt')), 'delete');
    await SB.commitPaths(wt.dir, ['b.js', 'new.txt'], 'accepted');
    await SB.revertFile(wt.dir, 'a.js');
    assert(!(await SB.changes(wt.dir)).length, 'clean after accept+revert');
    return 'ok';
  });
  await t('path traversal is refused', async () => {
    try { await SB.applyFile(base, wt.dir, '../evil.txt', 'HEAD'); } catch (e) { return e.message; }
    throw new Error('accepted');
  });
  await t('remove worktree keeps the real node_modules', async () => {
    await SB.removeWorktree(base, wt.dir);
    assert(!fs.existsSync(wt.dir), 'dir removed');
    assert(fs.existsSync(path.join(repo, 'node_modules', 'dep', 'index.js')), 'real node_modules intact');
    return 'ok';
  });
  await t('non-git folder gets a private mirror', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-agent-plain-'));
    fs.writeFileSync(path.join(d, 'x.py'), 'print(1)\n');
    const b = await SB.prepareBase(d, path.join(work, 'b2'));
    const w = await SB.addWorktree(b, path.join(work, 'b2', 'wt'));
    fs.writeFileSync(path.join(w.dir, 'x.py'), 'print(2)\n');
    const r = await SB.applyFile(b, w.dir, 'x.py', 'HEAD');
    assert(r.applied && fs.readFileSync(path.join(d, 'x.py'), 'utf8') === 'print(2)\n', 'applied');
    assert(!fs.existsSync(path.join(d, '.git')), 'project not turned into a repo');
    return b.kind;
  });

  console.log('\ntools');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-agent-ws-'));
  fs.writeFileSync(path.join(ws, 'm.js'), 'const a = 1;\nconst b = 2;\n');
  const ctx = (extra) => ({ root: ws, commands: 'off', approve: async () => false, ...extra });
  await t('read / list / search', async () => {
    const r = await tools.execute('read_file', { path: 'm.js' }, ctx());
    assert(r.ok && r.content.includes('    2  const b = 2;'), r.content);
    assert((await tools.execute('list_dir', {}, ctx())).content.includes('m.js'), 'list');
    const s = await tools.execute('search', { pattern: 'const b' }, ctx());
    assert(s.ok && /m\.js:2/.test(s.content), s.content);
    return 'ok';
  });
  await t('edit requires a unique match', async () => {
    const amb = await tools.execute('edit_file', { path: 'm.js', old_string: 'const', new_string: 'let' }, ctx());
    assert(!amb.ok && /2 times/.test(amb.content), amb.content);
    const ok = await tools.execute('edit_file', { path: 'm.js', old_string: 'const b', new_string: 'let b' }, ctx());
    assert(ok.ok && fs.readFileSync(path.join(ws, 'm.js'), 'utf8').includes('let b = 2'), 'edited');
    return 'ok';
  });
  await t('escaping paths and bad input are rejected', async () => {
    const a = await tools.execute('write_file', { path: '../x.txt', content: 'x' }, ctx());
    const b = await tools.execute('write_file', { path: 'y.txt' }, ctx());
    assert(!a.ok && /outside/.test(a.content) && !b.ok && /missing/.test(b.content), a.content + ' / ' + b.content);
    return 'ok';
  });
  await t('commands: off hides the tool, ask consults the user', async () => {
    assert(!tools.toolset({ commands: 'off' }).some((d) => d.name === 'run_command'), 'hidden');
    assert(!tools.toolset({ commands: 'on', readOnly: true }).some((d) => !d.readOnly), 'read-only set');
    const denied = await tools.execute('run_command', { command: 'echo hi' }, ctx({ commands: 'ask', approve: async () => false }));
    const ran = await tools.execute('run_command', { command: 'echo PHANTOM_OK' }, ctx({ commands: 'ask', approve: async () => true }));
    assert(!denied.ok && ran.ok && ran.content.includes('PHANTOM_OK'), ran.content);
    return 'ok';
  });

  console.log('\nparsers');
  await t('claude stream-json', async () => {
    const st = { resume: null, final: '', error: null }; const ev = [];
    for (const j of [
      { type: 'system', subtype: 'init', session_id: 'S1' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'a.js' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
      { type: 'result', subtype: 'success', result: 'Done.', session_id: 'S1' }
    ]) P.parseLine('claude', j, st, (e) => ev.push(e));
    assert(st.resume === 'S1' && st.final === 'Done.' && ev.some((e) => e.kind === 'tool' && e.detail === 'a.js'), JSON.stringify(ev));
    return ev.map((e) => e.kind).join(',');
  });
  await t('codex jsonl', async () => {
    const st = { resume: null, final: '', error: null }; const ev = [];
    for (const j of [
      { type: 'thread.started', thread_id: 'T1' },
      { type: 'item.started', item: { type: 'command_execution', command: 'ls' } },
      { type: 'item.completed', item: { type: 'command_execution', command: 'ls', exit_code: 0 } },
      { type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'a.js', kind: 'update' }] } },
      { type: 'item.completed', item: { type: 'agent_message', text: 'All set' } }
    ]) P.parseLine('codex', j, st, (e) => ev.push(e));
    assert(st.resume === 'T1' && st.final === 'All set' && ev.length === 4, JSON.stringify(ev));
    return 'ok';
  });
  await t('copilot jsonl', async () => {
    const st = { resume: null, final: '', error: null }; const ev = [];
    for (const j of [
      { type: 'session.start', data: { sessionId: 'C1' } },
      { type: 'tool.execution_start', data: { toolName: 'apply_patch', arguments: '*** Begin Patch\n*** Add File: hello.txt' } },
      { type: 'tool.execution_complete', data: { success: true, result: { content: 'Added 1 file' } } },
      { type: 'assistant.message', data: { content: 'DONE' } },
      { type: 'result', sessionId: 'C1', exitCode: 0 }
    ]) P.parseLine('copilot', j, st, (e) => ev.push(e));
    assert(st.resume === 'C1' && st.final === 'DONE' && !st.error, JSON.stringify(st));
    return 'ok';
  });
  await t('copilot args never pass through a shell', async () => {
    const a = P.cliArgs('copilot', { prompt: 'say "hi" & del *', commands: 'off' });
    assert(a.args[1] === 'say "hi" & del *' && a.args.includes('--deny-tool'), JSON.stringify(a.args));
    return 'ok';
  });
  await t('extractJson + normalizePlan', async () => {
    const j = extractJson('Sure!\n```json\n{"summary":"s","tasks":[{"id":"t1","title":"A","worker":"nobody","dependsOn":["t9"]},{"id":"t1","title":"B"}]}\n```');
    const p = normalizePlan(j, [{ name: 'w1' }, { name: 'w2' }]);
    assert(p.tasks[0].worker === 'w1' && p.tasks[1].id === 't1x' && !p.tasks[0].dependsOn.length, JSON.stringify(p));
    assert(extractJson('text {"approved": false, "feedback": "fix {x}"} trailing').approved === false, 'bare json');
    return 'ok';
  });

  // ───── services with a scripted model ─────
  const { createCore } = require('../main/registry');
  const events = [];
  const core = createCore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-agent-data-')), emit: (ch, p) => events.push([ch, p]) });
  const call = (ch, ...a) => core.handlers.get(ch)(...a);
  const real = P.runAgent;
  let reviews = 0;
  P.runAgent = async (o) => {
    const p = o.prompt;
    if (/ORCHESTRATOR of a team/.test(p)) return { ok: true, text: '```json\n' + JSON.stringify({ summary: 'two files', tasks: [{ id: 'a', title: 'make alpha', worker: 'w1', instructions: 'create alpha.txt' }, { id: 'b', title: 'make beta', worker: 'w2', instructions: 'create beta.txt' }] }) + '\n```' };
    if (/ORCHESTRATOR reviewing/.test(p)) {
      reviews++;
      const first = /make beta/.test(p) && !/beta v2/.test(p);
      return { ok: true, text: JSON.stringify(first ? { approved: false, feedback: 'write v2' } : { approved: true, feedback: 'good' }) };
    }
    if (/YOUR TASK: make alpha/.test(p)) { fs.writeFileSync(path.join(o.cwd, 'alpha.txt'), 'alpha\n'); return { ok: true, text: 'made alpha', resume: 'r1' }; }
    if (/YOUR TASK: make beta/.test(p)) { fs.writeFileSync(path.join(o.cwd, 'beta.txt'), 'beta\n'); return { ok: true, text: 'made beta', resume: 'r2' }; }
    if (/asked for changes/.test(p)) { fs.writeFileSync(path.join(o.cwd, 'beta.txt'), 'beta v2\n'); return { ok: true, text: 'beta v2', resume: o.resume }; }
    if (/^solo:/.test(p)) { fs.writeFileSync(path.join(o.cwd, 'solo.txt'), 'from agent\n'); o.onEvent({ kind: 'text', text: 'wrote solo.txt' }); return { ok: true, text: 'ok', resume: 'sess' }; }
    return { ok: false, error: 'unexpected prompt: ' + p.slice(0, 80) };
  };

  console.log('\nsolo agent (review mode)');
  const proj = makeRepo();
  await t('agent edits land in the sandbox, then apply on accept', async () => {
    const s = await call('agent:open', { root: proj, provider: 'copilot', mode: 'review' });
    await call('agent:send', s.sid, 'solo: write a file');
    for (let i = 0; i < 100 && !events.some(([c, p]) => c === 'agent:event' && p.ev.kind === 'done'); i++) await sleep(50);
    assert(!fs.existsSync(path.join(proj, 'solo.txt')), 'project untouched before accept');
    const ch = await call('agent:changes', s.sid);
    assert(ch.length === 1 && ch[0].path === 'solo.txt' && ch[0].status === 'A', JSON.stringify(ch));
    const r = await call('agent:accept', s.sid, ['solo.txt']);
    assert(r[0].applied && fs.readFileSync(path.join(proj, 'solo.txt'), 'utf8') === 'from agent\n', JSON.stringify(r));
    assert(!(await call('agent:changes', s.sid)).length, 'no pending after accept');
    assert((await call('agent:info', s.sid)).resumable, 'resume kept');
    await call('agent:close', s.sid);
    return 'ok';
  });

  console.log('\norchestra');
  await t('plan → approve → work → review round → merge → apply', async () => {
    const r0 = await call('orch:start', { root: proj, goal: 'add two files', orchestrator: { provider: 'copilot' }, workers: [{ name: 'w1', provider: 'copilot' }, { name: 'w2', provider: 'copilot' }], maxRounds: 2 });
    let r;
    for (let i = 0; i < 200; i++) { r = await call('orch:get', r0.id); if (r.phase === 'plan' || r.phase === 'failed') break; await sleep(50); }
    assert(r.phase === 'plan' && r.plan.tasks.length === 2, r.phase + ' ' + r.error);
    await call('orch:approve', r0.id);
    for (let i = 0; i < 400; i++) { r = await call('orch:get', r0.id); if (['final', 'failed', 'done'].includes(r.phase)) break; await sleep(50); }
    assert(r.phase === 'final', r.phase + ' ' + r.error + ' ' + JSON.stringify(r.tasks));
    assert(r.tasks.every((x) => x.status === 'merged'), JSON.stringify(r.tasks));
    assert(r.tasks.find((x) => x.id === 'b').round === 2 && reviews === 3, 'beta revised once');
    const paths = r.files.map((f) => f.path).sort();
    assert(JSON.stringify(paths) === '["alpha.txt","beta.txt"]', JSON.stringify(r.files));
    assert(!fs.existsSync(path.join(proj, 'alpha.txt')), 'not applied before accept');
    assert((await call('orch:diff', r0.id, 'beta.txt')).includes('+beta v2'), 'final diff');
    await call('orch:accept', r0.id, paths);
    r = await call('orch:get', r0.id);
    assert(r.phase === 'done' && fs.readFileSync(path.join(proj, 'beta.txt'), 'utf8').replace(/\r\n/g, '\n') === 'beta v2\n', r.phase);
    const branches = g(proj, 'branch', '--list', 'elysius/*');
    assert(branches.includes('elysius/orch-'), 'task branches exist until discarded');
    await call('orch:discard', r0.id);
    assert(!g(proj, 'branch', '--list', 'elysius/*').trim(), 'branches cleaned up');
    assert(g(proj, 'worktree', 'list').trim().split('\n').length === 1, 'worktrees cleaned up');
    return `${r.tasks.length} tasks, ${reviews} reviews`;
  });
  P.runAgent = real;

  if (process.env.PHANTOM_LIVE_COPILOT) {
    console.log('\nlive: GitHub Copilot CLI');
    await t('one real turn writes a file', async () => {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'phantom-agent-live-'));
      const ev = [];
      const r = await P.runAgent({ provider: 'copilot', cwd: d, prompt: 'Create a file named ok.txt containing exactly the text OK. Then reply with the single word DONE.', onEvent: (e) => ev.push(e) });
      assert(r.ok && fs.existsSync(path.join(d, 'ok.txt')), JSON.stringify(r) + JSON.stringify(ev.slice(-5)));
      return `resume=${r.resume} text=${r.text}`;
    });
  }

  await core.shutdown();
  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})();
