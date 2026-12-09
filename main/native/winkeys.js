'use strict';
// Win+arrows inside Elysius IDE. Windows keeps these combinations for itself (no program can register
// them), so a low-level keyboard hook takes them, and only them, while Elysius IDE has the keyboard.
// The hook is removed the moment another program is in front. Nothing is recorded.
let koffi = null;
try { koffi = require('koffi'); } catch { /* optional dependency missing */ }

const WH_KEYBOARD_LL = 13;
const DOWN = new Set([0x100, 0x104]); const UP = new Set([0x101, 0x105]);
const ARROWS = { 0x25: 'ArrowLeft', 0x26: 'ArrowUp', 0x27: 'ArrowRight', 0x28: 'ArrowDown' };
const VK = { shift: 0x10, ctrl: 0x11, alt: 0x12, lwin: 0x5B, rwin: 0x5C, unused: 0xE8 };

/** start({wanted(), onArrow(key)}) → {sync, stop}, or null where this isn't possible. */
function start({ wanted, onArrow }) {
  if (!koffi || process.platform !== 'win32') return null;
  let hook = null; let callback = null;
  const held = new Set(); // arrows we swallowed and whose release we still have to swallow
  let api;
  try {
    const u = koffi.load('user32.dll'); const k = koffi.load('kernel32.dll');
    const Key = koffi.struct('PH_KBDLL', { vkCode: 'uint32', scanCode: 'uint32', flags: 'uint32', time: 'uint32', extra: 'uintptr_t' });
    const Proc = koffi.proto('intptr_t __stdcall PH_KeyboardProc(int code, uintptr_t w, PH_KBDLL *l)');
    api = {
      Key, Proc,
      SetWindowsHookExW: u.func('intptr_t __stdcall SetWindowsHookExW(int id, PH_KeyboardProc *fn, intptr_t mod, uint32_t thread)'),
      UnhookWindowsHookEx: u.func('bool __stdcall UnhookWindowsHookEx(intptr_t h)'),
      CallNextHookEx: u.func('intptr_t __stdcall CallNextHookEx(intptr_t h, int code, uintptr_t w, PH_KBDLL *l)'),
      GetAsyncKeyState: u.func('int16_t __stdcall GetAsyncKeyState(int vk)'),
      keybd_event: u.func('void __stdcall keybd_event(uint8_t vk, uint8_t scan, uint32_t flags, uintptr_t extra)'),
      GetModuleHandleW: k.func('intptr_t __stdcall GetModuleHandleW(str16 name)')
    };
  } catch { return null; }
  const isDown = (vk) => (api.GetAsyncKeyState(vk) & 0x8000) !== 0;
  // Windows opens the Start menu if Win goes up with no other key in between, which is what it sees
  // once we swallow the arrow. A key that means nothing prevents that.
  const keepStartClosed = () => setImmediate(() => { api.keybd_event(VK.unused, 0, 0, 0); api.keybd_event(VK.unused, 0, 2, 0); });

  function proc(code, w, l) {
    try {
      if (code === 0) {
        const vk = koffi.decode(l, api.Key).vkCode;
        const key = ARROWS[vk];
        if (key && UP.has(Number(w)) && held.delete(vk)) return 1;
        if (key && DOWN.has(Number(w))) {
          if (held.has(vk)) return 1; // auto-repeat
          if ((isDown(VK.lwin) || isDown(VK.rwin)) && !isDown(VK.ctrl) && !isDown(VK.alt) && !isDown(VK.shift) && wanted()) {
            held.add(vk); keepStartClosed(); setImmediate(() => onArrow(key));
            return 1;
          }
        }
      }
    } catch { /* never block the keyboard */ }
    return api.CallNextHookEx(0, code, w, l);
  }

  function remove() {
    if (hook) { api.UnhookWindowsHookEx(hook); hook = null; }
    if (callback) { koffi.unregister(callback); callback = null; }
    held.clear();
  }
  function sync() {
    try {
      const want = wanted();
      if (want && !hook) {
        callback = koffi.register(proc, koffi.pointer(api.Proc));
        hook = Number(api.SetWindowsHookExW(WH_KEYBOARD_LL, callback, api.GetModuleHandleW(null), 0));
        if (!hook) remove();
      } else if (!want && hook && !held.size) remove();
    } catch { remove(); }
  }
  const timer = setInterval(sync, 250);
  sync();
  return { sync, stop() { clearInterval(timer); remove(); }, active: () => !!hook };
}

module.exports = { start };
