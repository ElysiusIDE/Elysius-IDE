'use strict';
const os = require('os');
const { which, run } = require('../util');

module.exports = (core) => {
  const w = () => core.hooks.window;
  return {
    // Is this a weak computer? The window then starts in light mode.
    'app:hardware': async () => { const mem = os.totalmem() / 1073741824; const cores = os.cpus().length; return { memGB: Math.round(mem * 10) / 10, cores, weak: mem <= 4.5 || cores <= 2 }; },
    'app:info': async () => {
      const git = which('git') ? (await run('git', ['--version'])).stdout.trim() : null;
      return {
        platform: process.platform,
        arch: process.arch,
        hostname: os.hostname(),
        user: os.userInfo().username,
        home: os.homedir(),
        dataDir: core.dataDir,
        versions: core.hooks.versions || { node: process.versions.node },
        shell: process.env.SHELL || process.env.COMSPEC || null,
        tools: {
          git, rg: !!which('rg'), ssh: !!which('ssh'), node: !!which('node'), python: !!(which('python3') || which('python')),
          docker: !!which('docker'), cargo: !!which('cargo'), go: !!which('go')
        },
        electron: !!core.hooks.window
      };
    },
    'app:minimize': async () => w() && w().minimize(),
    'app:maximize': async () => w() && w().toggleMaximize(),
    'app:close': async () => w() && w().close(),
    'app:devtools': async () => w() && w().devtools(),
    // no argument toggles; true/false sets. Resolves to the state before the call.
    'app:fullscreen': async (on) => (w() ? w().fullscreen(on) : false),
    'app:openExternal': async (url) => {
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('Only http(s) URLs can be opened');
      if (!core.hooks.openExternal) throw new Error('Not available in this runtime');
      await core.hooks.openExternal(url);
      return true;
    },
    'app:gpu': async () => (core.hooks.gpu ? core.hooks.gpu() : null),
    'app:gpuReset': async () => { if (core.hooks.gpuReset) core.hooks.gpuReset(); return true; },
    'app:logs': async () => core.logs(),
    // Pop-out windows: a tool in its own window that keeps working when the main window is closed.
    'app:popout': async (spec) => {
      if (!core.hooks.popout) throw new Error('Not available in this runtime');
      if (!spec || typeof spec.app !== 'string' || !/^[a-z]+$/.test(spec.app)) throw new Error('Bad window');
      const json = JSON.stringify(spec.state || {});
      if (json.length > 5e6) throw new Error('Window state too large');
      return core.hooks.popout({ app: spec.app, state: JSON.parse(json), title: String(spec.title || ''), width: Number(spec.width) || 0, height: Number(spec.height) || 0, project: typeof spec.project === 'string' ? spec.project : null });
    },
    'app:soloSpec': async (token) => (core.hooks.soloSpec ? core.hooks.soloSpec(token) : null),
    'app:dock': async (spec) => { if (!core.hooks.dock) throw new Error('Not available'); if (!spec || !/^[a-z]+$/.test(spec.app || '')) throw new Error('Bad window'); return core.hooks.dock({ app: spec.app, state: spec.state || {}, title: String(spec.title || '') }); },
    'app:takeOpenPaths': async () => (core.hooks.takeOpenPaths ? core.hooks.takeOpenPaths() : []),
    'app:takeAdopted': async () => (core.hooks.takeAdopted ? core.hooks.takeAdopted() : []),
    'app:openMain': async () => (core.hooks.openMain ? core.hooks.openMain() : false),
    'app:setTitle': async (t) => { if (w() && w().setTitle) w().setTitle(t); return true; },
    'app:log': async (level, message) => { core.log(['info', 'warn', 'error', 'debug'].includes(level) ? level : 'info', String(message).slice(0, 2000), 'UI'); return true; }
  };
};
