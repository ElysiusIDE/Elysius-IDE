// Overlays: modals, prompts, confirms, toasts, context menus, palette, tooltips.
import { h, esc, icon, fuzzy, markIdx } from './dom.js';

const root = () => document.getElementById('overlay-root');

// ───────── toasts ─────────
let toastBox = null;
export function toast(message, level = 'info', title, ms = 3800) {
  if (!toastBox) { toastBox = h('div.toasts'); root().appendChild(toastBox); }
  const t = h('div.toast.' + level, h('b', title || (level === 'error' ? 'Error' : level === 'warn' ? 'Warning' : 'ELYSIUS IDE')), String(message));
  toastBox.appendChild(t);
  const kill = () => { t.classList.add('out'); setTimeout(() => t.remove(), 200); };
  t.addEventListener('click', kill);
  setTimeout(kill, level === 'error' ? ms * 2 : ms);
  while (toastBox.children.length > 5) toastBox.firstChild.remove();
}
export const fail = (e, title) => toast(e && e.message ? e.message : String(e), 'error', title);

// ───────── modal base ─────────
// Keyboard: ←/→ (or ↑/↓) move between the buttons, Enter or Space presses the focused one, the
// underlined letter presses that button, Esc cancels. From a text field, ↓ jumps to the buttons.
const firstLetter = (label) => (String(label).match(/[A-Za-z0-9]/) || [''])[0].toLowerCase();
function modal({ title, body, buttons, danger, onKey, width }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const scrim = h('div.scrim');
    const foot = h('div.foot');
    const box = h('div.modal' + (danger ? '.danger' : ''), { style: width ? { width } : null, role: 'dialog', 'aria-modal': 'true' }, h('h3', h('span', title), h('span.mh', '←→ choose · ↵ select · esc cancel')), h('div.body', body), foot);
    const close = (v) => {
      scrim.remove(); box.remove(); document.removeEventListener('keydown', key, true); resolve(v);
      if (prevFocus && prevFocus.isConnected && prevFocus.focus) setTimeout(() => prevFocus.focus(), 0);
    };
    const letters = buttons.map((b) => firstLetter(b.label));
    const btns = buttons.map((b, i) => {
      const unique = letters[i] && letters.indexOf(letters[i]) === letters.lastIndexOf(letters[i]);
      const label = String(b.label);
      const at = unique ? label.search(/[A-Za-z0-9]/) : -1;
      const text = at >= 0 ? [label.slice(0, at), h('u', label[at]), label.slice(at + 1)] : [label];
      const el = h('button.btn' + (b.cls ? '.' + b.cls : ''), { on: { click: () => close(b.value()) } }, ...text);
      el.dataset.key = unique ? letters[i] : '';
      foot.appendChild(el);
      return el;
    });
    const defaultIndex = (() => { const i = buttons.findIndex((b) => b.default); if (i >= 0) return i; const p = buttons.findIndex((b) => /primary/.test(b.cls || '')); if (p >= 0) return p; const d = buttons.findIndex((b) => /danger/.test(b.cls || '')); return d >= 0 && buttons.length < 3 ? d : btns.length - 1; })();
    const move = (d) => {
      const i = btns.indexOf(document.activeElement);
      const n = i < 0 ? defaultIndex : (i + d + btns.length) % btns.length;
      btns[n].focus();
    };
    const typing = (t) => t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && !/^(checkbox|radio|button)$/.test(t.type)));
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); return; }
      const t = e.target; const onBtn = btns.includes(t);
      if (onBtn || !typing(t)) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const k = e.key;
        if (k === 'ArrowLeft' || k === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); move(-1); return; }
        if (k === 'ArrowRight' || k === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); move(1); return; }
        if (k === 'Home' || k === 'End') { e.preventDefault(); btns[k === 'Home' ? 0 : btns.length - 1].focus(); return; }
        if (onBtn && (k === 'Enter' || k === ' ')) { e.preventDefault(); e.stopPropagation(); t.click(); return; }
        if (k.length === 1) { const b = btns.find((x) => x.dataset.key && x.dataset.key === k.toLowerCase()); if (b) { e.preventDefault(); e.stopPropagation(); b.click(); return; } }
        if (!onBtn && k === 'Enter') { e.preventDefault(); e.stopPropagation(); btns[defaultIndex].click(); return; }
      } else if (e.key === 'ArrowDown' && t.tagName === 'INPUT') { e.preventDefault(); btns[defaultIndex].focus(); return; }
      if (onKey) onKey(e, close);
    };
    document.addEventListener('keydown', key, true);
    scrim.addEventListener('mousedown', () => close(null));
    root().append(scrim, box);
    const f = box.querySelector('input,textarea,select') || btns[defaultIndex];
    setTimeout(() => f && f.focus(), 10);
  });
}

export function prompt(title, value = '', { placeholder = '', label = '', select = true } = {}) {
  const inp = h('input.inp', { value, placeholder, spellcheck: false });
  if (select) setTimeout(() => { inp.select(); const dot = value.lastIndexOf('.'); if (dot > 0 && !value.includes('/')) inp.setSelectionRange(0, dot); }, 20);
  return modal({
    title, body: [label ? h('div.c-dim', label) : null, inp],
    buttons: [{ label: 'Cancel', value: () => null }, { label: 'OK', cls: 'primary', value: () => inp.value }],
    onKey: (e, close) => { if (e.key === 'Enter') { e.preventDefault(); close(inp.value); } }
  });
}

export function confirm(title, message, { ok = 'Confirm', danger = false } = {}) {
  return modal({
    title, danger, body: message,
    buttons: [{ label: 'Cancel', value: () => false }, { label: ok, cls: danger ? 'danger' : 'primary', value: () => true }],
    onKey: (e, close) => { if (e.key === 'Enter') { e.preventDefault(); close(true); } }
  }).then((v) => !!v);
}

/** Three-way choice for unsaved changes. Resolves 'save' | 'discard' | null. */
export function choice(title, message, options) {
  return modal({ title, body: message, buttons: options.map((o) => ({ label: o.label, cls: o.cls, value: () => o.value })) });
}

/** Simple form modal. fields: [{key,label,type,value,options,placeholder}] */
export function form(title, fields, { ok = 'Save', width } = {}) {
  const inputs = {};
  const rows = fields.map((f) => {
    let el;
    if (f.type === 'select') el = h('select.inp', f.options.map((o) => h('option', { value: o.value ?? o, selected: (o.value ?? o) === f.value }, o.label ?? o)));
    else if (f.type === 'textarea') el = h('textarea.inp', { rows: f.rows || 4, placeholder: f.placeholder || '', spellcheck: false }, f.value || '');
    else if (f.type === 'checkbox') el = h('input', { type: 'checkbox', checked: !!f.value });
    else el = h('input.inp', { type: f.type || 'text', value: f.value ?? '', placeholder: f.placeholder || '', spellcheck: false });
    inputs[f.key] = el;
    return f.type === 'checkbox' ? h('label.chk', el, f.label) : h('label', { style: { display: 'grid', gap: '3px' } }, h('span.c-dim', f.label), el);
  });
  return modal({
    title, width, body: rows,
    buttons: [{ label: 'Cancel', value: () => null }, {
      label: ok, cls: 'primary',
      value: () => Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value]))
    }],
    onKey: (e, close) => {
      if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') {
        e.preventDefault();
        close(Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value])));
      }
    }
  });
}

// ───────── context menu ─────────
let ctxEl = null; let ctxKey = null; let ctxClose = null;
export function closeMenu() {
  if (!ctxEl) return;
  ctxEl.remove(); ctxEl = null;
  document.removeEventListener('keydown', ctxKey, true); ctxKey = null;
  const f = ctxClose; ctxClose = null; if (f) f();
}
export const menuOpen = () => !!ctxEl;
/**
 * items: [{label, action, key, check, danger, disabled} | '-' | {header}]
 * opts: { keyboard: highlight the first item (opened from the keyboard), onLeft / onRight (←/→, used
 * to move between top-bar menus), onClose }
 * Keys: ↑/↓ Home/End move · Enter/Space run · a letter jumps to the next item starting with it · Esc closes.
 */
export function menu(x, y, items, opts = {}) {
  closeMenu();
  const el = h('div.ctx', { role: 'menu' });
  const rows = [];
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { el.appendChild(h('div.sep')); continue; }
    if (it.header) { el.appendChild(h('div.lbl', it.header)); continue; }
    const run = () => { if (it.disabled) return; closeMenu(); it.action && it.action(); };
    const row = h('div.it' + (it.danger ? '.danger' : '') + (it.disabled ? '.dis' : ''), {
      role: 'menuitem',
      on: { mousedown: (e) => e.stopPropagation(), click: run, mouseenter: () => mark(rows.findIndex((r) => r.row === row)) }
    }, h('span.ck', it.check ? '✓' : ''), it.label, it.key ? h('span.k', it.key) : null);
    rows.push({ row, it, run });
    el.appendChild(row);
  }
  let sel = -1;
  function mark(i) {
    sel = i;
    rows.forEach((r, j) => r.row.classList.toggle('on', j === i));
    if (rows[i]) rows[i].row.scrollIntoView({ block: 'nearest' });
  }
  const enabled = () => rows.map((r, i) => (r.it.disabled ? -1 : i)).filter((i) => i >= 0);
  const step = (d) => {
    const en = enabled(); if (!en.length) return;
    const at = en.indexOf(sel);
    mark(at < 0 ? (d > 0 ? en[0] : en[en.length - 1]) : en[(at + d + en.length) % en.length]);
  };
  ctxKey = (e) => {
    if (e.ctrlKey || e.metaKey || (e.altKey && e.key !== 'Alt')) return;
    const k = e.key; let handled = true;
    if (k === 'ArrowDown') step(1);
    else if (k === 'ArrowUp') step(-1);
    else if (k === 'Home') { const en = enabled(); if (en.length) mark(en[0]); }
    else if (k === 'End') { const en = enabled(); if (en.length) mark(en[en.length - 1]); }
    else if (k === 'Enter' || k === ' ') { if (rows[sel]) rows[sel].run(); else handled = k === 'Enter'; }
    else if (k === 'ArrowLeft' && opts.onLeft) { const f = opts.onLeft; closeMenu(); f(); }
    else if (k === 'ArrowRight' && opts.onRight) { const f = opts.onRight; closeMenu(); f(); }
    else if (k === 'Escape' || k === 'Alt' || k === 'F10') closeMenu();
    else if (k === 'Tab') closeMenu();
    else if (k.length === 1 && /\S/.test(k)) {
      const en = enabled(); const q = k.toLowerCase();
      const order = [...en.filter((i) => i > sel), ...en.filter((i) => i <= sel)];
      const hit = order.find((i) => String(rows[i].it.label).replace(/^[^A-Za-z0-9]+/, '').toLowerCase().startsWith(q));
      if (hit !== undefined) mark(hit);
    } else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };
  document.addEventListener('keydown', ctxKey, true);
  ctxClose = opts.onClose || null;
  root().appendChild(el);
  ctxEl = el;
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  el.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  if (opts.keyboard) step(1);
}

/**
 * Arrow-key movement between focusable items laid out in a grid or list (launcher tiles, rows):
 * the nearest item in the pressed direction gets the focus. Enter/Space click it as usual.
 */
export function arrowNav(container, selector) {
  container.addEventListener('keydown', (e) => {
    if (!/^Arrow/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    const cur = e.target.closest(selector);
    if (!cur || !container.contains(cur)) return;
    const items = [...container.querySelectorAll(selector)].filter((x) => x.offsetParent !== null && !x.hidden);
    const a = cur.getBoundingClientRect(); const ax = a.left + a.width / 2; const ay = a.top + a.height / 2;
    const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
    let best = null; let bestScore = Infinity;
    for (const it of items) {
      if (it === cur) continue;
      const b = it.getBoundingClientRect(); const dx = b.left + b.width / 2 - ax; const dy = b.top + b.height / 2 - ay;
      const along = dx * dir[0] + dy * dir[1]; const across = Math.abs(dx * dir[1] - dy * dir[0]);
      if (along <= 2) continue;
      const score = along + across * 3;
      if (score < bestScore) { bestScore = score; best = it; }
    }
    if (best) { e.preventDefault(); e.stopPropagation(); best.focus(); best.scrollIntoView({ block: 'nearest' }); }
  });
}
document.addEventListener('mousedown', (e) => { if (ctxEl && !ctxEl.contains(e.target)) closeMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
window.addEventListener('blur', closeMenu);

// ───────── palette ─────────
/**
 * items: [{label, detail, icon, key, group, run}] or async (query) => items
 * Returns a promise resolving to the picked item (after running it).
 */
export function palette({ placeholder = 'Type a command…', items, prefix = '>', footer, initial = '' }) {
  return new Promise((resolve) => {
    const scrim = h('div.scrim', { style: { background: 'rgba(0,0,0,.35)' } });
    const input = h('input', { placeholder, spellcheck: false, value: initial });
    const list = h('div.list');
    const box = h('div.palette', h('div.q', h('span', prefix), input), list, h('div.foot', footer || '↑↓ navigate · ↵ run · esc close'));
    let shown = []; let sel = 0; let seq = 0;
    const close = (v) => { scrim.remove(); box.remove(); resolve(v || null); };
    const render = async () => {
      const q = input.value.trim();
      const my = ++seq;
      const src = typeof items === 'function' ? await items(q) : items;
      if (my !== seq) return;
      let scored;
      if (typeof items === 'function' && src.prescored) scored = src.map((it) => ({ it, m: it.match || { idx: [] } }));
      else scored = src.map((it) => ({ it, m: fuzzy(q, it.label + (it.detail && q.includes(' ') ? ' ' + it.detail : '')) || (it.detail ? fuzzy(q, it.detail) && { score: -5, idx: [] } : null) })).filter((x) => x.m);
      if (q) scored.sort((a, b) => b.m.score - a.m.score);
      shown = scored.slice(0, 200);
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      list.innerHTML = '';
      let lastGroup = null;
      shown.forEach(({ it, m }, i) => {
        if (!q && it.group && it.group !== lastGroup) { list.appendChild(h('div.group', it.group)); lastGroup = it.group; }
        const row = h('div.item' + (i === sel ? '.on' : ''), { html: `${icon(it.icon || 'chev')}<span class="t">${markIdx(it.label, m.idx)}</span>${it.detail ? `<span class="d">${esc(it.detail)}</span>` : ''}${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}` });
        row.addEventListener('mousemove', () => { if (sel !== i) { sel = i; mark(); } });
        row.addEventListener('click', () => pick(i));
        list.appendChild(row);
      });
      if (!shown.length) list.appendChild(h('div.item', { style: { color: 'var(--mute)' } }, 'no matches'));
    };
    const mark = () => { const rows = list.querySelectorAll('.item'); rows.forEach((r, i) => r.classList.toggle('on', i === sel)); rows[sel] && rows[sel].scrollIntoView({ block: 'nearest' }); };
    const pick = (i) => { const x = shown[i]; if (!x) return; close(x.it); setTimeout(() => x.it.run && x.it.run(), 0); };
    input.addEventListener('input', () => { sel = 0; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
    });
    scrim.addEventListener('mousedown', () => close(null));
    root().append(scrim, box);
    input.focus();
    render();
  });
}

// ───────── tooltip ─────────
let tip = null;
export function tooltip(el, text, sub) {
  el.addEventListener('mouseenter', () => {
    tip = h('div.tooltip', text, sub ? h('small', sub) : null);
    root().appendChild(tip);
    const r = el.getBoundingClientRect(); const t = tip.getBoundingClientRect();
    let x = r.right + 8; let y = r.top + r.height / 2 - t.height / 2;
    if (x + t.width > innerWidth) { x = r.left + r.width / 2 - t.width / 2; y = r.bottom + 6; }
    tip.style.left = Math.max(4, x) + 'px'; tip.style.top = Math.max(4, y) + 'px';
  });
  el.addEventListener('mouseleave', () => { if (tip) { tip.remove(); tip = null; } });
  el.addEventListener('mousedown', () => { if (tip) { tip.remove(); tip = null; } });
}

/** Draggable splitter between two flex panes. */
export function splitter(gutter, target, { axis = 'x', min = 80, onResize, invert = false } = {}) {
  gutter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    gutter.setPointerCapture(e.pointerId);
    gutter.classList.add('drag');
    document.body.classList.add('wm-busy');
    const start = axis === 'x' ? e.clientX : e.clientY;
    const size = axis === 'x' ? target.offsetWidth : target.offsetHeight;
    const move = (ev) => {
      const d = (axis === 'x' ? ev.clientX : ev.clientY) - start;
      const v = Math.max(min, size + (invert ? -d : d));
      target.style.flex = `0 0 ${v}px`;
      onResize && onResize(v);
    };
    const up = () => { gutter.classList.remove('drag'); document.body.classList.remove('wm-busy'); gutter.removeEventListener('pointermove', move); gutter.removeEventListener('pointerup', up); };
    gutter.addEventListener('pointermove', move);
    gutter.addEventListener('pointerup', up);
  });
}
