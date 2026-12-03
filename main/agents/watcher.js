'use strict';
// Watches an agent's working folder while it runs, so Elysius IDE can show its edits live, whatever the
// agent is (a vendor CLI writes files itself; we only see the result on disk).
const fs = require('fs');
const path = require('path');

const SKIP = /(^|\/)(\.git|node_modules|\.venv|venv|__pycache__|\.next|dist|build|out|target|\.cache)(\/|$)/;

/** Calls onChange(rel, exists) for each file that changes under dir (debounced per file). Returns stop(). */
function watchTree(dir, onChange, { delay = 120 } = {}) {
  const timers = new Map();
  let w = null;
  const fire = (rel) => {
    timers.delete(rel);
    let st = null;
    try { st = fs.statSync(path.join(dir, rel)); } catch { /* deleted */ }
    if (st && !st.isFile()) return;
    try { onChange(rel, !!st); } catch { /* listener */ }
  };
  try {
    w = fs.watch(dir, { recursive: true }, (_ev, name) => {
      if (!name) return;
      const rel = String(name).split(path.sep).join('/');
      if (SKIP.test(rel) || /(^|\/)\.[^/]*\.(tmp|swp)$|~$|\.phantom-/.test(rel)) return;
      clearTimeout(timers.get(rel));
      timers.set(rel, setTimeout(() => fire(rel), delay));
    });
    w.on('error', () => {});
  } catch { return () => {}; }
  return () => { for (const t of timers.values()) clearTimeout(t); timers.clear(); try { w.close(); } catch { /* closed */ } };
}

module.exports = { watchTree };
