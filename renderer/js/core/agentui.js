// Shared pieces of the agent windows: provider/account state, provider pickers, the accounts
// panel, transcript rendering and the proposed-changes panel.
import { h, esc, time } from './dom.js';
import { call, bus } from './api.js';
import { wm } from './wm.js';
import { project } from './project.js';
import { confirm, form, toast, fail } from './ui.js';
import { renderDiff } from '../apps/git.js';

// ───────── providers ─────────
let state = { providers: [], keychain: false };
let loading = null;
export function providers() { return state.providers; }
export function providerInfo(id) { return state.providers.find((p) => p.id === id) || { id, label: id, kind: 'cli' }; }
export async function loadProviders(refresh = false) {
  if (!loading || refresh) loading = call('agent:providers', refresh).then((s) => { state = s; bus.emit('agent:providers', s); return s; }).finally(() => { loading = null; });
  return loading;
}
const firstReady = () => (state.providers.find((p) => p.available) || state.providers[0] || { id: 'claude' }).id;
export const defaultProvider = () => firstReady();

/** <select> of providers with availability marks. */
export function providerSelect(value, onChange) {
  const sel = h('select.inp.ag-prov', { title: 'Which account / agent runs this' });
  const fill = () => {
    const v = sel.value || value;
    sel.innerHTML = '';
    const groups = [['cli', 'Your subscriptions (CLI)'], ['api', 'API keys']];
    for (const [kind, label] of groups) {
      const og = h('optgroup', { label });
      for (const p of state.providers.filter((x) => x.kind === kind)) og.appendChild(h('option', { value: p.id }, `${p.available ? '●' : '○'} ${p.label}${p.available ? '' : p.kind === 'cli' ? ' — not installed' : ' — no key'}`));
      sel.appendChild(og);
    }
    sel.value = v;
  };
  fill();
  sel.value = value;
  sel.addEventListener('change', () => onChange(sel.value));
  const off = bus.on('agent:providers', fill);
  sel.dispose = off;
  return sel;
}

export function modelPlaceholder(id) {
  const p = providerInfo(id);
  if (p.kind === 'api') return p.model || p.defaultModel || 'model';
  return 'default model';
}

// ───────── accounts panel ─────────
export function accountsPanel({ onClose } = {}) {
  const el = h('div.ag-accounts.scroll');
  async function render(refresh) {
    el.innerHTML = '<div class="empty"><span class="spin"></span></div>';
    try { await loadProviders(refresh); } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    el.innerHTML = '';
    el.append(h('div.hdr', 'SUBSCRIPTIONS — VENDOR CLIs', h('span.sp'), h('button.btn.ghost', { on: { click: () => render(true) } }, 'rescan')));
    el.append(h('div.ag-note', 'Elysius IDE drives each vendor\'s own command-line agent, so it runs on your existing subscription. Install the CLI once, sign in once, and it appears here.'));
    for (const p of state.providers.filter((x) => x.kind === 'cli')) {
      const row = h('div.ag-acct' + (p.available ? '.ok' : ''),
        h('div.ag-acct-main', h('b', p.label), h('span.c-dim', p.account), h('small', p.available ? `✓ ${p.detail}` : p.detail)),
        h('div.ag-acct-act',
          p.available
            ? h('button.btn', { on: { click: () => signIn(p) } }, 'Sign in…')
            : h('button.btn', { title: 'Opens a terminal with the install command', on: { click: () => installHint(p) } }, 'Install…')));
      el.append(row);
    }
    el.append(h('div.hdr', 'API KEYS'));
    el.append(h('div.ag-note', state.keychain ? 'Keys are encrypted with your OS keychain and never leave the main process.' : 'No OS keychain is available: keys are kept in memory for this session only.'));
    for (const p of state.providers.filter((x) => x.kind === 'api')) {
      el.append(h('div.ag-acct' + (p.available ? '.ok' : ''),
        h('div.ag-acct-main', h('b', p.label), h('span.c-dim', p.account), h('small', `${p.available ? '✓ ' : ''}${p.detail} · model ${p.model || p.defaultModel}${p.baseURL ? ' · ' + p.baseURL : ''}`)),
        h('div.ag-acct-act',
          h('button.btn', { on: { click: () => editKey(p) } }, p.available ? 'Edit…' : 'Add key…'),
          p.available ? h('button.btn.ghost', { on: { click: async () => { if (await confirm('Remove key', `Forget the ${p.label} key?`, { danger: true, ok: 'REMOVE' })) { await call('agent:clearKey', p.id).catch(fail); render(); } } } }, 'remove') : null)));
    }
    if (onClose) el.append(h('div.toolbar', { style: { border: 0, background: 'none', padding: '12px 0' } }, h('button.btn.primary', { on: { click: onClose } }, 'DONE')));
  }
  async function editKey(p) {
    const fields = [
      { key: 'key', label: `${p.label} key${p.available ? ' (leave empty to keep the current one)' : ''}`, type: 'password', placeholder: p.id === 'anthropic' ? 'sk-ant-…' : 'sk-…' },
      { key: 'model', label: 'Default model', value: p.model || '', placeholder: p.defaultModel }
    ];
    if (p.id === 'openai') fields.push({ key: 'baseURL', label: 'Base URL (optional, for OpenAI-compatible servers such as Azure, OpenRouter or Ollama)', value: p.baseURL || '', placeholder: 'https://api.openai.com/v1' });
    const v = await form(`${p.label} account`, fields, { ok: 'SAVE', width: '460px' });
    if (!v) return;
    try { await call('agent:setKey', p.id, v.key || '', { model: v.model, ...(p.id === 'openai' ? { baseURL: v.baseURL } : {}) }); toast(`${p.label} saved`); } catch (e) { fail(e); }
    render();
  }
  render(false);
  el.refresh = render;
  return el;
}

export async function signIn(p) {
  try {
    const spec = await call('agent:loginSpec', p.id);
    await wm.open('terminal', { state: { cwd: project.root || undefined, shell: spec.shell, args: spec.args, title: spec.title } });
    toast(spec.hint, 'info', 'SIGN IN', 7000);
  } catch (e) { fail(e); }
}
function installHint(p) {
  wm.open('terminal', { state: { cwd: project.root || undefined, title: `install ${p.label}` } });
  toast(`Run this in the terminal, then press "rescan":\n${p.install}`, 'info', `INSTALL ${p.label.toUpperCase()}`, 12000);
}

// ───────── markdown ─────────
export function md(text) {
  if (window.marked && window.DOMPurify) {
    return window.DOMPurify.sanitize(window.marked.parse(String(text || ''), { gfm: true, breaks: true }), { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'img'], FORBID_ATTR: ['style'] });
  }
  return `<p>${esc(text).replace(/\n/g, '<br>')}</p>`;
}

// ───────── transcript ─────────
/**
 * A scrolling log of agent events. push(ev) appends; items are kept (trimmed) for serialization.
 * opts.onApprove(id, allow) handles command approvals.
 */
export function transcript({ onApprove, compact = false } = {}) {
  const el = h('div.ag-log.scroll.sel-text' + (compact ? '.compact' : ''));
  const items = [];
  let live = null; // streaming assistant bubble
  const openTools = []; // tool rows still waiting for their result, oldest first
  const stick = () => el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  const add = (node) => { const s = stick(); el.appendChild(node); if (s) el.scrollTop = el.scrollHeight; return node; };
  function bindLinks(node) {
    node.querySelectorAll('a[href]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); const u = a.getAttribute('href'); if (/^https?:/.test(u)) call('app:openExternal', u).catch(fail); }));
  }
  function render(ev, restoring) {
    switch (ev.kind) {
      case 'user': add(h('div.ag-msg.user', h('div.ag-who', 'YOU', h('span', time(ev.ts || Date.now()).slice(0, 5))), h('div.ag-txt', ev.text))); break;
      case 'text_delta': {
        if (restoring) return;
        if (!live) live = add(h('div.ag-msg.bot.streaming', h('div.ag-who', ev.who || 'AGENT'), h('div.ag-txt')));
        live.lastChild.textContent += ev.text;
        if (stick()) el.scrollTop = el.scrollHeight;
        return;
      }
      case 'text': {
        const node = live && ev.streamed ? live : add(h('div.ag-msg.bot', h('div.ag-who', ev.who || 'AGENT'), h('div.ag-txt')));
        node.classList.remove('streaming');
        node.lastChild.innerHTML = md(ev.text);
        bindLinks(node);
        live = null;
        break;
      }
      case 'tool': openTools.push(add(h('div.ag-tool', h('span.ag-ti', '›'), h('b', ev.name || 'tool'), h('span.ag-td', ev.detail || ''), h('span.ag-tr')))); if (openTools.length > 50) openTools.shift(); live = null; break;
      case 'tool_result': {
        const target = openTools.shift() || add(h('div.ag-tool', h('span.ag-ti', '›'), h('b', 'result'), h('span.ag-td'), h('span.ag-tr')));
        target.classList.add(ev.ok ? 'ok' : 'bad');
        target.lastChild.textContent = ev.ok ? '✓' : '✗';
        if (ev.text) target.title = ev.text;
        break;
      }
      case 'status': add(h('div.ag-status', ev.text)); break;
      case 'error': add(h('div.ag-err', ev.text)); live = null; break;
      case 'review_ok': add(h('div.ag-review.ok', h('b', '✓ APPROVED'), h('div', { html: md(ev.text) }))); break;
      case 'review_fix': add(h('div.ag-review.fix', h('b', '↺ CHANGES REQUESTED'), h('div', { html: md(ev.text) }))); break;
      case 'approval': {
        if (restoring) { add(h('div.ag-status', `command approval requested: ${ev.command}`)); break; }
        const box = add(h('div.ag-approve', h('div', h('b', 'Run this command?')), h('pre', ev.command)));
        const done = (allow) => { box.querySelector('.ag-btns').replaceWith(h('div.c-dim', allow === 'all' ? 'allowed — and all later commands in this conversation' : allow ? 'allowed' : 'denied')); onApprove && onApprove(ev.id, allow); };
        box.append(h('div.ag-btns',
          h('button.btn.primary', { on: { click: () => done(true) } }, 'ALLOW'),
          h('button.btn', { title: 'Allow this and every later command in this conversation without asking', on: { click: () => done('all') } }, 'ALLOW ALL'),
          h('button.btn.danger', { on: { click: () => done(false) } }, 'DENY')));
        break;
      }
      default: return;
    }
    if (!restoring) { items.push(ev.kind === 'approval' ? { kind: 'status', text: `command: ${ev.command}`, ts: ev.ts } : ev); if (items.length > 400) items.splice(0, items.length - 400); }
  }
  return {
    el,
    push: (ev) => render(ev, false),
    restore(list) { for (const ev of list || []) { render(ev, true); items.push(ev); } el.scrollTop = el.scrollHeight; },
    clear() { el.innerHTML = ''; items.length = 0; live = null; openTools.length = 0; },
    endStream() { if (live) { live.classList.remove('streaming'); live = null; } },
    items: () => items.slice(-200)
  };
}

// ───────── proposed changes ─────────
const STATUS = { A: ['added', 'c-acc'], M: ['modified', 'c-amber'], D: ['deleted', 'c-red'] };
/**
 * api: { list() -> [{path, status, state?}], diff(path), accept(paths, force) -> results, reject(paths), root() }
 */
export function changesPanel(api) {
  const el = h('div.ag-changes');
  const head = h('div.hdr', 'PROPOSED CHANGES', h('span.cnt.c-acc'), h('span.sp'));
  const body = h('div.ag-ch-list.scroll');
  const acceptAll = h('button.btn.primary', { on: { click: () => doAccept(files.filter(pending).map((f) => f.path)) } }, 'ACCEPT ALL');
  const rejectAll = h('button.btn.ghost', { on: { click: () => doReject(files.filter(pending).map((f) => f.path)) } }, 'reject all');
  head.append(rejectAll, acceptAll);
  el.append(head, body);
  let files = []; const open = new Set();
  const pending = (f) => !f.state || f.state === 'pending' || f.state === 'conflict' || f.state === 'error';

  async function doAccept(paths, force = false) {
    if (!paths.length) return;
    let res;
    try { res = await api.accept(paths, force); } catch (e) { fail(e); return; }
    const conflicts = res.filter((r) => r.conflict).map((r) => r.path);
    const errors = res.filter((r) => r.error);
    const applied = res.filter((r) => r.applied).length;
    if (applied) toast(`${applied} file${applied > 1 ? 's' : ''} applied to the project`, 'info', 'CHANGES APPLIED');
    for (const e of errors) toast(`${e.path}: ${e.error}`, 'error');
    if (conflicts.length && await confirm('Files changed meanwhile', `You edited ${conflicts.join(', ')} after the agent started. Overwrite your version with the agent's?`, { danger: true, ok: 'OVERWRITE' })) {
      await doAccept(conflicts, true);
      return;
    }
    refresh();
  }
  async function doReject(paths) {
    if (!paths.length) return;
    try { await api.reject(paths); } catch (e) { fail(e); }
    refresh();
  }
  function render() {
    const todo = files.filter(pending);
    head.querySelector('.cnt').textContent = todo.length ? String(todo.length) : '';
    acceptAll.disabled = rejectAll.disabled = !todo.length;
    body.innerHTML = '';
    if (!files.length) { body.appendChild(h('div.c-mute', { style: { padding: '8px 10px' } }, 'no changes')); return; }
    for (const f of files) {
      const [label, cls] = STATUS[f.status] || ['changed', 'c-cyan'];
      const st = f.state && f.state !== 'pending' ? h('span.pill.' + (f.state === 'applied' ? 'c-acc' : f.state === 'rejected' ? 'c-mute' : 'c-red'), f.state) : null;
      const row = h('div.ag-ch' + (open.has(f.path) ? '.open' : ''),
        h('span.ag-ch-s.' + cls, { title: label }, f.status), h('span.ag-ch-p', { title: f.path }, f.path), st, h('span.sp'),
        pending(f) ? h('button.btn.ghost.icon', { title: 'Reject this change', on: { click: (e) => { e.stopPropagation(); doReject([f.path]); } } }, '✗') : null,
        pending(f) ? h('button.btn.icon', { title: 'Accept: write it to the project', on: { click: (e) => { e.stopPropagation(); doAccept([f.path]); } } }, '✓') : null,
        f.state === 'applied' && f.status !== 'D' ? h('button.btn.ghost', { title: 'Open in editor', on: { click: (e) => { e.stopPropagation(); bus.emit('open-file', api.abs(f.path), {}); } } }, 'open') : null);
      row.addEventListener('click', () => { if (open.has(f.path)) open.delete(f.path); else open.add(f.path); render(); });
      body.appendChild(row);
      if (open.has(f.path)) {
        const d = h('div.diff.ag-ch-diff', h('div.c-mute', { style: { padding: '6px' } }, 'loading…'));
        body.appendChild(d);
        api.diff(f.path).then((t) => { d.innerHTML = renderDiff(t); }).catch((e) => { d.textContent = e.message; });
      }
    }
  }
  async function refresh() {
    try { files = await api.list(); } catch (e) { files = []; fail(e); }
    render();
    el.dispatchEvent(new CustomEvent('count', { detail: files.filter(pending).length }));
  }
  el.refresh = refresh;
  el.setFiles = (list) => { files = list || []; render(); };
  el.pendingCount = () => files.filter(pending).length;
  return el;
}
