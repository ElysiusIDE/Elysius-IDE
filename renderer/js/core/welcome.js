// First launch: pick how Elysius IDE should look. Arrow keys move between themes (each previews live),
// Enter chooses. Can be changed any time in Settings → Theme.
import { h, esc } from './dom.js';
import { settings, setSetting, THEMES, applyTheme } from './settings.js';
import { arrowNav } from './ui.js';

export function chooseTheme() {
  return new Promise((resolve) => {
    const start = settings.theme;
    const order = ['minimal', 'minimalDark', ...Object.keys(THEMES).filter((k) => !/^minimal/.test(k))];
    let picked = 'minimal'; // the calm look first; the arrow keys preview the others
    const grid = h('div.wl-grid');
    const preview = (k) => { picked = k; settings.theme = k; applyTheme(); for (const b of grid.children) b.classList.toggle('on', b.dataset.k === k); };
    for (const k of order) {
      const t = THEMES[k];
      const b = h('button.wl-tile', { 'data-k': k, style: { background: t.bg, color: t.fg, borderColor: t.line2 },
        html: `<div class="wl-win" style="background:${t.bg1};border-color:${t.line2}"><div class="wl-bar" style="background:${t.bg2};border-color:${t.line}"><i style="background:${t.accent}"></i><span style="color:${t.dim}">editor</span></div><pre style="color:${t.fg}"><span style="color:${t.accent}">function</span> hello() {\n  <span style="color:${t.violet}">return</span> <span style="color:${t.amber}">'world'</span>;\n}</pre></div><b style="color:${t.fgHi}">${esc(t.name)}</b><span style="color:${t.dim}">${esc(t.desc)}${t.style === 'minimal' ? '' : ' · hacker style'}</span>` });
      b.addEventListener('focus', () => preview(k));
      b.addEventListener('mouseenter', () => preview(k));
      b.addEventListener('click', () => done(k));
      grid.append(b);
    }
    arrowNav(grid, '.wl-tile');
    const box = h('div.wl', h('div.wl-box',
      h('div.wl-head', h('b', 'Welcome to Elysius', h('small', 'IDE')), h('span', 'Pick a look. You can change it any time in Settings.')),
      grid,
      h('div.wl-foot', h('span.wl-keys', '← → ↑ ↓ preview · Enter choose'), h('button.btn.primary', { on: { click: () => done(picked) } }, 'Continue'))));
    function done(k) {
      setSetting('theme', k);
      if (THEMES[k].style === 'minimal') { setSetting('grid', false); setSetting('scanlines', false); }
      setSetting('themeChosen', true);
      box.remove(); removeEventListener('keydown', esc_, true); resolve(k);
    }
    const esc_ = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(picked); } };
    addEventListener('keydown', esc_, true);
    document.body.append(box);
    preview(picked);
    setTimeout(() => grid.querySelector(`[data-k="${picked}"]`).focus(), 30);
  });
}
