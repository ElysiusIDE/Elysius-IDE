'use strict';
// Debug Adapter Protocol client: one debugger front-end for every language that has a debug
// adapter (the protocol VS Code uses). Elysius IDE ships adapters configs for:
//   Python  debugpy        (python -m debugpy.adapter, stdio)
//   C/C++/Rust  lldb-dap / lldb-vscode, or gdb 14+ (gdb -i dap), stdio
//   Go      Delve          (dlv dap, TCP)
//   C#/.NET netcoredbg     (--interpreter=vscode, stdio)
// A session translates DAP into the events and calls Elysius IDE's Debugger window already uses.
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { which, run } = require('../util');

/** Content-Length framed JSON over a duplex stream pair. */
class Wire {
  constructor(input, output, onMessage) {
    this.out = output; this.buf = Buffer.alloc(0);
    input.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      for (;;) {
        const sep = this.buf.indexOf('\r\n\r\n');
        if (sep < 0) return;
        const m = /Content-Length:\s*(\d+)/i.exec(this.buf.slice(0, sep).toString('ascii'));
        if (!m) { this.buf = this.buf.slice(sep + 4); continue; }
        const len = Number(m[1]);
        if (this.buf.length < sep + 4 + len) return;
        const body = this.buf.slice(sep + 4, sep + 4 + len).toString('utf8');
        this.buf = this.buf.slice(sep + 4 + len);
        try { onMessage(JSON.parse(body)); } catch { /* bad frame */ }
      }
    });
  }
  send(msg) { const b = Buffer.from(JSON.stringify(msg), 'utf8'); this.out.write(`Content-Length: ${b.length}\r\n\r\n`); this.out.write(b); }
}

const LANGS = {
  python: { label: 'Python', ext: /\.pyw?$/i },
  c: { label: 'C', ext: /\.c$/i },
  cpp: { label: 'C++', ext: /\.(cpp|cc|cxx|c\+\+)$/i },
  rust: { label: 'Rust', ext: /\.rs$/i },
  go: { label: 'Go', ext: /\.go$/i },
  csharp: { label: 'C#', ext: /\.(cs|csproj|fsproj)$/i },
  native: { label: 'native program', ext: /\.(exe|out)$/i }
};
function languageOf(file) { for (const [id, l] of Object.entries(LANGS)) if (l.ext.test(file)) return id; return null; }

const exe = (p) => (process.platform === 'win32' && !/\.exe$/i.test(p) ? p + '.exe' : p);
function upFind(start, names, stop) {
  let dir = start;
  for (let i = 0; i < 12; i++) {
    for (const n of names) {
      if (n.startsWith('*.')) { try { const hit = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith(n.slice(1))); if (hit) return path.join(dir, hit); } catch { /* unreadable */ } }
      else if (fs.existsSync(path.join(dir, n))) return path.join(dir, n);
    }
    const up = path.dirname(dir);
    if (up === dir || (stop && dir === stop)) break;
    dir = up;
  }
  return null;
}
const missing = (tool, how) => new Error(`${tool} is not installed (or not on PATH). ${how}`);

/** Native (C/C++/Rust) debug adapter: lldb-dap preferred, then gdb 14+. */
async function nativeAdapter() {
  for (const n of ['lldb-dap', 'lldb-vscode']) { const p = which(n); if (p) return { cmd: p, args: [], kind: 'lldb' }; }
  const gdb = which('gdb');
  if (gdb) {
    const v = await run(gdb, ['--version'], { timeout: 8000 });
    const major = Number((/GNU gdb[^\d]*(\d+)/.exec(v.stdout) || [])[1] || 0);
    if (major >= 14) return { cmd: gdb, args: ['-i', 'dap', '-q'], kind: 'gdb' };
    throw new Error(`gdb ${major || '?'} found, but debugging through it needs gdb 14 or newer (or install LLDB, which provides lldb-dap).`);
  }
  throw missing('A native debugger (lldb-dap or gdb 14+)', process.platform === 'win32' ? 'Install LLVM (winget install LLVM.LLVM) for lldb-dap, or MSYS2 gdb.' : 'Install lldb or gdb with your package manager.');
}

/**
 * Work out how to debug `program`: build it if needed, pick the adapter and the launch arguments.
 * Returns { lang, adapter: {cmd, args, tcp?}, launch, build? } or throws an actionable error.
 */
async function plan({ program, cwd, args = [], stopOnEntry = false, emit }) {
  const lang = languageOf(program);
  if (!lang) throw new Error(`No debugger for ${path.basename(program)}. Supported: JavaScript, Python, C, C++, Rust, Go, C#.`);
  const say = (t) => emit && emit(t);
  if (lang === 'python') {
    // The default interpreter if it has debugpy; otherwise any other installed Python that does.
    const cands = [];
    const add = (p) => { if (p && !cands.some((c) => c.toLowerCase() === p.toLowerCase())) cands.push(p); };
    add(which('python')); add(which('python3'));
    if (process.platform === 'win32' && which('py')) {
      const l = await run(which('py'), ['-0p'], { timeout: 10000 });
      for (const m of l.stdout.matchAll(/([A-Za-z]:\\[^\r\n]*?python(w)?\.exe)/gi)) add(m[1].trim());
    }
    const alias = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'python.exe') : '';
    // Microsoft Store Python is an app-execution alias: existsSync says no, but it runs.
    if (alias) { try { fs.lstatSync(alias); add(alias); } catch { /* not installed */ } }
    if (!cands.length) throw missing('Python', 'Install it from python.org.');
    let py = null;
    for (const c of cands) { if ((await run(c, ['-c', 'import debugpy'], { timeout: 15000 })).code === 0) { py = c; break; } }
    if (!py) throw new Error(`The Python debugger (debugpy) is not installed. Install it with:\n  "${cands[0]}" -m pip install debugpy`);
    if (py !== cands[0]) say(`using ${py} (debugpy is installed there, not for ${cands[0]})`);
    return { lang, adapter: { cmd: py, args: ['-m', 'debugpy.adapter'] }, launch: { type: 'python', request: 'launch', name: 'Elysius IDE', program, cwd, args, console: 'internalConsole', stopOnEntry, justMyCode: true, python: [py], redirectOutput: true } };
  }
  if (lang === 'go') {
    const dlv = which('dlv');
    if (!dlv) throw missing('Delve (dlv)', 'Install it with: go install github.com/go-delve/delve/cmd/dlv@latest');
    return { lang, adapter: { cmd: dlv, args: ['dap', '--listen=127.0.0.1:0'], tcp: true }, launch: { type: 'go', request: 'launch', name: 'Elysius IDE', mode: 'debug', program: path.dirname(program), cwd, args, stopOnEntry } };
  }
  if (lang === 'csharp') {
    const dbg = which('netcoredbg');
    if (!dbg) throw missing('netcoredbg', 'Download it from github.com/Samsung/netcoredbg/releases and put it on PATH.');
    const dotnet = which('dotnet');
    if (!dotnet) throw missing('The .NET SDK', 'Install it from dot.net.');
    const proj = /\.(cs|fs)proj$/i.test(program) ? program : upFind(path.dirname(program), ['*.csproj', '*.fsproj'], cwd);
    if (!proj) throw new Error('No .csproj found next to this file or above it.');
    say(`$ dotnet build ${path.basename(proj)} -c Debug`);
    const b = await run(dotnet, ['build', proj, '-c', 'Debug', '-nologo', '-v', 'q'], { cwd: path.dirname(proj), timeout: 300000 });
    if (b.code !== 0) throw new Error('Build failed:\n' + (b.stdout + b.stderr).trim().split('\n').slice(-25).join('\n'));
    const dll = ((b.stdout.match(/->\s*(.+\.dll)\s*$/gm) || []).pop() || '').replace(/^->\s*/, '').trim();
    if (!dll || !fs.existsSync(dll)) throw new Error('Built, but could not find the output .dll in the build log.');
    return { lang, adapter: { cmd: dbg, args: ['--interpreter=vscode'] }, launch: { type: 'coreclr', request: 'launch', name: 'Elysius IDE', program: dll, cwd: path.dirname(proj), args, stopAtEntry: stopOnEntry } };
  }
  // C / C++ / Rust / ready-made executables: build with debug info, then a native adapter.
  const adapter = await nativeAdapter();
  let binary = program;
  if (lang === 'rust') {
    const toml = upFind(path.dirname(program), ['Cargo.toml'], null);
    if (toml) {
      const cargo = which('cargo'); if (!cargo) throw missing('cargo', 'Install Rust from rustup.rs.');
      say('$ cargo build');
      const b = await run(cargo, ['build', '--message-format=short'], { cwd: path.dirname(toml), timeout: 600000 });
      if (b.code !== 0) throw new Error('cargo build failed:\n' + b.stderr.trim().split('\n').slice(-25).join('\n'));
      const name = (/^\s*name\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(toml, 'utf8')) || [])[1];
      binary = exe(path.join(path.dirname(toml), 'target', 'debug', name || path.basename(path.dirname(toml))));
    } else {
      const rustc = which('rustc'); if (!rustc) throw missing('rustc', 'Install Rust from rustup.rs.');
      binary = exe(path.join(os.tmpdir(), `phantom-dbg-${path.basename(program, '.rs')}`));
      say(`$ rustc -g ${path.basename(program)}`);
      const b = await run(rustc, ['-g', '-C', 'opt-level=0', program, '-o', binary], { cwd, timeout: 300000 });
      if (b.code !== 0) throw new Error('rustc failed:\n' + b.stderr.trim().split('\n').slice(-25).join('\n'));
    }
  } else if (lang === 'c' || lang === 'cpp') {
    const cc = lang === 'c' ? (which('gcc') || which('clang') || which('cc')) : (which('g++') || which('clang++') || which('c++'));
    if (!cc) throw missing(lang === 'c' ? 'A C compiler (gcc or clang)' : 'A C++ compiler (g++ or clang++)', process.platform === 'win32' ? 'Install MSYS2 (mingw-w64) or LLVM.' : 'Install build-essential / Xcode tools.');
    binary = exe(path.join(os.tmpdir(), `phantom-dbg-${path.basename(program).replace(/\.\w+$/, '')}`));
    say(`$ ${path.basename(cc)} -g -O0 ${path.basename(program)}`);
    const b = await run(cc, ['-g', '-O0', program, '-o', binary], { cwd, timeout: 300000 });
    if (b.code !== 0) throw new Error('Compile failed:\n' + (b.stderr || b.stdout).trim().split('\n').slice(-25).join('\n'));
  }
  const launch = adapter.kind === 'gdb'
    ? { name: 'Elysius IDE', program: binary, args, cwd, stopAtBeginningOfMainSubprogram: stopOnEntry }
    : { type: 'lldb', request: 'launch', name: 'Elysius IDE', program: binary, args, cwd, stopOnEntry };
  return { lang, adapter, launch };
}

/** One debugging session over DAP, presenting Elysius IDE's debugger interface. */
class DapSession {
  constructor(id, core) {
    this.id = id; this.core = core; this.seq = 1; this.pending = new Map();
    this.caps = {}; this.threadId = null; this.ended = false; this.listeners = new Map();
    this.frames = []; this.exceptionFilters = [];
  }
  emit(channel, payload) { this.core.emit(channel, { id: this.id, ...payload }); }
  out(data, stream = 'out') { this.emit('debug:output', { stream, data: data.endsWith('\n') ? data : data + '\n' }); }

  async start(p, breakpoints) {
    this.lang = p.lang;
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    this.proc = spawn(p.adapter.cmd, p.adapter.args, { cwd: p.launch.cwd, env, windowsHide: true });
    this.proc.on('exit', (code) => { if (!this.ended) this.end(code); });
    this.proc.stderr.on('data', (d) => { const t = d.toString(); if (!/^\s*$/.test(t)) this.out(t, 'err'); });
    this.proc.on('error', (e) => this.out(`[elysius] ${e.message}`, 'err'));
    if (p.adapter.tcp) {
      const port = await new Promise((resolve, reject) => {
        let buf = ''; const t = setTimeout(() => reject(new Error('The debug adapter did not start')), 20000);
        this.proc.stdout.on('data', (d) => { buf += d.toString(); const m = /listening at:?\s*\[?([\d.:a-f]+?)\]?:(\d+)/i.exec(buf); if (m) { clearTimeout(t); resolve(Number(m[2])); } });
      });
      this.sock = net.connect({ host: '127.0.0.1', port });
      await new Promise((resolve, reject) => { this.sock.once('connect', resolve); this.sock.once('error', reject); });
      this.wire = new Wire(this.sock, this.sock, (m) => this.onMessage(m));
    } else this.wire = new Wire(this.proc.stdout, this.proc.stdin, (m) => this.onMessage(m));

    this.caps = (await this.request('initialize', { clientID: 'phantom', clientName: 'Elysius IDE', adapterID: p.launch.type || p.lang, locale: 'en', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path', supportsVariableType: true, supportsRunInTerminalRequest: false })) || {};
    this.exceptionFilters = (this.caps.exceptionBreakpointFilters || []).map((f) => f.filter);
    const initialized = this.waitEvent('initialized', 20000);
    // Many adapters only answer "launch" after configurationDone, so it is not awaited yet.
    const launched = this.request('launch', p.launch);
    launched.catch(() => {});
    await initialized;
    for (const [file, lines] of breakpoints) await this.setBreakpoints(file, lines).catch(() => {});
    await this.setExceptions('uncaught').catch(() => {});
    if (this.caps.supportsConfigurationDoneRequest !== false) await this.request('configurationDone', {}).catch(() => {});
    await Promise.race([launched, new Promise((r) => setTimeout(r, 15000))]);
  }

  request(command, args) {
    return new Promise((resolve, reject) => {
      if (this.ended) return reject(new Error('The debug session has ended'));
      const seq = this.seq++;
      this.pending.set(seq, { resolve, reject, command });
      this.wire.send({ seq, type: 'request', command, arguments: args });
    });
  }
  waitEvent(name, ms) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.listeners.delete(name); reject(new Error(`The debugger did not send "${name}"`)); }, ms);
      this.listeners.set(name, (b) => { clearTimeout(t); resolve(b); });
    });
  }

  onMessage(m) {
    if (m.type === 'response') {
      const p = this.pending.get(m.request_seq); if (!p) return;
      this.pending.delete(m.request_seq);
      if (m.success) p.resolve(m.body || {}); else p.reject(new Error((m.body && m.body.error && m.body.error.format) || m.message || `${p.command} failed`));
      return;
    }
    if (m.type === 'request') { // reverse requests (runInTerminal…) are declined
      this.wire.send({ seq: this.seq++, type: 'response', request_seq: m.seq, command: m.command, success: false, message: 'not supported' });
      return;
    }
    if (m.type !== 'event') return;
    const b = m.body || {};
    const l = this.listeners.get(m.event); if (l) { this.listeners.delete(m.event); l(b); }
    switch (m.event) {
      case 'output': {
        if (b.category === 'telemetry') return;
        // Adapters send program output in fragments; pass it on in whole lines.
        const stream = b.category === 'stderr' ? 'err' : b.category === 'console' || b.category === 'important' ? 'console' : 'out';
        this.obuf = this.obuf || {}; this.otimer = this.otimer || {};
        this.obuf[stream] = (this.obuf[stream] || '') + String(b.output || '');
        const nl = this.obuf[stream].lastIndexOf('\n');
        if (nl >= 0) { const data = this.obuf[stream].slice(0, nl + 1); this.obuf[stream] = this.obuf[stream].slice(nl + 1); this.emit('debug:output', { stream, data }); }
        clearTimeout(this.otimer[stream]);
        if (this.obuf[stream]) this.otimer[stream] = setTimeout(() => { const data = this.obuf[stream]; this.obuf[stream] = ''; if (data) this.emit('debug:output', { stream, data }); }, 120);
        return;
      }
      case 'stopped': this.onStopped(b).catch((e) => this.out(`[elysius] ${e.message}`, 'err')); return;
      case 'continued': this.frames = []; this.emit('debug:resumed', {}); return;
      case 'exited': this.exitCode = b.exitCode; return;
      case 'terminated': this.end(this.exitCode); return;
      default:
    }
  }

  async onStopped(b) {
    this.threadId = b.threadId || this.threadId || ((await this.request('threads', {})).threads || [{}])[0].id;
    const st = await this.request('stackTrace', { threadId: this.threadId, startFrame: 0, levels: 40 });
    const frames = await Promise.all((st.stackFrames || []).map(async (f, i) => {
      let scopes = [];
      if (i < 12) {
        try {
          scopes = ((await this.request('scopes', { frameId: f.id })).scopes || []).map((s) => {
            const n = String(s.name || '').toLowerCase();
            const type = /^local/.test(n) ? 'local' : /^global/.test(n) ? 'global' : /^(argument|param)/.test(n) ? 'local' : n || 'scope';
            return { type, name: /^(locals?|globals?)$/i.test(s.name) ? '' : s.name, objectId: s.variablesReference ? 'v:' + s.variablesReference : null };
          });
        } catch { /* frame without scopes */ }
      }
      return { id: f.id, fn: f.name || '(unknown)', url: (f.source && (f.source.path || f.source.name)) || '', file: f.source && f.source.path ? f.source.path : null, line: f.line || 0, column: f.column || 1, scopes };
    }));
    this.frames = frames;
    const reason = { breakpoint: 'breakpoint', step: 'step', exception: 'exception', pause: 'pause', entry: 'entry', 'function breakpoint': 'breakpoint' }[b.reason] || b.reason || 'pause';
    this.emit('debug:paused', { reason: reason + (b.text ? `: ${b.text}` : '') + (b.description && b.reason === 'exception' ? ` — ${b.description}` : ''), frames, hit: [] });
  }

  async setBreakpoints(file, lines) {
    return this.request('setBreakpoints', { source: { path: file, name: path.basename(file) }, breakpoints: [...lines].map((line) => ({ line })), sourceModified: false });
  }
  async setExceptions(state) {
    const f = this.exceptionFilters;
    const pick = state === 'all' ? f : state === 'uncaught' ? f.filter((x) => /uncaught|unhandled|user-unhandled|panic|cpp_throw|rust_panic/i.test(x)) : [];
    return this.request('setExceptionBreakpoints', { filters: pick });
  }
  async thread() { if (this.threadId) return this.threadId; const t = (await this.request('threads', {})).threads || []; this.threadId = t[0] && t[0].id; return this.threadId; }
  async resume() { await this.request('continue', { threadId: await this.thread() }); this.emit('debug:resumed', {}); }
  async pause() { await this.request('pause', { threadId: await this.thread() }); }
  async step(kind) { await this.request({ over: 'next', into: 'stepIn', out: 'stepOut' }[kind], { threadId: await this.thread() }); }
  async properties(objectId) {
    const ref = Number(String(objectId).replace(/^v:/, ''));
    const r = await this.request('variables', { variablesReference: ref });
    return (r.variables || []).slice(0, 500).map((v) => ({ name: v.name, type: v.type || '', value: v.value, objectId: v.variablesReference ? 'v:' + v.variablesReference : null }));
  }
  async evaluate(frameId, expression) {
    try {
      const r = await this.request('evaluate', { expression: String(expression), frameId: frameId || (this.frames[0] && this.frames[0].id), context: 'repl' });
      return { value: r.result, type: r.type || '', objectId: r.variablesReference ? 'v:' + r.variablesReference : null };
    } catch (e) { return { error: e.message }; }
  }
  async stop() {
    if (this.ended) return;
    try { await Promise.race([this.request('disconnect', { terminateDebuggee: true }), new Promise((r) => setTimeout(r, 2500))]); } catch { /* already gone */ }
    this.end(this.exitCode);
  }
  end(code) {
    if (this.ended) return;
    this.ended = true;
    for (const p of this.pending.values()) p.reject(new Error('The debug session ended'));
    this.pending.clear();
    try { this.sock && this.sock.destroy(); } catch { /* closed */ }
    if (this.proc && this.proc.exitCode === null) {
      if (process.platform === 'win32') run('taskkill', ['/pid', String(this.proc.pid), '/T', '/F']); else try { this.proc.kill('SIGKILL'); } catch { /* gone */ }
    }
    this.emit('debug:ended', { code: code === undefined ? null : code });
    this.core.event('DEBUG', `${LANGS[this.lang] ? LANGS[this.lang].label : ''} session #${this.id} ended`);
  }
}

module.exports = { plan, DapSession, languageOf, LANGS };
