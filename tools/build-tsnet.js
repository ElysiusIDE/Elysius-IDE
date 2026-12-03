'use strict';
// Builds the bundled Tailscale helper into main/bin/. Needs Go (go.dev/dl); set GO to use a
// particular go executable. Usage: node tools/build-tsnet.js
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, 'tsnet-helper');
const outDir = path.join(__dirname, '..', 'main', 'bin');
const go = process.env.GO || 'go';
const exe = process.platform === 'win32' ? '.exe' : '';
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `elysius-tsnet${exe}`);
const env = { ...process.env, CGO_ENABLED: '0', GOTOOLCHAIN: 'local' };
const run = (...a) => execFileSync(go, a, { cwd: src, env, stdio: 'inherit' });
run('mod', 'tidy');
run('build', '-trimpath', '-ldflags=-s -w', '-o', out, '.');
console.log(`built ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
