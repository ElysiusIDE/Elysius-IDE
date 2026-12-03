'use strict';
// Solo agents: a conversation with one coding agent (CLI subscription or API key).
// Write modes:
//   auto   — the agent edits the project folder directly (review afterwards with Git)
//   review — the agent works in a private git worktree; its edits come back as proposed
//            changes the user accepts or rejects file by file.
const fs = require('fs');
const path = require('path');
const { abs } = require('../util');
const P = require('../agents/providers');
const SB = require('../agents/sandbox');
const makeAccounts = require('../agents/accounts');
const { watchTree } = require('../agents/watcher');

const MODES = ['auto', 'review'];
const COMMANDS = ['off', 'ask', 'on'];

module.exports = (core) => {
  const accounts = core.agentAccounts || (core.agentAccounts = makeAccounts(core));
  const sessions = new Map();
  const workRoot = path.join(core.dataDir, 'agents', 'solo');
  let next = 1;

  // Sandboxes from a previous run of the app are orphans now (sessions live in memory).
  try { fs.rmSync(workRoot, { recursive: true, force: true }); } catch { /* in use */ }

  core.onShutdown(async () => { for (const s of sessions.values()) await close(s.sid).catch(() => {}); });

  const get = (sid) => { const s = sessions.get(sid); if (!s) throw new Error('Agent session not found (it may have been closed)'); return s; };
  const emit = (s, ev) => core.emit('agent:event', { sid: s.sid, ev: { ts: Date.now(), ...ev } });
  const pub = (s) => ({ sid: s.sid, provider: s.provider, model: s.model, mode: s.mode, commands: s.commands, root: s.root, busy: !!s.ctrl, resumable: !!s.resume, resume: P.isCli(s.provider) && typeof s.resume === 'string' ? s.resume : null, sandbox: s.sb ? s.sb.kind : null });

  function check(cfg) {
    if (cfg.provider !== undefined && !P.PROVIDERS.includes(cfg.provider)) throw new Error('Unknown provider');
    if (cfg.mode !== undefined && !MODES.includes(cfg.mode)) throw new Error('Unknown write mode');
    if (cfg.commands !== undefined && !COMMANDS.includes(cfg.commands)) throw new Error('Unknown command policy');
    if (cfg.model !== undefined && (typeof cfg.model !== 'string' || cfg.model.length > 120)) throw new Error('Bad model name');
  }

  async function ensureSandbox(s) {
    if (s.sb) {
      // Nothing pending: bring the sandbox up to date with the project (same path, so CLI sessions resume).
      if (!(await SB.changes(s.sb.dir)).length) { await SB.refreshBase(s.sb.base, s.sb.work); await SB.resetWorktree(s.sb.base, s.sb.dir, s.sb.base.base); }
      return s.sb;
    }
    emit(s, { kind: 'status', text: 'preparing review sandbox…' });
    const work = path.join(workRoot, String(s.sid));
    const base = await SB.prepareBase(s.root, work);
    const wt = await SB.addWorktree(base, path.join(work, 'wt'));
    s.sb = { base, work, dir: wt.dir, cwd: wt.cwd, kind: base.kind };
    return s.sb;
  }

  async function turn(s, text, context) {
    const ctrl = new AbortController();
    s.ctrl = ctrl;
    emit(s, { kind: 'busy', busy: true });
    try {
      let cwd = s.root;
      if (s.mode === 'review') cwd = (await ensureSandbox(s)).cwd;
      const cfg = P.isApi(s.provider) ? await accounts.config(s.provider) : {};
      let prompt = text;
      if (context && context.file) {
        const rel = path.relative(s.root, context.file);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) prompt += `\n\n(The user is looking at ${rel.split(path.sep).join('/')}${context.line ? `, line ${context.line}` : ''}.)`;
      }
      // Every file the agent writes is reported as it happens (the Live view follows it).
      const stopWatch = watchTree(cwd, (rel, exists) => emit(s, { kind: 'file', root: cwd, rel, exists }));
      const r = await P.runAgent({
        provider: s.provider, model: s.model || cfg.model || '', key: cfg.key, baseURL: cfg.baseURL,
        cwd, prompt, resume: s.resume, commands: s.commands, signal: ctrl.signal,
        system: s.mode === 'review' ? 'Your edits go to a sandbox copy; the user reviews them before they reach the real project. Edit files directly — do not ask for permission to edit.' : '',
        onEvent: (ev) => emit(s, ev),
        approve: (command) => new Promise((resolve) => {
          if (s.commands === 'on') { resolve(true); return; } // "allow all" was chosen during this turn
          const id = `${s.sid}-${next++}`;
          s.approvals.set(id, resolve);
          emit(s, { kind: 'approval', id, command });
          ctrl.signal.addEventListener('abort', () => { if (s.approvals.delete(id)) resolve(false); }, { once: true });
        })
      });
      stopWatch();
      if (r.resume) s.resume = r.resume;
      if (r.error && !r.aborted) emit(s, { kind: 'error', text: r.error });
      if (s.sb) {
        const ch = await SB.changes(s.sb.dir).catch(() => []);
        emit(s, { kind: 'changes', count: ch.length });
      }
      emit(s, { kind: 'done', ok: r.ok, aborted: !!r.aborted });
      core.event('AGENT', `${P.CLI[s.provider] ? P.CLI[s.provider].label : P.API[s.provider].label}: turn ${r.ok ? 'finished' : r.aborted ? 'stopped' : 'failed'}`, r.ok || r.aborted ? 'info' : 'error');
    } catch (e) {
      emit(s, { kind: 'error', text: e.message });
      emit(s, { kind: 'done', ok: false });
    } finally {
      for (const fn of s.approvals.values()) fn(false);
      s.approvals.clear();
      s.ctrl = null;
      emit(s, { kind: 'busy', busy: false });
    }
  }

  async function close(sid) {
    const s = sessions.get(sid);
    if (!s) return false;
    if (s.ctrl) s.ctrl.abort();
    sessions.delete(sid);
    if (s.sb) {
      await SB.removeWorktree(s.sb.base, s.sb.dir).catch(() => {});
      await fs.promises.rm(s.sb.work, { recursive: true, force: true }).catch(() => {});
    }
    return true;
  }

  const rel = (s, p) => { if (typeof p !== 'string' || !p) throw new Error('bad path'); SB.confine(s.sb.dir, p); return p; };

  return {
    'agent:providers': async (refresh) => accounts.status(!!refresh),
    'agent:setKey': async (provider, key, extra) => accounts.setKey(provider, key, extra || {}),
    'agent:clearKey': async (provider) => accounts.clearKey(provider),
    'agent:loginSpec': async (provider) => { if (!P.isCli(provider)) throw new Error('Only CLI providers sign in through a terminal'); return P.loginSpec(provider); },

    'agent:open': async (cfg = {}) => {
      check(cfg);
      const root = abs(cfg.root);
      if (!fs.statSync(root).isDirectory()) throw new Error('Project folder not found');
      const s = { sid: next++, root, provider: cfg.provider || 'claude', model: cfg.model || '', mode: cfg.mode || 'review', commands: cfg.commands || 'ask', resume: P.isCli(cfg.provider) && typeof cfg.resume === 'string' ? cfg.resume : null, ctrl: null, sb: null, approvals: new Map() };
      sessions.set(s.sid, s);
      return pub(s);
    },
    'agent:configure': async (sid, patch = {}) => {
      const s = get(sid);
      check(patch);
      if (s.ctrl) throw new Error('Wait for the agent to finish (or stop it) first');
      if (patch.provider && patch.provider !== s.provider) { s.provider = patch.provider; s.resume = null; s.model = ''; }
      if (patch.model !== undefined) s.model = patch.model.trim();
      if (patch.commands) s.commands = patch.commands;
      if (patch.mode && patch.mode !== s.mode) {
        if (s.sb && (await SB.changes(s.sb.dir)).length) throw new Error('Accept or reject the pending changes before switching to auto mode');
        s.mode = patch.mode;
        s.resume = P.isCli(s.provider) ? null : s.resume; // a CLI session is tied to its working folder
      }
      if (patch.root) {
        const root = abs(patch.root);
        if (root !== s.root) { if (s.sb) { await SB.removeWorktree(s.sb.base, s.sb.dir).catch(() => {}); s.sb = null; } s.root = root; s.resume = null; }
      }
      return pub(s);
    },
    'agent:send': async (sid, text, context) => {
      const s = get(sid);
      if (typeof text !== 'string' || !text.trim()) throw new Error('Message is empty');
      if (s.ctrl) throw new Error('The agent is still working');
      turn(s, text.trim(), context || null);
      return true;
    },
    'agent:stop': async (sid) => { const s = sessions.get(sid); if (s && s.ctrl) s.ctrl.abort(); return true; },
    'agent:approve': async (sid, id, allow) => {
      const s = get(sid);
      const fn = s.approvals.get(id);
      if (fn) { s.approvals.delete(id); fn(!!allow); }
      // "Allow all": this command and every later one in the conversation run without asking.
      if (allow === 'all') { s.commands = 'on'; for (const [k, other] of s.approvals) { s.approvals.delete(k); other(true); } }
      return !!fn;
    },
    'agent:reset': async (sid) => { const s = get(sid); if (s.ctrl) s.ctrl.abort(); s.resume = null; return pub(s); },
    'agent:info': async (sid) => pub(get(sid)),
    'agent:close': async (sid) => close(sid),

    // ── review mode: proposed changes ──
    'agent:changes': async (sid) => {
      const s = get(sid);
      if (!s.sb) return [];
      const list = await SB.changes(s.sb.dir);
      return list.map((c) => ({ ...c, abs: path.join(s.sb.base.applyRoot, c.path) }));
    },
    'agent:diff': async (sid, p) => { const s = get(sid); if (!s.sb) return ''; return SB.fileDiff(s.sb.dir, rel(s, p)); },
    'agent:accept': async (sid, paths, force = false) => {
      const s = get(sid);
      if (!s.sb) return [];
      if (s.ctrl) throw new Error('Wait for the agent to finish first');
      const out = [];
      for (const p of paths || []) out.push(await SB.applyFile(s.sb.base, s.sb.dir, rel(s, p), 'HEAD', { force: !!force }).catch((e) => ({ path: p, error: e.message })));
      const ok = out.filter((r) => r.applied).map((r) => r.path);
      await SB.commitPaths(s.sb.dir, ok, 'accepted by user');
      if (ok.length) core.event('AGENT', `applied ${ok.length} agent change${ok.length > 1 ? 's' : ''} to ${path.basename(s.root)}`);
      return out;
    },
    'agent:reject': async (sid, paths) => {
      const s = get(sid);
      if (!s.sb) return true;
      if (s.ctrl) throw new Error('Wait for the agent to finish first');
      for (const p of paths || []) await SB.revertFile(s.sb.dir, rel(s, p));
      return true;
    }
  };
};
