// The keyboard scheme, in one place. One rule per modifier, so the keys are guessable:
//   Alt + letter        open (or go to) a tool, by its first letter. Shift adds a new one.
//   Ctrl + Shift + key  move between windows: A/D/W/S like a game, F free look, T reopen, N duplicate
//   Ctrl + Alt + key    arrange: snap, workspaces, tile, layouts, show desktop
//   Ctrl + key          the usual file/app basics (N new, S save, F find, P go to file, O open folder)
//   F-keys              run and debug, as in Visual Studio; F1 shows this sheet
import { h, esc } from './dom.js';
import { wm } from './wm.js';
import { project } from './project.js';

/** Alt + letter → tool. Chosen so the letter is the first letter of the tool's name. */
export const TOOL_KEYS = {
  C: ['editor', 'Code editor'], T: ['terminal', 'Terminal'], E: ['explorer', 'Explorer'], F: ['search', 'Find in files'],
  G: ['git', 'Git'], D: ['debug', 'Debugger'], B: ['build', 'Build tasks'], U: ['tests', 'Unit tests'],
  A: ['agent', 'Agent'], M: ['orchestra', 'Multi-agent team'], P: ['preview', 'Preview'], W: ['web', 'Web app'],
  O: ['native', 'Other program (desktop app)'], I: ['api', 'API tester'], S: ['sysmon', 'System monitor'],
  N: ['net', 'Network'], L: ['logs', 'Logs'], K: ['db', 'Database'], H: ['ssh', 'SSH hosts'], V: ['events', 'Events'],
  R: ['procs', 'Running processes'], J: ['json', 'JSON viewer'], Y: ['arch', 'Architecture graph'], X: ['audit', 'Security audit']
};

/** Alt+letter: go to the most recent window of that tool on this workspace, or open one (Shift: always a new one). */
export function toolKey(letter, fresh) {
  const t = TOOL_KEYS[letter];
  if (!t || !wm.apps.has(t[0])) return false;
  const id = t[0];
  const w = fresh ? null : wm.recent(id);
  if (w) { wm.restore(w); wm.focus(w); wm.reveal(w); }
  else wm.open(id, id === 'terminal' ? { state: { cwd: project.root } } : {});
  return true;
}

// ───────── reopen closed windows (Ctrl+Shift+T) ─────────
const closed = [];
export function rememberClosed(win) {
  if (!win || ['agentlive', 'diff'].includes(win.app.id)) return;
  let state = {};
  try { state = win.instance && win.instance.serialize ? win.instance.serialize() : {}; } catch { /* none */ }
  closed.push({ app: win.app.id, state, rect: { ...win.rect }, ws: win.ws });
  if (closed.length > 20) closed.shift();
}
export function reopenClosed() {
  const c = closed.pop();
  if (!c) return false;
  wm.open(c.app, { state: c.state, rect: c.rect, workspace: c.ws === wm.active ? c.ws : wm.active });
  return true;
}

// ───────── the cheat sheet (F1) ─────────
export const GROUPS = [
  ['Everyday', 'the usual keys, as in most apps', [
    ['F1', 'this list of shortcuts'], ['Ctrl+Shift+P', 'command palette — find any command by typing'], ['Ctrl+P', 'go to a file'],
    ['Ctrl+N', 'new file'], ['Ctrl+S', 'save'], ['Ctrl+O', 'open a folder'], ['Ctrl+,', 'settings'],
    ['F10  or  Alt', 'menu bar (then ← → ↑ ↓, Enter)'], ['Shift+F10', 'menu of the current window'], ['F11', 'full screen']
  ]],
  ['Open a tool', 'Alt + the first letter of its name · add Shift for a new window', null],
  ['Move between windows', 'Ctrl+Shift + a key', [
    ['Ctrl+Shift+A / D', 'window on the left / right'], ['Ctrl+Shift+W / S', 'window above / below'], ['Ctrl+Shift+F', 'free look: drag the plane, wheel zooms'],
    ['Ctrl+Shift+T', 'reopen the last closed window'], ['Ctrl+Shift+N', 'new window like this one'],
    ['Ctrl+Tab', 'switch window (hold Ctrl)'], ['Ctrl+1 … 9', 'window 1 … 9 (numbers on the taskbar)'], ['Ctrl+W', 'close window']
  ]],
  ['Arrange', 'Ctrl+Alt + a key', [
    ['Ctrl+Alt+← → ↑ ↓', 'snap: halves, quarters, maximize, restore (also Ctrl+arrows)'], ['Ctrl+Alt+1 … 9', 'go to workspace (Shift: move the window there)'],
    ['Ctrl+Alt+T', 'tile windows'], ['Ctrl+Alt+D', 'show desktop'], ['Ctrl+Alt+C', 'keep only the code (close other windows)'],
    ['Ctrl+Alt+L', 'save layout'], ['Ctrl+Alt+Home', 'back to the start of the plane'],
    ['Ctrl+Alt+B', 'new empty board (add Shift: from the windows on screen)'], ['Ctrl+Alt+PgDn / PgUp', 'next / previous board'], ['Ctrl+Alt+Shift+arrows', 'pan by a screen']
  ]],
  ['Run & debug', 'function keys, as in Visual Studio', [
    ['F5', 'run with the debugger (or continue)'], ['Ctrl+F5', 'run without debugging'], ['Shift+F5', 'stop'], ['Ctrl+Shift+F5', 'restart'],
    ['F9', 'toggle breakpoint'], ['F10', 'step over (while debugging)'], ['F11', 'step into (while debugging)'], ['Shift+F11', 'step out']
  ]],
  ['In the editor', '', [
    ['Ctrl+F', 'find'], ['Ctrl+H', 'replace'], ['Ctrl+\\', 'split'], ['F2', 'rename the file'], ['Ctrl+F4', 'close tab'], ['Ctrl+PgUp / PgDn', 'previous / next tab']
  ]],
  ['Dialogs & menus', '', [
    ['← → ↑ ↓', 'move'], ['Enter / Space', 'choose'], ['underlined letter', 'press that button'], ['Esc', 'cancel / close']
  ]]
];

let sheet = null;
export function showShortcuts() {
  if (sheet) { sheet.remove(); sheet = null; return; }
  const q = h('input.inp.ks-q', { placeholder: 'Filter shortcuts…', spellcheck: false });
  const body = h('div.ks-body.scroll');
  const kbd = (k) => k.split(/(\s+or\s+|\s*\/\s*|\s+…\s+)/).map((p) => (/^\s*(or|\/|…)\s*$/.test(p) ? `<span class="ks-sep">${esc(p.trim())}</span>` : p.split('+').map((x) => `<kbd>${esc(x.trim())}</kbd>`).join('<i>+</i>'))).join(' ');
  const render = () => {
    const f = q.value.trim().toLowerCase();
    body.innerHTML = '';
    for (const [title, sub, rows0] of GROUPS) {
      const rows = rows0 || Object.entries(TOOL_KEYS).filter(([, [id]]) => wm.apps.has(id)).map(([l, [, name]]) => [`Alt+${l}`, name]);
      const shown = rows.filter(([k, d]) => !f || (k + ' ' + d + ' ' + title).toLowerCase().includes(f));
      if (!shown.length) continue;
      body.append(h('div.ks-group', h('div.ks-title', h('b', title), sub ? h('span', sub) : null),
        h('div.ks-rows', shown.map(([k, d]) => h('div.ks-row', h('span.ks-k', { html: kbd(k) }), h('span.ks-d', d))))));
    }
  };
  q.addEventListener('input', render);
  const close = () => { if (sheet) { sheet.remove(); sheet = null; removeEventListener('keydown', key, true); } };
  const key = (e) => { if (e.key === 'Escape' || e.key === 'F1') { e.preventDefault(); e.stopPropagation(); close(); } };
  addEventListener('keydown', key, true);
  sheet = h('div.ks', { on: { mousedown: (e) => { if (e.target === sheet) close(); } } },
    h('div.ks-box', h('div.ks-head', h('b', 'Keyboard shortcuts'), h('span', 'one rule per modifier: Alt opens tools · Ctrl+Shift moves between windows · Ctrl+Alt arranges · F-keys run & debug'), q), body));
  document.getElementById('overlay-root').append(sheet);
  render();
  setTimeout(() => q.focus(), 20);
}
