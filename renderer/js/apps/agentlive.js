// Live view of an agent at work: the file it is editing as a live diff (what it was → what it is now,
// updated as the agent writes), every file it touched, and the commands it runs. Opens next to the
// agent's window on its own and follows the agent from file to file.
import { h, basename } from '../core/dom.js';
import { call, bus } from '../core/api.js';
import { wm } from '../core/wm.js';
import { loadMonaco } from '../core/docs.js';
import { settings } from '../core/settings.js';
import { transcript } from '../core/agentui.js';

const lives = new Map(); // key -> window

/**
 * The Live window for an agent (opened next to `near` if it is not open yet).
 * Returns an object: file(root, rel, exists), log(ev), turnStarted().
 */
export async function liveFor(key, title, near) {
  let w = lives.get(key);
  if (!w || w.closed) {
    let rect;
    if (near && !near.closed) { const r = wm.worldRect(near); rect = { x: r.x + r.w + 12, y: r.y, w: Math.max(620, Math.round(r.w * 1.2)), h: r.h }; }
    w = await wm.open('agentlive', { state: { key, title }, rect, focus: false });
    lives.set(key, w);
    if (w && near && !near.closed) wm.focus(near);
  }
  for (let i = 0; i < 50 && !(w.instance && w.instance.file); i++) await new Promise((r) => setTimeout(r, 20));
  return w.instance;
}
export const liveOpen = (key) => { const w = lives.get(key); return !!(w && !w.closed); };

export default {
  id: 'agentlive', title: 'Live', icon: 'agent', desc: 'Watch an agent edit files live', size: [860, 560], min: [420, 260], hidden: true,
  async create(win, state) {
    if (state.key && !lives.has(state.key)) lives.set(state.key, win);
    const files = new Map(); // root|rel -> {root, rel, exists, ts, count}
    let current = null; let follow = true;
    win.setTitle(`LIVE · ${state.title || 'agent'}`);
    const list = h('div.lv-files.scroll');
    const followBox = h('input', { type: 'checkbox', checked: true });
    followBox.addEventListener('change', () => { follow = followBox.checked; });
    const fileName = h('span.lv-name', 'waiting for the agent to touch a file…');
    const openBtn = h('button.btn.ghost', { title: 'Open this file in an editor', on: { click: () => current && bus.emit('open-file', joinPath(current.root, current.rel), {}) } }, 'open in editor');
    const host = h('div.lv-diff');
    const log = transcript({ compact: true });
    const logBox = h('div.lv-log', h('div.hdr', 'COMMANDS & TOOLS'), log.el);
    win.body.append(
      h('div.toolbar', h('span.lv-dot'), fileName, h('span.sp'), h('label.chk', { title: 'Jump to each file the agent changes' }, followBox, 'follow'), openBtn),
      h('div.lv-main', h('div.lv-side', h('div.hdr', 'FILES TOUCHED'), list), h('div.lv-center', host, logBox))
    );

    const monaco = await loadMonaco();
    let ed = null; let a = null; let b = null;
    if (monaco) {
      ed = monaco.editor.createDiffEditor(host, { theme: 'phantom', readOnly: true, originalEditable: false, renderSideBySide: false, fontSize: settings.editorFontSize, minimap: { enabled: false }, scrollBeyondLastLine: false, automaticLayout: false, renderOverviewRuler: true });
      win.onResize(() => ed.layout());
    } else host.append(h('pre.lv-fallback.scroll'));

    const sep = (window.phantom && window.phantom.platform === 'win32') ? '\\' : '/';
    function joinPath(root, rel) { return root.replace(/[\\/]+$/, '') + sep + rel.split('/').join(sep); }

    function renderList() {
      list.innerHTML = '';
      for (const f of [...files.values()].sort((x, y) => y.ts - x.ts)) {
        const on = current && f.root === current.root && f.rel === current.rel;
        list.append(h('button.lv-file' + (on ? '.on' : '') + (f.exists ? '' : '.gone'), { title: f.rel, on: { click: () => { followBox.checked = follow = false; show(f); } } },
          h('span.lv-fn', basename(f.rel)), h('span.lv-fd', f.rel.includes('/') ? f.rel.slice(0, f.rel.lastIndexOf('/')) : ''), f.count > 1 ? h('span.lv-n', `×${f.count}`) : null));
      }
    }
    let seq = 0;
    async function show(f) {
      current = f; renderList();
      fileName.textContent = f.rel + (f.exists ? '' : '  (deleted)');
      const my = ++seq;
      const [orig, now] = await Promise.all([
        call('git:fileAt', f.root, './' + f.rel, 'HEAD').catch(() => ''),
        f.exists ? call('fs:read', joinPath(f.root, f.rel)).then((r) => (r.binary ? '(binary file)' : r.content || '')).catch(() => '') : Promise.resolve('')
      ]);
      if (my !== seq) return;
      if (!ed) { host.firstChild.textContent = now; return; }
      const lang = monaco.languages.getLanguages().find((l) => (l.extensions || []).some((e) => f.rel.toLowerCase().endsWith(e)));
      const same = a && b && a.__key === f.root + '|' + f.rel;
      if (!same) {
        const old = [a, b];
        a = monaco.editor.createModel(orig, lang && lang.id); b = monaco.editor.createModel(now, lang && lang.id);
        a.__key = b.__key = f.root + '|' + f.rel;
        ed.setModel({ original: a, modified: b });
        old.forEach((m) => m && m.dispose());
      } else { a.setValue(orig); b.setValue(now); }
      ed.layout();
      // Scroll to the most recent change.
      setTimeout(() => { const ch = ed.getLineChanges() || []; const last = ch[ch.length - 1]; if (last) ed.getModifiedEditor().revealLineInCenter(Math.max(1, last.modifiedStartLineNumber)); }, 60);
    }
    let pulseT = 0;
    const api = {
      file(root, rel, exists) {
        const k = root + '|' + rel;
        const f = files.get(k) || { root, rel, count: 0 };
        Object.assign(f, { exists, ts: Date.now(), count: f.count + 1 });
        files.set(k, f);
        win.el.classList.add('lv-active'); clearTimeout(pulseT); pulseT = setTimeout(() => win.el.classList.remove('lv-active'), 1500);
        win.setBadge(String(files.size));
        if (follow || !current) show(f); else if (current && current.root === root && current.rel === rel) show(f); else renderList();
      },
      log(ev) { if (['tool', 'tool_result', 'error', 'status'].includes(ev.kind)) log.push(ev); },
      turnStarted() { log.push({ kind: 'status', text: `— new turn ${new Date().toTimeString().slice(0, 8)} —` }); }
    };
    return {
      ...api,
      serialize: () => ({ key: state.key, title: state.title }),
      destroy() { lives.delete(state.key); if (ed) ed.dispose(); if (a) a.dispose(); if (b) b.dispose(); }
    };
  }
};
