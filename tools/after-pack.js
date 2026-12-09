'use strict';
// electron-builder hook: drops Electron files this app never uses (about 27 MB before compression).
const fs = require('fs');
const path = require('path');
exports.default = async function afterPack(ctx) {
  const root = ctx.appOutDir;
  for (const f of ['dxcompiler.dll', 'dxil.dll', path.join('resources', 'default_app.asar')]) {
    try { fs.rmSync(path.join(root, f), { force: true }); } catch { /* already gone */ }
  }
};
