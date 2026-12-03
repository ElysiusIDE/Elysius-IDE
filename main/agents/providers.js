'use strict';
// Agent providers behind one interface:
//   CLI , the vendors' own command-line agents, signed in with the user's subscription:
//          Claude Code (`claude`), OpenAI Codex (`codex`, ChatGPT account), GitHub Copilot (`copilot`).
//   API , Elysius IDE's own tool loop over an API key: Anthropic (Claude API), OpenAI (or any
//          OpenAI-compatible endpoint).
// runAgent() streams normalized events: {kind:'text'|'text_delta'|'tool'|'tool_result'|'status'|'error', ...}
// and resolves { ok, text, resume, error } where `resume` continues the conversation next turn
// (a CLI session id, or the API message history).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { which, run, stripAnsi } = require('../util');
const tools = require('./tools');

const CLI = {
  claude: {
    label: 'Claude Code', account: 'Claude subscription (Pro / Max / Team)', bin: 'claude',
    login: ['/login'], loginHint: 'Opens Claude Code; type /login and follow the browser sign-in.',
    install: 'npm install -g @anthropic-ai/claude-code', commandsAsk: false
  },
  codex: {
    label: 'OpenAI Codex', account: 'ChatGPT account (Plus / Pro / Team)', bin: 'codex',
    login: ['login'], loginHint: 'Runs `codex login` and sign in with your ChatGPT account in the browser.',
    install: 'npm install -g @openai/codex', commandsAsk: false
  },
  copilot: {
    label: 'GitHub Copilot', account: 'GitHub Copilot subscription', bin: 'copilot',
    login: ['login'], loginHint: 'Runs `copilot login` and authorize with your GitHub account.',
    install: 'npm install -g @github/copilot', commandsAsk: false
  }
};
const API = {
  anthropic: { label: 'Claude API', account: 'Anthropic API key (console.anthropic.com)', defaultModel: 'claude-opus-5-5' },
  openai: { label: 'OpenAI API', account: 'OpenAI API key, or any OpenAI-compatible endpoint', defaultModel: 'gpt-5' }
};
const PROVIDERS = [...Object.keys(CLI), ...Object.keys(API)];
const isCli = (p) => Object.prototype.hasOwnProperty.call(CLI, p);
const isApi = (p) => Object.prototype.hasOwnProperty.call(API, p);

// ───────────── locating CLIs ─────────────
const extraDirs = () => [
  path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local'),
  process.platform === 'win32' ? path.join(process.env.APPDATA || '', 'npm') : '/usr/local/bin', '/opt/homebrew/bin'
];
function findBin(bin) {
  const hit = which(bin);
  if (hit) return hit;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const d of extraDirs()) for (const e of exts) { const p = path.join(d, bin + e); try { if (fs.statSync(p).isFile()) return p; } catch { /* no */ } }
  return null;
}
function nodeCmd() {
  const n = which('node');
  return n ? { cmd: n, env: {} } : { cmd: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } };
}
/**
 * How to spawn a CLI without a shell. npm installs Windows shims (.cmd) that cannot be spawned
 * directly (and quoting prompts through cmd.exe is unsafe), so run the script they point at with node.
 */
function resolveCli(id) {
  const file = findBin(CLI[id].bin);
  if (!file) return null;
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    let txt = '';
    try { txt = fs.readFileSync(file, 'utf8'); } catch { /* unreadable */ }
    const m = /"%(?:~?dp0|dp0)%?\\([^"]+?\.(?:c?js|mjs))"/i.exec(txt);
    if (m) { const n = nodeCmd(); return { file, cmd: n.cmd, pre: [path.join(path.dirname(file), m[1])], env: n.env }; }
    const exe = /"%(?:~?dp0|dp0)%?\\([^"]+?\.exe)"/i.exec(txt);
    if (exe) return { file, cmd: path.join(path.dirname(file), exe[1]), pre: [], env: {} };
    return null; // a shim we cannot unwrap safely
  }
  return { file, cmd: file, pre: [], env: {} };
}

async function cliStatus(id) {
  const r = resolveCli(id);
  if (!r) return { available: false, detail: 'not installed', install: CLI[id].install };
  const v = await run(r.cmd, [...r.pre, '--version'], { timeout: 20000, env: r.env });
  const line = stripAnsi(v.stdout || v.stderr).split('\n').map((s) => s.trim()).find(Boolean) || '';
  return { available: v.code === 0, detail: v.code === 0 ? line.slice(0, 80) : `found at ${r.file} but it did not start: ${line.slice(0, 120)}`, path: r.file };
}

function loginSpec(id) {
  const r = resolveCli(id);
  if (!r) throw new Error(`${CLI[id].label} is not installed. Install it with: ${CLI[id].install}`);
  // `/login` is typed inside Claude Code's interactive session, not passed as an argument.
  const args = id === 'claude' ? [] : CLI[id].login;
  return { shell: r.cmd, args: [...r.pre, ...args], env: r.env, hint: CLI[id].loginHint, title: `${CLI[id].label} sign-in` };
}

// ───────────── CLI runs ─────────────
const short = (v, n = 160) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + '…' : s || ''; };
function describeInput(input) {
  if (!input || typeof input !== 'object') return short(input);
  return short(input.command || input.file_path || input.path || input.pattern || input.url || input.description || input.prompt || input);
}

function cliArgs(id, { model, resume, commands, system, prompt, cwd }) {
  if (id === 'claude') {
    const a = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits'];
    if (model) a.push('--model', model);
    if (resume) a.push('--resume', resume);
    if (commands === 'on') a.push('--allowedTools', 'Bash'); else a.push('--disallowedTools', 'Bash');
    if (system) a.push('--append-system-prompt', system);
    return { args: a, stdin: prompt };
  }
  if (id === 'codex') {
    const a = ['exec', '--json', '--skip-git-repo-check'];
    if (model) a.push('-m', model);
    // Codex runs commands inside its own OS sandbox; read-only also blocks edits, so "commands off"
    // still uses workspace-write (writes stay inside the working directory).
    a.push('--sandbox', 'workspace-write', '-C', cwd);
    if (resume) a.push('resume', resume);
    a.push('-');
    return { args: a, stdin: system ? `${system}\n\n${prompt}` : prompt };
  }
  // copilot
  const a = ['-p', system ? `${system}\n\n${prompt}` : prompt, '--output-format', 'json', '--allow-all-tools'];
  if (commands !== 'on') a.push('--deny-tool', 'shell');
  if (model) a.push('--model', model);
  if (resume) a.push('--resume', resume);
  return { args: a, stdin: null };
}

/** Turn one JSONL line from a CLI into normalized events. Mutates `st` ({resume, final, error}). */
function parseLine(id, j, st, emit) {
  if (id === 'claude') {
    if (j.session_id) st.resume = j.session_id;
    if (j.type === 'assistant' && j.message && Array.isArray(j.message.content)) {
      for (const c of j.message.content) {
        if (c.type === 'text' && c.text) { emit({ kind: 'text', text: c.text }); st.final = c.text; }
        else if (c.type === 'tool_use') emit({ kind: 'tool', name: c.name, detail: describeInput(c.input) });
      }
    } else if (j.type === 'user' && j.message && Array.isArray(j.message.content)) {
      for (const c of j.message.content) if (c.type === 'tool_result') emit({ kind: 'tool_result', ok: !c.is_error, text: short(Array.isArray(c.content) ? c.content.map((x) => x.text || '').join('') : c.content, 300) });
    } else if (j.type === 'result') {
      if (typeof j.result === 'string' && j.result) st.final = j.result;
      if (j.is_error || (j.subtype && j.subtype !== 'success')) st.error = (typeof j.result === 'string' && j.result) || j.subtype || 'Claude Code reported an error';
    }
    return;
  }
  if (id === 'codex') {
    if (j.thread_id) st.resume = j.thread_id;
    if (j.session_id) st.resume = j.session_id;
    const it = j.item;
    if (j.type === 'item.completed' && it) {
      if (it.type === 'agent_message' && it.text) { emit({ kind: 'text', text: it.text }); st.final = it.text; }
      else if (it.type === 'command_execution') emit({ kind: 'tool_result', ok: it.exit_code === 0 || it.status === 'completed', text: `$ ${short(it.command)} → exit ${it.exit_code ?? '?'}` });
      else if (it.type === 'file_change') emit({ kind: 'tool', name: 'edit', detail: (it.changes || []).map((c) => `${c.kind || ''} ${c.path}`).join(', ') });
      else if (it.type === 'mcp_tool_call') emit({ kind: 'tool', name: it.tool || 'mcp', detail: short(it.arguments) });
      else if (it.type === 'error') emit({ kind: 'error', text: it.message || 'error' });
    } else if (j.type === 'item.started' && it && it.type === 'command_execution') emit({ kind: 'tool', name: 'shell', detail: short(it.command) });
    else if (j.type === 'turn.failed') st.error = (j.error && j.error.message) || 'Codex turn failed';
    else if (j.type === 'error') st.error = j.message || 'Codex error';
    else if (j.msg && j.msg.type === 'agent_message') { emit({ kind: 'text', text: j.msg.message }); st.final = j.msg.message; } // older format
    else if (j.msg && j.msg.type === 'error') st.error = j.msg.message;
    return;
  }
  // copilot
  const d = j.data || {};
  if (j.type === 'session.start' && d.sessionId) st.resume = d.sessionId;
  else if (j.type === 'result') { if (j.sessionId) st.resume = j.sessionId; if (j.exitCode) st.error = st.error || `Copilot exited with code ${j.exitCode}`; }
  else if (j.type === 'assistant.message' && d.content) { emit({ kind: 'text', text: d.content }); st.final = d.content; }
  else if (j.type === 'tool.execution_start') emit({ kind: 'tool', name: d.toolName, detail: describeInput(typeof d.arguments === 'string' ? d.arguments.split('\n').slice(0, 2).join(' ') : d.arguments) });
  else if (j.type === 'tool.execution_complete') emit({ kind: 'tool_result', ok: !!d.success, text: short((d.result && d.result.content) || (d.error && d.error.message) || '', 300) });
  else if (/error/i.test(j.type || '') && (d.message || d.error)) st.error = short(d.message || d.error, 500);
}

function runCli(id, opts) {
  const { cwd, onEvent, signal } = opts;
  const r = resolveCli(id);
  if (!r) return Promise.resolve({ ok: false, error: `${CLI[id].label} is not installed. Install it with: ${CLI[id].install}` });
  const { args, stdin } = cliArgs(id, opts);
  return new Promise((resolve) => {
    const env = { ...process.env, ...r.env, NO_COLOR: '1', FORCE_COLOR: '0' };
    if (!r.env.ELECTRON_RUN_AS_NODE) delete env.ELECTRON_RUN_AS_NODE;
    let child;
    try { child = spawn(r.cmd, [...r.pre, ...args], { cwd, env, windowsHide: true, detached: process.platform !== 'win32' }); }
    catch (e) { resolve({ ok: false, error: e.message }); return; }
    const st = { resume: opts.resume || null, final: '', error: null };
    let buf = ''; let errBuf = '';
    const emit = (ev) => { try { onEvent(ev); } catch { /* listener */ } };
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let j = null;
        try { j = JSON.parse(line); } catch { emit({ kind: 'status', text: stripAnsi(line).slice(0, 400) }); continue; }
        try { parseLine(id, j, st, emit); } catch { /* unexpected shape */ }
      }
    });
    child.stderr.on('data', (d) => { errBuf += d.toString('utf8'); if (errBuf.length > 20000) errBuf = errBuf.slice(-20000); });
    const onAbort = () => tools.killTree(child);
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    child.on('error', (e) => { st.error = e.message; });
    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) return resolve({ ok: false, text: st.final, resume: st.resume, error: 'stopped', aborted: true });
      let error = st.error;
      if (!error && code !== 0) {
        const tail = stripAnsi(errBuf).trim().split('\n').slice(-6).join('\n');
        error = tail || `${CLI[id].label} exited with code ${code}`;
        if (/log ?in|auth|unauthori[sz]ed|not signed|credential|401/i.test(tail)) error += `\n\nSign in first: use "Sign in" for ${CLI[id].label} in the agent's Accounts panel.`;
      }
      resolve({ ok: !error, text: st.final, resume: st.resume, error });
    });
    if (stdin !== null) { child.stdin.on('error', () => {}); child.stdin.end(stdin); } else child.stdin.end();
  });
}

// ───────────── API runs ─────────────
const SYSTEM_BASE = (cwd, extra) => [
  'You are a coding agent working inside the Elysius IDE on the user\'s project.',
  `The workspace root is ${cwd}. Every tool path is relative to it.`,
  'Explore with list_dir, search and read_file before changing code. Make focused, minimal edits that match the project\'s style.',
  'When you finish, reply with a short summary of what you changed and anything the user should check.',
  extra || ''
].filter(Boolean).join('\n');

// Models that take output_config.effort, and those where a refusal can fall back server-side.
const EFFORT_RE = /claude-(opus-(5|4-[678])|sonnet-5|fable|mythos|haiku-5)/;
const FALLBACK_RE = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/;

async function runAnthropic(opts) {
  const { key, model, cwd, prompt, onEvent, signal, readOnly, commands, approve, system } = opts;
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: key });
  const history = Array.isArray(opts.resume) ? opts.resume : [];
  const defs = tools.toolset({ readOnly, commands });
  const toolParams = defs.map((d) => ({ name: d.name, description: d.description, input_schema: d.schema, eager_input_streaming: true }));
  history.push({ role: 'user', content: prompt });
  let final = '';
  const m = model || API.anthropic.defaultModel;
  try {
    for (let step = 0; step < 80; step++) {
      if (signal && signal.aborted) break;
      const params = { model: m, max_tokens: 64000, system: SYSTEM_BASE(cwd, system), tools: toolParams, messages: history };
      if (EFFORT_RE.test(m)) params.output_config = { effort: 'high' };
      if (FALLBACK_RE.test(m)) { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default'; }
      const stream = client.beta.messages.stream(params, { signal });
      stream.on('text', (t) => onEvent({ kind: 'text_delta', text: t }));
      const msg = await stream.finalMessage();
      history.push({ role: 'assistant', content: msg.content });
      const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      if (text) { final = text; onEvent({ kind: 'text', text, streamed: true }); }
      if (msg.stop_reason === 'refusal') {
        const why = msg.stop_details && msg.stop_details.explanation;
        return { ok: false, text: final, resume: history, error: 'The model declined this request' + (why ? `: ${why}` : '.') };
      }
      if (msg.stop_reason === 'pause_turn') continue;
      const uses = msg.content.filter((b) => b.type === 'tool_use');
      if (!uses.length) break;
      const results = [];
      for (const u of uses) {
        if (msg.stop_reason === 'max_tokens') { results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'Your output hit max_tokens and this tool input was cut off. Retry with a smaller change (edit_file instead of rewriting whole files).' }); continue; }
        onEvent({ kind: 'tool', name: u.name, detail: describeInput(u.input) });
        const r = await tools.execute(u.name, u.input, { root: cwd, commands, approve, signal, readOnly });
        onEvent({ kind: 'tool_result', ok: r.ok, text: short(r.content, 300) });
        results.push({ type: 'tool_result', tool_use_id: u.id, content: r.content, ...(r.ok ? {} : { is_error: true }) });
      }
      history.push({ role: 'user', content: results });
    }
  } catch (e) {
    repairAnthropic(history);
    if (signal && signal.aborted) return { ok: false, text: final, resume: history, error: 'stopped', aborted: true };
    const status = e && e.status ? `HTTP ${e.status}: ` : '';
    return { ok: false, text: final, resume: history, error: status + ((e && e.message) || String(e)) };
  }
  repairAnthropic(history);
  return { ok: !(signal && signal.aborted), text: final, resume: history, ...(signal && signal.aborted ? { error: 'stopped', aborted: true } : {}) };
}
/** Keep the history replayable after a stop: every tool_use needs a tool_result. */
function repairAnthropic(history) {
  const last = history[history.length - 1];
  if (last && last.role === 'user' && typeof last.content === 'string') { history.pop(); return; } // request never answered
  if (last && last.role === 'assistant' && Array.isArray(last.content)) {
    const uses = last.content.filter((b) => b.type === 'tool_use');
    if (uses.length) history.push({ role: 'user', content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'cancelled by the user' })) });
  }
}

async function runOpenAI(opts) {
  const { key, baseURL, model, cwd, prompt, onEvent, signal, readOnly, commands, approve, system } = opts;
  const OpenAI = require('openai');
  const client = new OpenAI({ apiKey: key || 'none', ...(baseURL ? { baseURL } : {}) });
  const history = Array.isArray(opts.resume) ? opts.resume : [{ role: 'system', content: SYSTEM_BASE(cwd, system) }];
  const defs = tools.toolset({ readOnly, commands });
  const toolParams = defs.map((d) => ({ type: 'function', function: { name: d.name, description: d.description, parameters: d.schema } }));
  history.push({ role: 'user', content: prompt });
  let final = '';
  try {
    for (let step = 0; step < 80; step++) {
      if (signal && signal.aborted) break;
      const res = await client.chat.completions.create({ model: model || API.openai.defaultModel, messages: history, tools: toolParams }, { signal });
      const msg = res.choices[0].message;
      history.push({ role: 'assistant', content: msg.content || null, ...(msg.tool_calls && msg.tool_calls.length ? { tool_calls: msg.tool_calls } : {}) });
      if (msg.content) { final = msg.content; onEvent({ kind: 'text', text: msg.content }); }
      if (msg.refusal) return { ok: false, text: final, resume: history, error: 'The model declined: ' + msg.refusal };
      const calls = msg.tool_calls || [];
      if (!calls.length) break;
      for (const c of calls) {
        let input = null;
        try { input = JSON.parse(c.function.arguments || '{}'); } catch { /* invalid */ }
        onEvent({ kind: 'tool', name: c.function.name, detail: describeInput(input) });
        const r = input ? await tools.execute(c.function.name, input, { root: cwd, commands, approve, signal, readOnly }) : { ok: false, content: 'arguments were not valid JSON. Re-issue the call' };
        onEvent({ kind: 'tool_result', ok: r.ok, text: short(r.content, 300) });
        history.push({ role: 'tool', tool_call_id: c.id, content: r.content });
      }
    }
  } catch (e) {
    repairOpenAI(history);
    if (signal && signal.aborted) return { ok: false, text: final, resume: history, error: 'stopped', aborted: true };
    return { ok: false, text: final, resume: history, error: (e && e.status ? `HTTP ${e.status}: ` : '') + ((e && e.message) || String(e)) };
  }
  repairOpenAI(history);
  return { ok: !(signal && signal.aborted), text: final, resume: history, ...(signal && signal.aborted ? { error: 'stopped', aborted: true } : {}) };
}
function repairOpenAI(history) {
  const last = history[history.length - 1];
  if (last && last.role === 'user') { history.pop(); return; }
  const i = history.map((m) => m.role).lastIndexOf('assistant');
  const a = history[i];
  if (!a || !a.tool_calls) return;
  const answered = new Set(history.slice(i + 1).filter((m) => m.role === 'tool').map((m) => m.tool_call_id));
  for (const c of a.tool_calls) if (!answered.has(c.id)) history.push({ role: 'tool', tool_call_id: c.id, content: 'cancelled by the user' });
}

/**
 * Run one agent turn.
 * opts: { provider, model, cwd, prompt, resume, commands, readOnly, system, signal, onEvent, approve, key, baseURL }
 */
async function runAgent(opts) {
  const o = { commands: 'off', approve: async () => false, onEvent: () => {}, ...opts };
  if (isCli(o.provider)) {
    if (o.readOnly) o.system = [o.system, 'IMPORTANT: this is a read-only step. Do not create, modify or delete any files.'].filter(Boolean).join('\n');
    return runCli(o.provider, { ...o, commands: o.readOnly ? 'off' : o.commands === 'ask' ? 'off' : o.commands });
  }
  if (o.provider === 'anthropic') { if (!o.key) return { ok: false, error: 'No Anthropic API key. Add one in the Accounts panel.' }; return runAnthropic(o); }
  if (o.provider === 'openai') { if (!o.key && !o.baseURL) return { ok: false, error: 'No OpenAI API key. Add one in the Accounts panel.' }; return runOpenAI(o); }
  return { ok: false, error: 'Unknown provider ' + o.provider };
}

module.exports = { CLI, API, PROVIDERS, isCli, isApi, resolveCli, cliStatus, loginSpec, runAgent, cliArgs, parseLine };
