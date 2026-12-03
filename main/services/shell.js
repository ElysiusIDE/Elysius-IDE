'use strict';
// Windows Explorer integration: "Open with Elysius IDE" on the right-click menu of every file, every
// folder and a folder's empty background. Stored under HKEY_CURRENT_USER (this user only, no
// administrator rights). Explorer then starts Elysius IDE with the path, and a running Elysius
// IDE receives it (see main.js "second-instance").
const { run } = require('../util');

const LABEL = 'Open with Elysius IDE';
const VERB = 'ElysiusIDE';
// The three places Explorer looks for right-click verbs, with the placeholder it fills in.
const PLACES = [
  { key: 'Software\\Classes\\*\\shell', arg: '%1', what: 'files' },
  { key: 'Software\\Classes\\Directory\\shell', arg: '%1', what: 'folders' },
  { key: 'Software\\Classes\\Directory\\Background\\shell', arg: '%V', what: 'folder background' }
];

module.exports = (core) => {
  const supported = () => process.platform === 'win32' && !!core.hooks.launchCommand;
  // Tests point this at a scratch key instead of HKCU\Software\Classes.
  const base = (place) => (core.shellRegistryRoot ? `${core.shellRegistryRoot}\\${place.what.replace(/\s/g, '')}` : `HKCU\\${place.key}`);
  const reg = (args) => run('reg', args, { timeout: 15000 });
  const quote = (s) => `"${String(s).replace(/"/g, '')}"`;

  function command(arg) {
    const c = core.hooks.launchCommand();
    return [c.exe, ...c.args, arg].map(quote).join(' ');
  }

  async function status() {
    if (!supported()) return { supported: false, installed: false, reason: process.platform === 'win32' ? 'Not available in this runtime' : 'Explorer integration is for Windows' };
    // Read through PowerShell as UTF-8: reg.exe prints in the console code page, which mangles
    // non-English folder names (and would make every check look out of date).
    const keys = PLACES.map((p) => `${base(p)}\\${VERB}\\command`.replace(/^HKCU\\/, 'HKCU:\\'));
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; foreach ($k in @(${keys.map((k) => `'${k.replace(/'/g, "''")}'`).join(',')})) { $i = Get-Item -LiteralPath $k -ErrorAction SilentlyContinue; if ($i) { 'V:' + $i.GetValue('') } else { 'MISSING' } }`;
    const r = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20000, encoding: 'utf8' });
    const lines = r.stdout.split(/\r?\n/).filter((l) => l === 'MISSING' || l.startsWith('V:'));
    const states = PLACES.map((p, i) => {
      const l = lines[i] || 'MISSING';
      const cur = l.startsWith('V:') ? l.slice(2).trim() : null;
      return { what: p.what, installed: cur !== null, current: cur, expected: command(p.arg) };
    });
    const installed = states.every((s) => s.installed);
    return { supported: true, installed, partial: !installed && states.some((s) => s.installed), stale: installed && states.some((s) => s.current !== s.expected), places: states };
  }

  return {
    'shell:status': status,
    'shell:register': async () => {
      if (!supported()) throw new Error('Explorer integration is only available in the Windows desktop app');
      const icon = core.hooks.launchCommand().exe;
      for (const p of PLACES) {
        const k = `${base(p)}\\${VERB}`;
        for (const args of [
          ['add', k, '/ve', '/d', LABEL, '/f'],
          ['add', k, '/v', 'Icon', '/d', `"${icon}",0`, '/f'],
          ['add', `${k}\\command`, '/ve', '/d', command(p.arg), '/f']
        ]) {
          const r = await reg(args);
          if (r.code !== 0) throw new Error(`Windows refused to add the menu entry: ${(r.stderr || r.stdout).trim()}`);
        }
      }
      core.event('APP', 'added "Open with Elysius IDE" to the Explorer right-click menu');
      return status();
    },
    'shell:unregister': async () => {
      if (!supported()) return status();
      for (const p of PLACES) await reg(['delete', `${base(p)}\\${VERB}`, '/f']);
      core.event('APP', 'removed "Open with Elysius IDE" from the Explorer right-click menu');
      return status();
    }
  };
};
