// Scroll reveal
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .12 });
document.querySelectorAll('.rev').forEach((el, i) => { el.style.transitionDelay = (i % 4) * 70 + 'ms'; io.observe(el); });

// Hero mockup is drawn at a fixed 1120x560 and scaled to fit any screen
const desk = document.querySelector('.hero .stage .desk');
function fit() {
  const w = document.querySelector('.hero .stage').clientWidth, k = Math.min(1, Math.max(w / 1120, innerWidth <= 700 ? .56 : 0));
  desk.style.transform = `scale(${k})`;
  document.querySelector('.hero .stage').style.height = Math.round(560 * k) + 'px';
}
fit(); addEventListener('resize', fit);

// Hero stage rises slightly as you scroll (subtle parallax)
const stage = document.querySelector('.hero .stage');
addEventListener('scroll', () => { const y = Math.min(scrollY, 700); stage.style.transform = `translateY(${-y * .08}px)`; }, { passive: true });

// Draggable windows on the demo canvas, with edge snapping
const board = document.getElementById('board');
const snapbox = document.getElementById('snapbox');
const plane = document.getElementById('plane');
let z = 10;
board.querySelectorAll('.win').forEach((w) => {
  w.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || innerWidth <= 700 || board.classList.contains('free')) return;
    const b = board.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY, ox = w.offsetLeft, oy = w.offsetTop;
    w.setPointerCapture(e.pointerId);
    w.classList.add('drag'); w.style.zIndex = ++z; board.querySelectorAll('.win').forEach((o) => o.classList.toggle('front', o === w));
    let snap = null;
    const move = (ev) => {
      let x = ox + ev.clientX - sx, y = oy + ev.clientY - sy;
      x = Math.max(-w.offsetWidth + 60, Math.min(b.width - 60, x)); y = Math.max(0, Math.min(b.height - 30, y));
      w.style.left = x + 'px'; w.style.top = y + 'px';
      const nx = ev.clientX - b.left, ny = ev.clientY - b.top, t = 26;
      snap = null;
      if (nx < t) snap = [0, 0, .5, 1]; else if (nx > b.width - t) snap = [.5, 0, .5, 1]; else if (ny < t) snap = [0, 0, 1, 1];
      if (snap) Object.assign(snapbox.style, { left: snap[0] * 100 + '%', top: snap[1] * 100 + '%', width: snap[2] * 100 + '%', height: snap[3] * 100 + '%', opacity: 1 });
      else snapbox.style.opacity = 0;
    };
    const up = () => {
      w.classList.remove('drag'); snapbox.style.opacity = 0;
      if (snap) { w.style.transition = 'all .25s cubic-bezier(.2,.8,.2,1)'; Object.assign(w.style, { left: snap[0] * b.width + 'px', top: snap[1] * b.height + 'px', width: snap[2] * b.width + 'px', height: snap[3] * b.height + 'px' }); setTimeout(() => (w.style.transition = ''), 300); }
      w.removeEventListener('pointermove', move); w.removeEventListener('pointerup', up);
    };
    w.addEventListener('pointermove', move); w.addEventListener('pointerup', up);
  });
});

// Workspace cards
const cards = document.querySelectorAll('.ws-card');
cards.forEach((c) => c.addEventListener('click', () => cards.forEach((o) => o.classList.toggle('on', o === c))));

// Waitlist (front-end only for now; wire `ENDPOINT` to your form service)
const ENDPOINT = '';
const form = document.getElementById('wl'), note = document.getElementById('note');
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = form.email.value.trim();
  note.className = 'note';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { note.textContent = 'That email doesn\'t look right.'; return; }
  try { if (ENDPOINT) await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }); } catch { note.textContent = 'Something went wrong. Try again.'; return; }
  form.reset(); note.textContent = 'Seat saved. We will write once, on launch day.'; note.className = 'note ok';
});

// Free look: Ctrl+Shift+F (or the button) zooms out. Drag anywhere to move around, wheel to zoom, click a window (or Esc) to go back.
const view = { x: 0, y: 0, s: 1 };
const FREE = { x: 60, y: 70, s: .42 };
const apply = () => { plane.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`; };
function setFree(on) {
  board.classList.toggle('free', on);
  Object.assign(view, on ? FREE : { x: 0, y: 0, s: 1 });
  apply();
}
document.getElementById('fl').addEventListener('click', () => setFree(!board.classList.contains('free')));
addEventListener('keydown', (e) => {
  const r = board.getBoundingClientRect();
  const visible = r.bottom > 0 && r.top < innerHeight;
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'f' && visible) { e.preventDefault(); setFree(!board.classList.contains('free')); }
  else if (e.key === 'Escape') setFree(false);
});
board.addEventListener('contextmenu', (e) => { if (board.classList.contains('free')) e.preventDefault(); });
board.addEventListener('pointerdown', (e) => {
  if (!board.classList.contains('free')) return;
  const sx = e.clientX, sy = e.clientY, ox = view.x, oy = view.y;
  let moved = false;
  const target = e.target.closest('.win');
  board.classList.add('panning');
  board.setPointerCapture(e.pointerId);
  const move = (ev) => {
    if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 4) moved = true;
    view.x = ox + ev.clientX - sx; view.y = oy + ev.clientY - sy; apply();
  };
  const up = () => {
    board.classList.remove('panning');
    board.removeEventListener('pointermove', move); board.removeEventListener('pointerup', up);
    if (!moved && target && e.button === 0) zoomTo(target);
  };
  board.addEventListener('pointermove', move); board.addEventListener('pointerup', up);
});
// click a window: zoom back in on it
function zoomTo(w) {
  const bw = board.clientWidth, bh = board.clientHeight;
  board.classList.remove('free');
  view.s = 1;
  view.x = bw / 2 - (w.offsetLeft + w.offsetWidth / 2);
  view.y = bh / 2 - (w.offsetTop + w.offsetHeight / 2);
  apply();
  board.querySelectorAll('.win').forEach((o) => o.classList.toggle('front', o === w));
}
board.addEventListener('wheel', (e) => {
  if (!board.classList.contains('free')) return;
  e.preventDefault();
  const b = board.getBoundingClientRect(), px = e.clientX - b.left, py = e.clientY - b.top;
  const ns = Math.min(1, Math.max(.15, view.s * Math.exp(-e.deltaY * .0015)));
  view.x = px - (px - view.x) * (ns / view.s); view.y = py - (py - view.y) * (ns / view.s); view.s = ns; apply();
}, { passive: false });
