// Solo agent: chat with one coding agent that works on the open project.
// It runs on a vendor CLI signed in with your subscription (Claude Code, Codex, Copilot) or on an
// API key (Claude API, OpenAI). In review mode its edits are proposals you accept file by file.
import { h, basename } from '../core/dom.js';
import { call, on, bus } from '../core/api.js';
import { wm } from '../core/wm.js';
import { project } from '../core/project.js';
import { fail, toast, confirm } from '../core/ui.js';
import { liveFor, liveOpen } from './agentlive.js';
import { loadProviders, providers, providerSelect, providerInfo, defaultProvider, modelPlaceholder, accountsPanel, transcript, changesPanel } from '../core/agentui.js';

export default {
  id: 'agent', title: 'Agent', icon: 'agent', desc: 'AI coding agent (Claude, ChatGPT/Codex, Copilot)', size: [620, 640], min: [360, 300],
  async create(win, state) {
    await loadProviders().catch(() => {});
    const cfg = {
      provider: state.provider || defaultProvider(), model: state.model || '', mode: state.mode || 'review', commands: state.commands || 'ask',
      root: state.root || project.root, resume: state.resume || null
    };
    let session = null; let busy = false; let pending = 0;
    const offs = [];

    // ── toolbar ──
    const prov = providerSelect(cfg.provider, async (v) => { cfg.provider = v; cfg.model = ''; model.value = ''; await reconfigure({ provider: v, model: '' }); syncControls(); });
    const model = h('input.inp.ag-model', { value: cfg.model, placeholder: modelPlaceholder(cfg.provider), spellcheck: false, title: 'Model (empty = the provider\'s default)' });
    model.addEventListener('change', () => { cfg.model = model.value.trim(); reconfigure({ model: cfg.model }); });
    const mode = h('select.inp', { title: 'Where the agent writes' }, h('option', { value: 'review' }, 'review changes'), h('option', { value: 'auto' }, 'edit directly'));
    mode.value = cfg.mode;
    mode.addEventListener('change', async () => { if (!(await reconfigure({ mode: mode.value }))) mode.value = cfg.mode; else cfg.mode = mode.value; syncControls(); });
    const cmds = h('select.inp', { title: 'May the agent run shell commands?' }, h('option', { value: 'off' }, 'commands: never'), h('option', { value: 'ask' }, 'commands: ask me'), h('option', { value: 'on' }, 'commands: allow all'));
    cmds.value = cfg.commands;
    cmds.addEventListener('change', () => { cfg.commands = cmds.value; reconfigure({ commands: cmds.value }); });
    const dot = h('span.ag-dot', { title: 'idle' });
    const acctBtn = h('button.btn.ghost', { title: 'Accounts & API keys', on: { click: () => showAccounts(!accountsOpen) } }, 'accounts');
    const newBtn = h('button.btn.ghost', { title: 'Start a new conversation', on: { click: newChat } }, 'new chat');
    // Live: watch the files the agent edits, in a window next to this one.
    let liveOn = state.live !== false;
    const liveBtn = h('button.btn.ghost' + (liveOn ? '.on' : ''), { title: 'Show the files the agent edits, live, in a window next to this one', on: { click: () => { liveOn = !liveOn; liveBtn.classList.toggle('on', liveOn); win.save(); } } }, 'live');
    const toolbar = h('div.toolbar.ag-bar', prov, model, mode, cmds, h('span.sp'), dot, liveBtn, acctBtn, newBtn);
    const liveKey = () => `agent-${win.id}`;

    // ── body ──
    const log = transcript({ onApprove: (id, allow) => {
      if (!session) return;
      call('agent:approve', session.sid, id, allow).catch(fail);
      if (allow === 'all') { cfg.commands = 'on'; cmds.value = 'on'; win.save(); }
    } });
    const changes = changesPanel({
      list: () => (session ? call('agent:changes', session.sid) : []),
      diff: (p) => call('agent:diff', session.sid, p),
      accept: (paths, force) => call('agent:accept', session.sid, paths, force),
      reject: (paths) => call('agent:reject', session.sid, paths),
      abs: (p) => (currentChanges.find((c) => c.path === p) || {}).abs || p
    });
    let currentChanges = [];
    const origList = changes.refresh;
    changes.refresh = async () => { if (session) currentChanges = await call('agent:changes', session.sid).catch(() => []); await origList(); };
    changes.addEventListener('count', (e) => { pending = e.detail; changes.hidden = !pending && !changes.dataset.keep; win.setBadge(pending ? `±${pending}` : busy ? '…' : ''); });
    changes.hidden = true;
    let accountsOpen = false;
    const accounts = accountsPanel({ onClose: () => showAccounts(false) });
    accounts.hidden = true;
    const main = h('div.ag-main', log.el, accounts, changes);

    // ── composer ──
    const input = h('textarea.inp.ag-input', { rows: 3, placeholder: 'Ask the agent to build, fix or explain something…  (Enter to send, Shift+Enter for a new line)', spellcheck: false });
    const attach = h('input', { type: 'checkbox', checked: state.attach !== false });
    const fileChip = h('span.ag-chip');
    const send = h('button.btn.primary.ag-send', { on: { click: () => (busy ? stop() : submit()) } }, 'SEND');
    const where = h('span.c-dim.ag-where');
    const composer = h('div.ag-compose', input, h('div.ag-compose-bar', h('label.chk', { title: 'Tell the agent which file you have open' }, attach, 'active file'), fileChip, where, h('span.sp'), send));
    win.body.append(toolbar, main, composer);

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) submit(); }
      if (e.key === 'Escape' && busy) { e.preventDefault(); stop(); }
    });
    attach.addEventListener('change', () => { win.save(); syncFile(); });

    function activeFile() {
      const ed = wm.recent('editor');
      const f = ed && ed.instance && ed.instance.activeFile ? ed.instance.activeFile() : null;
      return f && !/^[a-z]+:\/\//.test(f) ? f : null;
    }
    function syncFile() { const f = attach.checked ? activeFile() : null; fileChip.textContent = f ? basename(f) : ''; fileChip.title = f || ''; }
    function syncControls() {
      const p = providerInfo(cfg.provider);
      model.placeholder = modelPlaceholder(cfg.provider);
      cmds.querySelector('option[value="ask"]').disabled = p.kind === 'cli';
      if (p.kind === 'cli' && cmds.value === 'ask') { cmds.value = 'off'; cfg.commands = 'off'; reconfigure({ commands: 'off' }); }
      cmds.title = p.kind === 'cli' ? 'CLI agents run headless, so they cannot stop to ask: commands are either allowed or blocked' : 'May the agent run shell commands?';
      where.textContent = cfg.root ? `${cfg.mode === 'review' ? 'sandbox of' : 'editing'} ${basename(cfg.root)}` : 'no project open';
      win.setSub(`${p.label}${cfg.model ? ' · ' + cfg.model : ''}`);
      win.save();
    }
    function setBusy(b) {
      busy = b;
      send.textContent = b ? '■ STOP' : 'SEND';
      send.classList.toggle('danger', b); send.classList.toggle('primary', !b);
      dot.classList.toggle('on', b); dot.title = b ? 'working' : 'idle';
      prov.disabled = mode.disabled = b;
      win.setBadge(b ? '…' : pending ? `±${pending}` : '');
    }
    function showAccounts(v) {
      accountsOpen = v;
      accounts.hidden = !v; log.el.hidden = v;
      acctBtn.classList.toggle('on', v);
      if (v) accounts.refresh(false);
    }

    async function ensureSession() {
      if (session) return session;
      if (!cfg.root) throw new Error('Open a project folder first');
      session = await call('agent:open', { root: cfg.root, provider: cfg.provider, model: cfg.model, mode: cfg.mode, commands: cfg.commands, resume: cfg.resume });
      return session;
    }
    async function reconfigure(patch) {
      if (!session) return true;
      try { session = await call('agent:configure', session.sid, patch); cfg.resume = null; return true; } catch (e) { fail(e); return false; }
    }
    async function submit() {
      const text = input.value.trim();
      if (!text) return;
      const p = providerInfo(cfg.provider);
      if (!p.available) {
        toast(p.kind === 'cli' ? `${p.label} is not installed yet — see Accounts.` : `Add a ${p.label} key in Accounts first.`, 'warn');
        showAccounts(true);
        return;
      }
      try {
        await ensureSession();
        const f = attach.checked ? activeFile() : null;
        log.push({ kind: 'user', text, ts: Date.now() });
        input.value = '';
        setBusy(true);
        await call('agent:send', session.sid, text, f ? { file: f } : null);
      } catch (e) { setBusy(false); fail(e); }
    }
    function stop() { if (session) call('agent:stop', session.sid).catch(fail); }
    async function newChat() {
      if (busy) stop();
      if (pending && !(await confirm('New conversation', `${pending} proposed change(s) are still waiting. Start over and drop them?`, { danger: true, ok: 'DROP' }))) return;
      if (session) { await call('agent:close', session.sid).catch(() => {}); session = null; }
      cfg.resume = null; log.clear(); changes.setFiles([]); changes.hidden = true; pending = 0; setBusy(false);
      win.save();
    }

    offs.push(on('agent:event', ({ sid, ev }) => {
      if (!session || sid !== session.sid) return;
      if (ev.kind === 'file') { if (liveOn) liveFor(liveKey(), providerInfo(cfg.provider).label, win).then((l) => l && l.file(ev.root, ev.rel, ev.exists)).catch(() => {}); return; }
      if (liveOn && liveOpen(liveKey())) liveFor(liveKey(), providerInfo(cfg.provider).label, win).then((l) => { if (!l) return; if (ev.kind === 'busy' && ev.busy) l.turnStarted(); else l.log(ev); }).catch(() => {});
      if (ev.kind === 'busy') { setBusy(ev.busy); if (!ev.busy) log.endStream(); return; }
      if (ev.kind === 'changes') { if (ev.count) changes.refresh(); return; }
      if (ev.kind === 'done') {
        call('agent:info', session.sid).then((i) => { session = i; }).catch(() => {});
        win.save();
        if (!wm.focused || wm.focused !== win) win.setBadge(pending ? `±${pending}` : '✓');
        return;
      }
      log.push({ ...ev, who: providerInfo(cfg.provider).label.toUpperCase() });
    }));
    offs.push(bus.on('project:changed', async (root) => {
      if (cfg.root === root) return;
      if (busy || pending) { toast('The agent keeps working on its current project until you start a new chat.', 'info', 'AGENT'); return; }
      cfg.root = root;
      if (session) await reconfigure({ root });
      syncControls();
    }));
    offs.push(bus.on('agent:providers', () => syncControls()));
    const fileTimer = setInterval(syncFile, 1500);

    log.restore(state.log || []);
    if (!(state.log || []).length) log.push({ kind: 'status', text: `${providerInfo(cfg.provider).label} ready. In "review changes" mode, edits are made in a sandbox and shown here for you to accept.` });
    syncControls(); syncFile();
    if (!providers().length || !providerInfo(cfg.provider).available) { /* first run: show where to sign in */ if (!state.log) showAccounts(true); }

    return {
      serialize: () => ({ live: liveOn, provider: cfg.provider, model: cfg.model, mode: cfg.mode, commands: cfg.commands, root: cfg.root, attach: attach.checked, resume: cfg.mode === 'auto' ? (session && session.resume) || cfg.resume : null, log: log.items() }),
      onFocus: () => setTimeout(() => input.focus(), 0),
      canClose: async () => !pending || confirm('Close agent', `${pending} proposed change(s) have not been accepted. Close and drop them?`, { danger: true, ok: 'CLOSE' }),
      destroy() {
        offs.forEach((f) => f()); clearInterval(fileTimer); prov.dispose && prov.dispose();
        if (session) call('agent:close', session.sid).catch(() => {});
      }
    };
  }
};

