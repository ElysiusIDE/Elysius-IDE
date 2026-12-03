// Agent team: an orchestrator agent plans the goal, assigns tasks to worker agents (each in its own
// git worktree), reviews every result and sends it back until it is right, then merges the work.
// You approve the plan, watch the board, and accept the integrated changes.
import { h, dur } from '../core/dom.js';
import { call, on } from '../core/api.js';
import { project } from '../core/project.js';
import { fail, toast, confirm } from '../core/ui.js';
import { loadProviders, providerSelect, providerInfo, defaultProvider, modelPlaceholder, accountsPanel, transcript, changesPanel } from '../core/agentui.js';
import { renderDiff } from './git.js';
import { liveFor, liveOpen } from './agentlive.js';

const PHASE = {
  starting: ['starting', 'c-cyan'], planning: ['planning', 'c-cyan'], plan: ['plan ready', 'c-amber'], running: ['running', 'c-cyan'],
  final: ['changes ready', 'c-acc'], done: ['done', 'c-acc'], failed: ['failed', 'c-red'], cancelled: ['cancelled', 'c-mute']
};
const TASK = {
  queued: 'c-mute', working: 'c-cyan', review: 'c-violet', revising: 'c-amber', merging: 'c-cyan', merged: 'c-acc',
  rejected: 'c-red', failed: 'c-red', conflict: 'c-red', skipped: 'c-mute'
};

export default {
  id: 'orchestra', title: 'Agent Team', icon: 'orchestra', desc: 'Orchestrator + worker agents that review each other', size: [980, 680], min: [520, 360],
  async create(win, state) {
    await loadProviders().catch(() => {});
    const dp = defaultProvider();
    const cfg = {
      goal: state.goal || '', orchestrator: state.orchestrator || { provider: dp, model: '' },
      workers: state.workers && state.workers.length ? state.workers : [{ name: 'builder', provider: dp, model: '', role: '' }, { name: 'tester', provider: dp, model: '', role: 'tests and edge cases' }],
      maxRounds: state.maxRounds || 2, mode: state.mode || 'review', commands: state.commands || 'off', autoApprove: !!state.autoApprove
    };
    let run = null; let selTask = null; let logs = new Map(); // taskId|'all' -> events
    const offs = [];
    const disposers = [];
    const root = h('div.or-root.fill');
    win.body.append(root);

    // ───────── setup ─────────
    function agentRow(a, label, onRemove) {
      const sel = providerSelect(a.provider, (v) => { a.provider = v; a.model = ''; model.value = ''; model.placeholder = modelPlaceholder(v); win.save(); });
      disposers.push(sel.dispose);
      const model = h('input.inp', { value: a.model || '', placeholder: modelPlaceholder(a.provider), spellcheck: false, style: { width: '130px' } });
      model.addEventListener('input', () => { a.model = model.value.trim(); win.save(); });
      const cells = [sel, model];
      if (label === null) {
        const name = h('input.inp', { value: a.name, placeholder: 'name', spellcheck: false, style: { width: '96px' } });
        name.addEventListener('input', () => { a.name = name.value; win.save(); });
        const role = h('input.inp', { value: a.role || '', placeholder: 'specialty (optional) — e.g. frontend, tests, docs', spellcheck: false, style: { flex: 1, minWidth: '120px' } });
        role.addEventListener('input', () => { a.role = role.value; win.save(); });
        cells.unshift(name); cells.push(role, h('button.btn.ghost.icon', { title: 'Remove worker', on: { click: onRemove } }, '✗'));
      } else cells.unshift(h('span.or-lbl', label));
      return h('div.or-agent', cells);
    }
    function renderSetup() {
      disposers.splice(0).forEach((f) => f && f());
      root.innerHTML = '';
      const goal = h('textarea.inp.or-goal', { rows: 5, placeholder: 'What should the team build?  e.g. "Add dark-mode support to the settings page, with tests"', spellcheck: false }, cfg.goal);
      goal.addEventListener('input', () => { cfg.goal = goal.value; win.save(); });
      const workers = h('div.or-workers');
      const drawWorkers = () => { workers.innerHTML = ''; cfg.workers.forEach((w, i) => workers.append(agentRow(w, null, () => { if (cfg.workers.length > 1) { cfg.workers.splice(i, 1); drawWorkers(); win.save(); } }))); };
      drawWorkers();
      const rounds = h('select.inp', [1, 2, 3, 4, 5].map((n) => h('option', { value: n, selected: n === cfg.maxRounds }, `${n} review round${n > 1 ? 's' : ''}`)));
      rounds.addEventListener('change', () => { cfg.maxRounds = Number(rounds.value); win.save(); });
      const mode = h('select.inp', h('option', { value: 'review', selected: cfg.mode === 'review' }, 'I review the final changes'), h('option', { value: 'auto', selected: cfg.mode === 'auto' }, 'apply to the project automatically'));
      mode.addEventListener('change', () => { cfg.mode = mode.value; win.save(); });
      const cmds = h('select.inp', h('option', { value: 'off', selected: cfg.commands === 'off' }, 'workers may not run commands'), h('option', { value: 'on', selected: cfg.commands === 'on' }, 'workers may run commands (tests, builds)'));
      cmds.addEventListener('change', () => { cfg.commands = cmds.value; win.save(); });
      const autoA = h('input', { type: 'checkbox', checked: cfg.autoApprove });
      autoA.addEventListener('change', () => { cfg.autoApprove = autoA.checked; win.save(); });
      const accounts = accountsPanel();
      accounts.hidden = true;
      root.append(h('div.or-setup.scroll',
        h('div.hdr', 'GOAL'), goal,
        h('div.hdr', 'ORCHESTRATOR', h('span.c-mute', { style: { letterSpacing: 0, textTransform: 'none' } }, '— plans, reviews and merges')), agentRow(cfg.orchestrator, 'lead'),
        h('div.hdr', 'WORKERS', h('span.sp'), h('button.btn.ghost', { on: { click: () => { cfg.workers.push({ name: `worker-${cfg.workers.length + 1}`, provider: cfg.orchestrator.provider, model: '', role: '' }); drawWorkers(); win.save(); } } }, '+ add worker')), workers,
        h('div.hdr', 'OPTIONS'),
        h('div.or-opts', rounds, mode, cmds, h('label.chk', { title: 'Skip the plan approval step' }, autoA, 'start without asking me to approve the plan')),
        h('div.ag-note', 'Each task runs in its own git worktree and branch (elysius/orch-…), started from a snapshot of your project including uncommitted work. Your checkout is not touched until you accept the result.'),
        h('div.or-start', h('button.btn.ghost', { on: { click: () => { accounts.hidden = !accounts.hidden; } } }, 'accounts…'), h('span.sp'), h('span.c-dim', project.root ? `project: ${project.name}` : 'no project open'), h('button.btn.primary', { on: { click: start } }, '▶ START TEAM')),
        accounts));
      // Runs keep going when their window closes: offer to reattach.
      call('orch:list').then((list) => {
        if (!list.length || !root.firstChild) return;
        const box = h('div.or-resume', h('div.hdr', 'RUNS IN THIS SESSION'));
        for (const r of list.slice().reverse()) {
          const [label, cls] = PHASE[r.phase] || [r.phase, 'c-dim'];
          box.append(h('div.or-agent', h('span.pill.' + cls, label), h('span.or-ttitle', { title: r.goal }, r.goal), h('button.btn', { on: { click: () => { run = r; logs = new Map(); selTask = null; renderRun(); win.save(); } } }, 'open')));
        }
        root.firstChild.prepend(box);
      }).catch(() => {});
    }

    async function start() {
      if (!project.root) { toast('Open a project folder first', 'warn'); return; }
      if (!cfg.goal.trim()) { toast('Describe the goal first', 'warn'); return; }
      const missing = [cfg.orchestrator, ...cfg.workers].map((a) => providerInfo(a.provider)).filter((p) => !p.available);
      if (missing.length && !(await confirm('Accounts not ready', `${[...new Set(missing.map((p) => p.label))].join(', ')} ${missing.length > 1 ? 'are' : 'is'} not set up yet. Start anyway?`, { ok: 'START' }))) return;
      try {
        logs = new Map(); selTask = null;
        run = await call('orch:start', { root: project.root, ...cfg, workers: cfg.workers.map((w) => ({ ...w })) });
        win.save();
        renderRun();
      } catch (e) { fail(e); }
    }

    // ───────── run view ─────────
    let els = null;
    function renderRun() {
      disposers.splice(0).forEach((f) => f && f());
      root.innerHTML = '';
      const phase = h('span.pill');
      const title = h('div.or-goaltxt');
      const actions = h('div.or-actions');
      const board = h('div.or-board.scroll');
      const planBox = h('div.or-plan.scroll');
      const log = transcript({ compact: true });
      const logHead = h('div.hdr', h('span.or-logtitle', 'ACTIVITY'), h('span.sp'));
      const taskDiffBtn = h('button.btn.ghost', { on: { click: showTaskDiff } }, 'view task diff');
      logHead.append(taskDiffBtn);
      const diffBox = h('div.diff.scroll.or-taskdiff'); diffBox.hidden = true;
      const changes = changesPanel({
        list: async () => { run = await call('orch:get', run.id); return run.files; },
        diff: (p) => call('orch:diff', run.id, p),
        accept: (paths, force) => call('orch:accept', run.id, paths, force),
        reject: (paths) => call('orch:reject', run.id, paths),
        abs: (p) => ((run.files || []).find((f) => f.path === p) || {}).abs || p
      });
      changes.hidden = true;
      const summary = h('pre.or-summary'); summary.hidden = true;
      const right = h('div.or-right', logHead, log.el, diffBox);
      const left = h('div.or-left', planBox, board, summary, changes);
      root.append(h('div.toolbar.or-head', phase, title, h('span.sp'), actions), h('div.or-split', left, right));
      els = { phase, title, actions, board, planBox, log, logHead, changes, summary, diffBox, taskDiffBtn };
      update(run, true);
      replayLog();
    }
    function replayLog() {
      if (!els) return;
      els.log.clear();
      const list = logs.get(selTask || 'all') || [];
      els.log.restore(list);
      els.logHead.querySelector('.or-logtitle').textContent = selTask ? `TASK ${selTask}` : 'ACTIVITY — ALL';
      els.taskDiffBtn.hidden = !selTask;
      els.diffBox.hidden = true; els.log.el.hidden = false;
    }
    async function showTaskDiff() {
      if (!selTask || !run) return;
      if (!els.diffBox.hidden) { els.diffBox.hidden = true; els.log.el.hidden = false; els.taskDiffBtn.textContent = 'view task diff'; return; }
      els.diffBox.innerHTML = '<div class="c-mute" style="padding:8px">loading…</div>';
      els.diffBox.hidden = false; els.log.el.hidden = true; els.taskDiffBtn.textContent = 'back to log';
      try { els.diffBox.innerHTML = renderDiff(await call('orch:taskDiff', run.id, selTask)); } catch (e) { els.diffBox.textContent = e.message; }
    }

    function update(r, full) {
      const prevPhase = run && run.phase;
      run = r;
      if (!els) return;
      const [label, cls] = PHASE[r.phase] || [r.phase, 'c-dim'];
      els.phase.className = 'pill ' + cls; els.phase.textContent = label;
      els.title.textContent = r.goal; els.title.title = r.goal;
      win.setSub(label);
      win.setBadge(r.phase === 'plan' ? '?' : r.phase === 'final' ? '±' : ['planning', 'running', 'starting'].includes(r.phase) ? '…' : '');
      // actions
      els.actions.innerHTML = '';
      const active = ['starting', 'planning', 'plan', 'running'].includes(r.phase);
      if (active) els.actions.append(h('button.btn.danger', { on: { click: cancel } }, '■ CANCEL'));
      if (!active) els.actions.append(h('button.btn', { title: 'Delete the run\'s worktrees and branches', on: { click: discard } }, r.phase === 'done' ? 'clean up' : 'discard run'), h('button.btn.primary', { on: { click: newRun } }, 'NEW RUN'));
      // plan
      els.planBox.hidden = r.phase !== 'plan';
      if (r.phase === 'plan' && (full || prevPhase !== 'plan')) renderPlan(r);
      // board
      els.board.hidden = !r.tasks.length;
      renderBoard(r);
      // final
      els.summary.hidden = !r.summary && !r.error;
      els.summary.textContent = r.error ? `✗ ${r.error}` : r.summary;
      els.summary.classList.toggle('c-red', !!r.error);
      const showChanges = (r.phase === 'final' || r.phase === 'done') && r.files.length;
      els.changes.hidden = !showChanges;
      if (showChanges) els.changes.setFiles(r.files);
      if (r.phase === 'final' && prevPhase !== 'final' && !full) toast(`${r.files.length} file(s) ready for review`, 'info', 'AGENT TEAM FINISHED');
      if (r.phase === 'failed' && prevPhase !== 'failed' && !full) toast(r.error || 'run failed', 'error', 'AGENT TEAM');
    }
    function renderPlan(r) {
      const p = JSON.parse(JSON.stringify(r.plan));
      els.planBox.innerHTML = '';
      els.planBox.append(h('div.hdr', 'PLAN — REVIEW AND EDIT, THEN APPROVE'), h('div.or-plansum', p.summary || ''));
      p.tasks.forEach((t) => {
        const title = h('input.inp', { value: t.title, spellcheck: false, style: { flex: 1 } });
        title.addEventListener('input', () => { t.title = title.value; });
        const worker = h('select.inp', r.workers.map((w) => h('option', { value: w.name, selected: w.name === t.worker }, w.name)));
        worker.addEventListener('change', () => { t.worker = worker.value; });
        const ins = h('textarea.inp', { rows: 3, spellcheck: false }, t.instructions);
        ins.addEventListener('input', () => { t.instructions = ins.value; });
        const rm = h('button.btn.ghost.icon', { title: 'Drop this task', on: { click: () => { p.tasks = p.tasks.filter((x) => x !== t); card.remove(); } } }, '✗');
        const card = h('div.or-pcard', h('div.or-prow', h('b.c-acc', t.id), title, worker, rm), ins, t.dependsOn.length ? h('small.c-dim', `after: ${t.dependsOn.join(', ')}`) : null);
        els.planBox.append(card);
      });
      els.planBox.append(h('div.or-start', h('span.sp'), h('button.btn.primary', { on: { click: async () => { if (!p.tasks.length) return toast('The plan has no tasks', 'warn'); try { update(await call('orch:approve', run.id, p)); } catch (e) { fail(e); } } } }, '✓ APPROVE & RUN')));
    }
    function renderBoard(r) {
      els.board.innerHTML = '';
      els.board.append(h('div.hdr', 'TASKS', h('span.sp'), h('button.btn.ghost' + (!selTask ? '.on' : ''), { on: { click: () => { selTask = null; renderBoard(run); replayLog(); } } }, 'all activity')));
      for (const t of r.tasks) {
        const w = r.workers.find((x) => x.name === t.worker);
        const card = h('div.or-task' + (selTask === t.id ? '.sel' : ''),
          h('div.or-trow', h('b', t.id), h('span.or-ttitle', t.title), h('span.pill.' + (TASK[t.status] || 'c-dim'), t.status)),
          h('div.or-tmeta', h('span', `${t.worker}${w ? ' · ' + providerInfo(w.provider).label : ''}`), t.round > 1 ? h('span.c-amber', `round ${t.round}`) : null, t.note ? h('span.c-red', t.note) : null),
          t.feedback && ['revising', 'rejected', 'merged', 'merging'].includes(t.status) ? h('div.or-tfb', t.feedback.slice(0, 220)) : null);
        if (['working', 'review', 'revising', 'merging'].includes(t.status)) card.querySelector('.or-trow').prepend(h('span.spin'));
        card.addEventListener('click', () => { selTask = selTask === t.id ? null : t.id; renderBoard(run); replayLog(); });
        els.board.append(card);
      }
    }
    async function cancel() { if (run && await confirm('Cancel run', 'Stop every agent in this run?', { danger: true, ok: 'STOP' })) call('orch:cancel', run.id).catch(fail); }
    async function discard() {
      if (run && run.phase === 'final' && !(await confirm('Discard run', 'The changes have not been applied. Discard them and delete the run\'s branches?', { danger: true, ok: 'DISCARD' }))) return;
      if (run) await call('orch:discard', run.id).catch(fail);
      run = null; els = null; renderSetup(); win.save();
    }
    async function newRun() {
      if (run && run.phase === 'final' && !(await confirm('New run', 'The current changes have not been applied. Leave them (the run stays until you discard it)?', { ok: 'LEAVE' }))) return;
      run = null; els = null; renderSetup(); win.save();
    }

    offs.push(on('orch:update', (r) => { if (run && r.id === run.id) update(r); }));
    offs.push(on('orch:log', ({ id, taskId, ev }) => {
      if (!run || id !== run.id) return;
      const task = run.tasks.find((t) => t.id === taskId);
      // Workers' edits show live, in a window next to this one.
      if (ev.kind === 'file') { liveFor(`orch-${run.id}`, 'Agent Team', win).then((l) => l && l.file(ev.root, ev.rel, ev.exists)).catch(() => {}); return; }
      if (liveOpen(`orch-${run.id}`)) liveFor(`orch-${run.id}`, 'Agent Team', win).then((l) => l && l.log({ ...ev, who: ev.who || (taskId ? taskId.toUpperCase() : 'ORCHESTRATOR') })).catch(() => {});
      const tagged = { ...ev, who: ev.who || (taskId ? `${taskId}${task ? ' · ' + task.worker : ''}`.toUpperCase() : 'ORCHESTRATOR') };
      for (const k of ['all', ...(taskId ? [taskId] : [])]) { if (!logs.has(k)) logs.set(k, []); const l = logs.get(k); l.push(tagged); if (l.length > 600) l.splice(0, l.length - 600); }
      if (els && (!selTask || selTask === taskId)) els.log.push(tagged);
    }));
    const tick = setInterval(() => { if (run && els && ['planning', 'running'].includes(run.phase)) win.setSub(`${(PHASE[run.phase] || [run.phase])[0]} · ${dur(Date.now() - run.started)}`); }, 1000);

    if (state.runId) { try { run = await call('orch:get', state.runId); } catch { run = null; } }
    if (run) renderRun(); else renderSetup();

    return {
      serialize: () => ({ ...cfg, runId: run ? run.id : null }),
      canClose: async () => !(run && ['planning', 'running', 'plan', 'final'].includes(run.phase)) || confirm('Close Agent Team', 'A run is still active or has unapplied changes. It keeps running in the background — open Agent Team again to get back to it. Close the window?', { ok: 'CLOSE' }),
      destroy() { offs.forEach((f) => f()); disposers.forEach((f) => f && f()); clearInterval(tick); }
    };
  }
};
