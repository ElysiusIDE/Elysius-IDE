'use strict';
// Workspace tools for API-key agents (Claude API, OpenAI API). The CLIs bring their own tools.
// Every path is model output: it is resolved against the working directory and rejected if it escapes.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { which, run, walk, isBinary, IGNORE_DIRS } = require('../util');

const MAX_OUT = 40000;
const clip = (s, n = MAX_OUT) => (s.length > n ? s.slice(0, n) + `\n… truncated (${s.length - n} more chars)` : s);

const DEFS = [
  {
    name: 'list_dir', description: 'List the entries of a directory in the workspace (directories end with /).',
    schema: { type: 'object', properties: { path: { type: 'string', description: 'Directory relative to the workspace root. Default "."' } }, required: [], additionalProperties: false },
    readOnly: true
  },
  {
    name: 'read_file', description: 'Read a text file. Returns numbered lines. Use offset/limit for long files.',
    schema: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer', description: '1-based first line' }, limit: { type: 'integer', description: 'max lines (default 2000)' } }, required: ['path'], additionalProperties: false },
    readOnly: true
  },
  {
    name: 'search', description: 'Search file contents with a regular expression. Returns path:line: text matches.',
    schema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string', description: 'Directory or file to search. Default "."' }, glob: { type: 'string', description: 'Optional file glob, e.g. "*.js"' } }, required: ['pattern'], additionalProperties: false },
    readOnly: true
  },
  {
    name: 'write_file', description: 'Create or overwrite a file with the given full content.',
    schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false }
  },
  {
    name: 'edit_file', description: 'Replace an exact string in a file. old_string must match exactly once unless replace_all is true.',
    schema: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_string', 'new_string'], additionalProperties: false }
  },
  {
    name: 'run_command', description: 'Run a shell command in the workspace root (build, test, lint). 2 minute timeout. Output is truncated.',
    schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false },
    command: true
  }
];

function toolset({ readOnly = false, commands = 'off' } = {}) {
  return DEFS.filter((d) => (readOnly ? d.readOnly : true) && (d.command ? commands !== 'off' && !readOnly : true));
}

/** Minimal JSON-schema check for the flat schemas above (tool input can arrive truncated). */
function validate(def, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object';
  for (const k of def.schema.required) if (!(k in input)) return `missing required field "${k}"`;
  for (const [k, v] of Object.entries(input)) {
    const p = def.schema.properties[k];
    if (!p) return `unknown field "${k}"`;
    const t = p.type === 'integer' ? Number.isInteger(v) : typeof v === p.type;
    if (!t) return `field "${k}" must be ${p.type}`;
  }
  return null;
}

function resolveIn(root, p) {
  const full = path.resolve(root, p || '.');
  const r = path.relative(root, full);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new Error(`path "${p}" is outside the workspace`);
  return full;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') run('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else { try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } } }
}

function shellRun(cwd, command, signal) {
  return new Promise((resolve) => {
    const env = { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(command, { cwd, env, shell: true, windowsHide: true, detached: process.platform !== 'win32' });
    let out = '';
    const add = (d) => { out += d.toString('utf8'); if (out.length > MAX_OUT * 3) out = out.slice(-MAX_OUT * 2); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const timer = setTimeout(() => { out += '\n[timed out after 120s]'; killTree(child); }, 120000);
    const onAbort = () => killTree(child);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => { out += `\n[${e.message}]`; });
    child.on('close', (code) => { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); resolve(`exit code ${code}\n${clip(out)}`); });
  });
}

async function searchFiles(root, base, pattern, glob) {
  if (which('rg')) {
    const args = ['-n', '--no-heading', '--color', 'never', '-m', '50', '--max-columns', '300'];
    if (glob) args.push('-g', glob);
    args.push('-e', pattern, '--', base);
    const r = await run('rg', args, { cwd: root, timeout: 30000 });
    const lines = r.stdout.split('\n').filter(Boolean).map((l) => (path.isAbsolute(l) ? path.relative(root, l) : l));
    return lines.length ? clip(lines.slice(0, 300).join('\n')) : (r.code > 1 ? r.stderr.trim() : 'no matches');
  }
  let re;
  try { re = new RegExp(pattern); } catch (e) { return 'invalid regex: ' + e.message; }
  const globRe = glob ? new RegExp('^' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$') : null;
  const files = (await fsp.stat(base)).isDirectory() ? await walk(base, { maxFiles: 20000, filter: (_f, n) => !globRe || globRe.test(n) }) : [base];
  const out = [];
  for (const f of files) {
    let buf; try { buf = await fsp.readFile(f); } catch { continue; }
    if (buf.length > 2e6 || isBinary(buf)) continue;
    buf.toString('utf8').split('\n').forEach((l, i) => { if (out.length < 300 && re.test(l)) out.push(`${path.relative(root, f)}:${i + 1}: ${l.slice(0, 300)}`); });
    if (out.length >= 300) break;
  }
  return out.length ? out.join('\n') : 'no matches';
}

/**
 * Execute one tool call. ctx: { root, commands: 'off'|'ask'|'on', approve(command) -> Promise<bool>, signal, readOnly }
 * Returns { ok, content, touched? } — never throws.
 */
async function execute(name, input, ctx) {
  const def = DEFS.find((d) => d.name === name);
  if (!def || !toolset(ctx).includes(def)) return { ok: false, content: `unknown or unavailable tool "${name}"` };
  const bad = validate(def, input);
  if (bad) return { ok: false, content: `invalid input: ${bad}. Re-issue the call with complete arguments.` };
  const root = ctx.root;
  try {
    switch (name) {
      case 'list_dir': {
        const dir = resolveIn(root, input.path);
        const ents = await fsp.readdir(dir, { withFileTypes: true });
        const rows = ents.filter((e) => !(e.isDirectory() && IGNORE_DIRS.has(e.name) && e.name !== '.github'))
          .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name))
          .map((e) => e.name + (e.isDirectory() ? '/' : ''));
        return { ok: true, content: rows.length ? clip(rows.join('\n')) : '(empty)' };
      }
      case 'read_file': {
        const f = resolveIn(root, input.path);
        const buf = await fsp.readFile(f);
        if (isBinary(buf)) return { ok: false, content: 'binary file' };
        const lines = buf.toString('utf8').split('\n');
        const start = Math.max(1, input.offset || 1);
        const lim = Math.min(Math.max(1, input.limit || 2000), 5000);
        const slice = lines.slice(start - 1, start - 1 + lim).map((l, i) => `${String(start + i).padStart(5)}  ${l.length > 2000 ? l.slice(0, 2000) + '…' : l}`);
        const more = start - 1 + lim < lines.length ? `\n… ${lines.length - (start - 1 + lim)} more lines (use offset)` : '';
        return { ok: true, content: clip(slice.join('\n'), 120000) + more };
      }
      case 'search': return { ok: true, content: await searchFiles(root, resolveIn(root, input.path), input.pattern, input.glob) };
      case 'write_file': {
        const f = resolveIn(root, input.path);
        await fsp.mkdir(path.dirname(f), { recursive: true });
        await fsp.writeFile(f, input.content, 'utf8');
        return { ok: true, content: `wrote ${input.content.split('\n').length} lines to ${input.path}`, touched: input.path };
      }
      case 'edit_file': {
        const f = resolveIn(root, input.path);
        const text = await fsp.readFile(f, 'utf8');
        const n = text.split(input.old_string).length - 1;
        if (!input.old_string) return { ok: false, content: 'old_string must not be empty (use write_file to create files)' };
        if (n === 0) return { ok: false, content: 'old_string not found in file — read the file and copy the text exactly' };
        if (n > 1 && !input.replace_all) return { ok: false, content: `old_string matches ${n} times — add surrounding context or set replace_all` };
        const next = input.replace_all ? text.split(input.old_string).join(input.new_string) : text.replace(input.old_string, () => input.new_string);
        await fsp.writeFile(f, next, 'utf8');
        return { ok: true, content: `edited ${input.path} (${input.replace_all ? n : 1} replacement${n > 1 && input.replace_all ? 's' : ''})`, touched: input.path };
      }
      case 'run_command': {
        if (ctx.commands === 'ask' && !(await ctx.approve(input.command))) return { ok: false, content: 'the user declined to run this command' };
        return { ok: true, content: await shellRun(root, input.command, ctx.signal) };
      }
    }
  } catch (e) { return { ok: false, content: e.message }; }
  return { ok: false, content: 'unhandled tool' };
}

module.exports = { toolset, execute, DEFS, killTree };
