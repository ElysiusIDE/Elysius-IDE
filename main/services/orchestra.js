'use strict';
// Orchestrated agent teams. One orchestrator agent plans the work, hands each task to a worker
// agent, reviews every result (sending it back with feedback when it falls short), and merges the
// approved work. Each task runs in its own git worktree and branch, so parallel workers never touch
// each other's files or the user's checkout. The integrated result comes back as proposed changes
// (or is applied automatically in auto mode).
//
// phases: planning → plan (waiting for the user) → running → final (changes ready) → done
//         or failed / cancelled at any point.
const fs = require('fs');
const path = require('path');
const { abs } = require('../util');
const P = require('../agents/providers');
const SB = require('../agents/sandbox');
const makeAccounts = require('../agents/accounts');
const { watchTree } = require('../agents/watcher');

const TASK_LIMIT = 12;

/** Pull the last JSON object out of an agent's reply (```json fences or bare). */
function extractJson(text) {
  if (!text) return null;
  const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  for (const c of fences.reverse()) { try { return JSON.parse(c); } catch { /* next */ } }
  for (let start = text.lastIndexOf('{'); start >= 0; start = text.lastIndexOf('{', start - 1)) {
    let depth = 0; let inStr = false; let esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true; else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) { try { const v = JSON.parse(text.slice(start, i + 1)); if (v && typeof v === 'object') return v; } catch { /* keep looking */ } break; }
    }
    if (start === 0) break;
  }
  return null;
}

function normalizePlan(raw, workers) {
  if (!raw || !Array.isArray(raw.tasks) || !raw.tasks.length) throw new Error('The orchestrator did not return a plan with tasks');
  const names = workers.map((w) => w.name);
  const tasks = raw.tasks.slice(0, TASK_LIMIT).map((t, i) => ({
    id: String(t.id || `t${i + 1}`).replace(/[^\w-]/g, '').slice(0, 20) || `t${i + 1}`,
    title: String(t.title || `Task ${i + 1}`).slice(0, 140),
    instructions: String(t.instructions || t.description || t.title || '').slice(0, 8000),
    worker: names.includes(t.worker) ? t.worker : names[i % names.length],
    dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.map(String) : []
  }));
  const seen = new Set();
  for (const t of tasks) { while (seen.has(t.id)) t.id += 'x'; seen.add(t.id); }
  for (const t of tasks) t.dependsOn = t.dependsOn.filter((d) => seen.has(d) && d !== t.id);
  return { summary: String(raw.summary || '').slice(0, 4000), tasks };
}

module.exports = (core) => {
  const accounts = core.agentAccounts || (core.agentAccounts = makeAccounts(core));
  const runs = new Map();
  const workRoot = path.join(core.dataDir, 'agents', 'orchestra');
  let next = 1;
  try { fs.rmSync(workRoot, { recursive: true, force: true }); } catch { /* in use */ }
  core.onShutdown(async () => { for (const r of runs.values()) { r.ctrl.abort(); await cleanup(r).catch(() => {}); } });

  const get = (id) => { const r = runs.get(id); if (!r) throw new Error('Run not found'); return r; };
  const view = (r) => ({
    id: r.id, root: r.root, goal: r.goal, phase: r.phase, error: r.error, mode: r.mode, maxRounds: r.maxRounds,
    orchestrator: r.orchestrator, workers: r.workers, plan: r.plan, summary: r.summary, kind: r.base ? r.base.kind : null,
    tasks: r.tasks.map((t) => ({ id: t.id, title: t.title, worker: t.worker, dependsOn: t.dependsOn, status: t.status, round: t.round, feedback: t.feedback, branch: t.branch, note: t.note })),
    files: r.files, started: r.started, finished: r.finished
  });
  const update = (r) => core.emit('orch:update', view(r));
  const log = (r, taskId, ev) => core.emit('orch:log', { id: r.id, taskId, ev: { ts: Date.now(), ...ev } });

  async function agent(r, who, { cwd, prompt, resume, readOnly, taskId, label, json }) {
    const tag = who.name === 'orchestrator' ? 'ORCHESTRATOR' : `${taskId ? taskId + ' · ' : ''}${who.name}`.toUpperCase();
    const cfg = P.isApi(who.provider) ? await accounts.config(who.provider) : {};
    log(r, taskId, { kind: 'status', text: `${label || who.name} · ${P.CLI[who.provider] ? P.CLI[who.provider].label : P.API[who.provider].label}${who.model ? ' · ' + who.model : ''}` });
    const res = await P.runAgent({
      provider: who.provider, model: who.model || cfg.model || '', key: cfg.key, baseURL: cfg.baseURL,
      cwd, prompt, resume, readOnly, commands: readOnly ? 'off' : r.commands, signal: r.ctrl.signal,
      onEvent: (ev) => {
        if (ev.kind === 'text_delta') return;
        if (json && ev.kind === 'text' && extractJson(ev.text)) return; // the plan / verdict is shown on its own
        log(r, taskId, { ...ev, who: tag });
      }
    });
    if (res.error && !res.aborted) log(r, taskId, { kind: 'error', text: res.error });
    if (r.ctrl.signal.aborted) throw new Error('cancelled');
    return res;
  }

  const team = (r) => r.workers.map((w) => `- ${w.name} (${P.CLI[w.provider] ? P.CLI[w.provider].label : P.API[w.provider].label}${w.model ? ', ' + w.model : ''})${w.role ? ': ' + w.role : ''}`).join('\n');

  // ── phase 1: plan ──
  async function plan(r) {
    r.phase = 'planning'; update(r);
    const prompt = [
      'You are the ORCHESTRATOR of a team of AI coding agents working on the project in the current directory.',
      `GOAL from the user:\n${r.goal}`,
      `YOUR TEAM:\n${team(r)}`,
      'First study the codebase (read-only: do NOT modify any files). Then split the goal into a small number of concrete tasks (1 to 6 usually) and assign each to a team member.',
      'Rules: tasks should touch different files where possible so they can run in parallel; use "dependsOn" only when a task truly needs another task\'s result; give each task self-contained instructions (the worker sees only its own task and the goal), naming files, functions and acceptance criteria.',
      'Reply with ONLY this JSON in a ```json fenced block:',
      '{"summary": "one paragraph plan overview", "tasks": [{"id": "t1", "title": "short title", "worker": "<team member name>", "instructions": "detailed instructions", "dependsOn": []}]}'
    ].join('\n\n');
    const res = await agent(r, { ...r.orchestrator, name: 'orchestrator' }, { cwd: r.integ.cwd, prompt, readOnly: true, taskId: null, label: 'orchestrator: planning', json: true });
    await SB.resetWorktree(r.base, r.integ.dir, r.base.base); // in case a CLI ignored "read-only"
    if (!res.ok && !res.text) throw new Error(res.error || 'planning failed');
    r.plan = normalizePlan(extractJson(res.text), r.workers);
    r.phase = 'plan'; update(r);
    log(r, null, { kind: 'status', text: `plan ready: ${r.plan.tasks.length} task(s) — waiting for your approval` });
  }

  // ── phase 2: execute, review, merge ──
  let mergeChain = Promise.resolve();
  const serialized = (fn) => { const p = mergeChain.then(fn, fn); mergeChain = p.catch(() => {}); return p; };

  async function runTask(r, t) {
    const worker = r.workers.find((w) => w.name === t.worker) || r.workers[0];
    const from = await SB.head(r.integ.dir);
    t.from = from;
    t.branch = `elysius/orch-${r.id}-${r.stamp}/${t.id}`;
    const wt = await SB.addWorktree(r.base, path.join(r.work, 'tasks', t.id), { from, branch: t.branch });
    t.dir = wt.dir;
    t.status = 'working'; t.round = 1; update(r);
    let resume = null;
    let prompt = [
      `You are ${worker.name}, a member of a team of coding agents. An orchestrator assigned you one task; it will review your work.`,
      `OVERALL GOAL (for context — do only your task):\n${r.goal}`,
      `YOUR TASK: ${t.title}\n${t.instructions}`,
      'Make the changes directly in the files of the current directory. Do not commit. Stay inside your task\'s scope. When you are done, reply with a short summary of what you changed.'
    ].join('\n\n');
    for (;;) {
      const stopWatch = watchTree(wt.cwd, (rel, exists) => log(r, t.id, { kind: 'file', root: wt.cwd, rel, exists, who: `${t.id} · ${worker.name}`.toUpperCase() }));
      let res;
      try { res = await agent(r, worker, { cwd: wt.cwd, prompt, resume, taskId: t.id, label: `${worker.name}: ${t.title} (round ${t.round})` }); }
      finally { stopWatch(); }
      if (res.resume) resume = res.resume;
      await SB.commitAll(wt.dir, `${t.title} (round ${t.round})`);
      const diff = await SB.rangeDiff(wt.dir, from, 'HEAD');
      t.status = 'review'; update(r);
      let verdict;
      if (!diff.trim()) verdict = { approved: false, feedback: 'No files were changed. Make the changes in the working directory.' };
      else {
        const rv = await agent(r, { ...r.orchestrator, name: 'orchestrator' }, {
          cwd: wt.cwd, readOnly: true, json: true, taskId: t.id, label: `orchestrator: reviewing ${t.id}`,
          prompt: [
            'You are the ORCHESTRATOR reviewing a team member\'s work. You may read files in the current directory to check it, but do NOT modify anything.',
            `OVERALL GOAL:\n${r.goal}`, `TASK given to ${worker.name}: ${t.title}\n${t.instructions}`,
            `${worker.name} said:\n${res.text || '(no summary)'}`,
            `THEIR CHANGES:\n\`\`\`diff\n${diff}\n\`\`\``,
            'Approve if the task is complete and correct, with no obvious bugs and no unrelated changes. Otherwise explain precisely what to fix.',
            'Reply with ONLY this JSON in a ```json fenced block: {"approved": true|false, "feedback": "what is good / what must change"}'
          ].join('\n\n')
        });
        const j = extractJson(rv.text);
        verdict = j && typeof j.approved === 'boolean' ? { approved: j.approved, feedback: String(j.feedback || '') } : { approved: false, feedback: 'Review failed: ' + (rv.error || 'no verdict returned') };
      }
      t.feedback = verdict.feedback;
      log(r, t.id, { kind: verdict.approved ? 'review_ok' : 'review_fix', text: verdict.feedback || (verdict.approved ? 'approved' : 'changes requested') });
      if (verdict.approved) break;
      if (t.round >= r.maxRounds) { t.status = 'rejected'; t.note = `not approved after ${t.round} round(s)`; update(r); return; }
      t.round++; t.status = 'revising'; update(r);
      prompt = `The orchestrator reviewed your work and asked for changes:\n\n${verdict.feedback}\n\nFix this in the files of the current directory (your previous changes are already there). Reply with a short summary.`;
      if (!P.isCli(worker.provider) || !resume) prompt = `YOUR TASK: ${t.title}\n${t.instructions}\n\n${prompt}`;
    }
    t.status = 'merging'; update(r);
    await serialized(() => merge(r, t));
  }

  async function merge(r, t) {
    const m = await SB.git(r.integ.dir, ['merge', '--no-ff', '--no-edit', '-m', `merge ${t.id}: ${t.title}`, t.branch], { allowFail: true });
    if (m.code !== 0) {
      const conflicted = (await SB.git(r.integ.dir, ['diff', '--name-only', '--diff-filter=U'], { allowFail: true })).stdout.split('\n').filter(Boolean);
      if (!conflicted.length) { t.status = 'failed'; t.note = (m.stderr || m.stdout).trim().slice(0, 300); await SB.git(r.integ.dir, ['merge', '--abort'], { allowFail: true }); update(r); return; }
      log(r, t.id, { kind: 'status', text: `merge conflict in ${conflicted.join(', ')} — orchestrator is resolving it` });
      await agent(r, { ...r.orchestrator, name: 'orchestrator' }, {
        cwd: r.integ.cwd, taskId: t.id, label: `orchestrator: resolving conflicts for ${t.id}`,
        prompt: `Merging task "${t.title}" produced git conflicts in: ${conflicted.join(', ')} (paths relative to the repository root).\nEdit those files to resolve every conflict (remove all <<<<<<< ======= >>>>>>> markers), keeping the intent of both sides. Goal for context: ${r.goal}\nDo not run git commands. Reply with a one-line summary.`
      });
      const still = [];
      for (const f of conflicted) { try { if (/^(<{7}|>{7})( |$)/m.test(fs.readFileSync(path.join(r.integ.dir, f), 'utf8'))) still.push(f); } catch { /* deleted */ } }
      if (still.length) { await SB.git(r.integ.dir, ['merge', '--abort'], { allowFail: true }); t.status = 'conflict'; t.note = 'unresolved conflicts in ' + still.join(', '); update(r); return; }
      await SB.stageAll(r.integ.dir);
      await SB.git(r.integ.dir, ['commit', '-q', '--no-verify', '--no-edit']);
    }
    t.status = 'merged'; update(r);
  }

  async function execute(r) {
    r.phase = 'running'; update(r);
    const byId = new Map(r.tasks.map((t) => [t.id, t]));
    const busy = new Set(); // worker names
    const running = new Map(); // id -> promise
    const settled = (t) => ['merged', 'rejected', 'failed', 'conflict', 'skipped'].includes(t.status);
    for (;;) {
      for (const t of r.tasks) {
        if (t.status !== 'queued') continue;
        const deps = t.dependsOn.map((d) => byId.get(d));
        if (deps.some((d) => d && settled(d) && d.status !== 'merged')) { t.status = 'skipped'; t.note = 'a task it depends on was not merged'; update(r); continue; }
        if (deps.some((d) => d && !settled(d)) || busy.has(t.worker)) continue;
        busy.add(t.worker);
        running.set(t.id, runTask(r, t).catch((e) => { if (!r.ctrl.signal.aborted) { t.status = 'failed'; t.note = e.message; log(r, t.id, { kind: 'error', text: e.message }); update(r); } })
          .finally(() => { busy.delete(t.worker); running.delete(t.id); }));
      }
      if (!running.size) {
        for (const t of r.tasks) if (t.status === 'queued') { t.status = 'skipped'; t.note = 'circular dependency'; }
        break;
      }
      await Promise.race(running.values());
      if (r.ctrl.signal.aborted) { await Promise.allSettled(running.values()); throw new Error('cancelled'); }
    }
    const merged = r.tasks.filter((t) => t.status === 'merged');
    if (!merged.length) throw new Error('No task was approved and merged — nothing to apply');
    r.files = (await SB.changes(r.integ.dir, r.base.base)).map((f) => ({ ...f, abs: path.join(r.base.applyRoot, f.path), state: 'pending' }));
    r.summary = r.tasks.map((t) => `${t.status === 'merged' ? '✓' : '✗'} ${t.id} ${t.title} — ${t.status}${t.note ? ` (${t.note})` : ''}`).join('\n');
    r.phase = 'final'; update(r);
    if (r.mode === 'auto') {
      await accept(r, r.files.map((f) => f.path), false);
      if (r.files.every((f) => f.state !== 'pending')) finish(r);
    }
  }

  function finish(r) { r.phase = 'done'; r.finished = Date.now(); update(r); core.event('AGENT', `orchestra run ${r.id} finished`); }

  async function accept(r, paths, force) {
    const out = [];
    for (const p of paths) {
      const f = r.files.find((x) => x.path === p);
      if (!f || f.state === 'applied' || f.state === 'rejected') continue;
      const res = await SB.applyFile(r.base, r.integ.dir, p, r.base.base, { force }).catch((e) => ({ path: p, error: e.message }));
      f.state = res.applied ? 'applied' : res.conflict ? 'conflict' : 'error';
      out.push(res);
    }
    update(r);
    return out;
  }

  async function cleanup(r) {
    for (const t of r.tasks) if (t.dir) await SB.removeWorktree(r.base, t.dir).catch(() => {});
    if (r.integ) await SB.removeWorktree(r.base, r.integ.dir).catch(() => {});
    if (r.base) {
      for (const t of r.tasks) if (t.branch) await SB.git(r.base.repo, ['branch', '-D', t.branch], { allowFail: true });
      if (r.integBranch) await SB.git(r.base.repo, ['branch', '-D', r.integBranch], { allowFail: true });
    }
    await fs.promises.rm(r.work, { recursive: true, force: true }).catch(() => {});
  }

  function fail(r, e) {
    if (r.ctrl.signal.aborted) { r.phase = 'cancelled'; }
    else { r.phase = 'failed'; r.error = e.message; log(r, null, { kind: 'error', text: e.message }); }
    r.finished = Date.now();
    update(r);
  }

  function checkAgent(a, what) {
    if (!a || !P.PROVIDERS.includes(a.provider)) throw new Error(`Pick a provider for ${what}`);
    if (a.model !== undefined && typeof a.model !== 'string') throw new Error('Bad model');
  }

  return {
    'orch:start': async (cfg = {}) => {
      const root = abs(cfg.root);
      if (typeof cfg.goal !== 'string' || !cfg.goal.trim()) throw new Error('Describe the goal first');
      checkAgent(cfg.orchestrator, 'the orchestrator');
      const workers = (cfg.workers || []).slice(0, 6).map((w, i) => ({ name: String(w.name || `worker-${i + 1}`).replace(/[^\w .-]/g, '').trim().slice(0, 30) || `worker-${i + 1}`, provider: w.provider, model: String(w.model || ''), role: String(w.role || '').slice(0, 200) }));
      if (!workers.length) throw new Error('Add at least one worker agent');
      workers.forEach((w) => checkAgent(w, w.name));
      const names = new Set();
      for (const w of workers) { while (names.has(w.name)) w.name += '-2'; names.add(w.name); }
      const id = next++;
      const r = {
        id, root, goal: cfg.goal.trim(), orchestrator: { provider: cfg.orchestrator.provider, model: String(cfg.orchestrator.model || '') }, workers,
        maxRounds: Math.max(1, Math.min(5, Number(cfg.maxRounds) || 2)), mode: cfg.mode === 'auto' ? 'auto' : 'review',
        commands: ['off', 'on'].includes(cfg.commands) ? cfg.commands : 'off', autoApprove: !!cfg.autoApprove,
        phase: 'starting', error: null, plan: null, tasks: [], files: [], summary: '', started: Date.now(), finished: null,
        ctrl: new AbortController(), work: path.join(workRoot, String(id)), stamp: Date.now().toString(36)
      };
      runs.set(id, r);
      (async () => {
        try {
          log(r, null, { kind: 'status', text: 'snapshotting the project…' });
          r.base = await SB.prepareBase(root, r.work);
          r.integBranch = `elysius/orch-${id}-${r.stamp}/integration`;
          r.integ = await SB.addWorktree(r.base, path.join(r.work, 'integration'), { branch: r.integBranch });
          await plan(r);
          if (r.autoApprove) { r.tasks = r.plan.tasks.map((t) => ({ ...t, status: 'queued', round: 0 })); await execute(r); }
        } catch (e) { fail(r, e); }
      })();
      return view(r);
    },
    'orch:approve': async (id, editedPlan) => {
      const r = get(id);
      if (r.phase !== 'plan') throw new Error('No plan is waiting for approval');
      if (editedPlan) r.plan = normalizePlan(editedPlan, r.workers);
      r.tasks = r.plan.tasks.map((t) => ({ ...t, status: 'queued', round: 0 }));
      execute(r).catch((e) => fail(r, e));
      return view(r);
    },
    'orch:get': async (id) => view(get(id)),
    'orch:list': async () => [...runs.values()].map(view),
    'orch:cancel': async (id) => { const r = get(id); r.ctrl.abort(); if (r.phase === 'plan' || r.phase === 'final') { r.phase = 'cancelled'; update(r); } return true; },
    'orch:diff': async (id, p) => {
      const r = get(id);
      if (!r.integ || !r.files.some((f) => f.path === p)) throw new Error('No such change');
      return SB.git(r.integ.dir, ['diff', '--no-ext-diff', r.base.base, 'HEAD', '--', p]).then((x) => x.stdout);
    },
    'orch:taskDiff': async (id, taskId) => {
      const r = get(id);
      const t = r.tasks.find((x) => x.id === taskId);
      if (!t || !t.from) return '';
      return SB.rangeDiff(r.base.repo, t.from, t.branch, 400000);
    },
    'orch:accept': async (id, paths, force = false) => {
      const r = get(id);
      if (r.phase !== 'final') throw new Error('Changes are not ready');
      const out = await accept(r, paths || [], !!force);
      if (r.files.every((f) => f.state === 'applied' || f.state === 'rejected')) finish(r);
      return out;
    },
    'orch:reject': async (id, paths) => {
      const r = get(id);
      if (r.phase !== 'final') throw new Error('Changes are not ready');
      for (const f of r.files) if ((paths || []).includes(f.path) && f.state !== 'applied') f.state = 'rejected';
      if (r.files.every((f) => f.state === 'applied' || f.state === 'rejected')) finish(r); else update(r);
      return true;
    },
    'orch:discard': async (id) => {
      const r = runs.get(id);
      if (!r) return true;
      r.ctrl.abort();
      runs.delete(id);
      await cleanup(r);
      return true;
    }
  };
};

module.exports.extractJson = extractJson;
module.exports.normalizePlan = normalizePlan;
