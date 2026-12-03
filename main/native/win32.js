'use strict';
// Win32 bindings (through koffi, a prebuilt FFI library) for embedding other programs' windows.
// Window handles are passed around as plain numbers.
let koffi = null;
try { koffi = require('koffi'); } catch { /* optional dependency missing */ }

const C = {
  GWL_STYLE: -16, GWL_EXSTYLE: -20, GWLP_HWNDPARENT: -8, GW_OWNER: 4, GA_ROOT: 2,
  WS_CHILD: 0x40000000, WS_POPUP: 0x80000000, WS_VISIBLE: 0x10000000, WS_CAPTION: 0x00C00000, WS_THICKFRAME: 0x00040000,
  WS_SYSMENU: 0x00080000, WS_MINIMIZEBOX: 0x00020000, WS_MAXIMIZEBOX: 0x00010000, WS_DISABLED: 0x08000000,
  WS_EX_TOOLWINDOW: 0x80, WS_EX_APPWINDOW: 0x40000, WS_EX_NOACTIVATE: 0x08000000,
  SW_HIDE: 0, SW_SHOWNORMAL: 1, SW_SHOWNA: 8, SW_RESTORE: 9,
  SWP_NOSIZE: 0x1, SWP_NOMOVE: 0x2, SWP_NOZORDER: 0x4, SWP_NOACTIVATE: 0x10, SWP_FRAMECHANGED: 0x20, SWP_SHOWWINDOW: 0x40, SWP_ASYNCWINDOWPOS: 0x4000,
  HWND_TOP: 0, WM_CLOSE: 0x10, RGN_DIFF: 4, PROCESS_QUERY_LIMITED_INFORMATION: 0x1000
};

let api = null;
function load() {
  if (api || !koffi || process.platform !== 'win32') return api;
  const u = koffi.load('user32.dll'); const g = koffi.load('gdi32.dll'); const k = koffi.load('kernel32.dll'); const s = koffi.load('shell32.dll');
  const RECT = koffi.struct('PH_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
  const POINT = koffi.struct('PH_POINT', { x: 'int32', y: 'int32' });
  const GUITHREADINFO = koffi.struct('PH_GUITHREADINFO', { cbSize: 'uint32', flags: 'uint32', hwndActive: 'intptr_t', hwndFocus: 'intptr_t', hwndCapture: 'intptr_t', hwndMenuOwner: 'intptr_t', hwndMoveSize: 'intptr_t', hwndCaret: 'intptr_t', rcCaret: RECT });
  const EnumProc = koffi.proto('bool __stdcall PH_EnumWindowsProc(intptr_t hwnd, intptr_t lp)');
  api = {
    koffi, RECT, GUITHREADINFO, EnumProc,
    EnumWindows: u.func('bool __stdcall EnumWindows(PH_EnumWindowsProc* cb, intptr_t lp)'),
    IsWindow: u.func('bool __stdcall IsWindow(intptr_t h)'),
    IsWindowVisible: u.func('bool __stdcall IsWindowVisible(intptr_t h)'),
    IsIconic: u.func('bool __stdcall IsIconic(intptr_t h)'),
    IsChild: u.func('bool __stdcall IsChild(intptr_t parent, intptr_t h)'),
    GetWindowTextW: u.func('int __stdcall GetWindowTextW(intptr_t h, _Out_ uint16_t* buf, int n)'),
    GetClassNameW: u.func('int __stdcall GetClassNameW(intptr_t h, _Out_ uint16_t* buf, int n)'),
    GetWindowThreadProcessId: u.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t h, _Out_ uint32_t* pid)'),
    GetWindow: u.func('intptr_t __stdcall GetWindow(intptr_t h, uint32_t cmd)'),
    GetParent: u.func('intptr_t __stdcall GetParent(intptr_t h)'),
    GetAncestor: u.func('intptr_t __stdcall GetAncestor(intptr_t h, uint32_t flags)'),
    GetWindowLongPtrW: u.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t h, int idx)'),
    SetWindowLongPtrW: u.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t h, int idx, intptr_t v)'),
    SetParent: u.func('intptr_t __stdcall SetParent(intptr_t h, intptr_t parent)'),
    SetWindowPos: u.func('bool __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
    ShowWindow: u.func('bool __stdcall ShowWindow(intptr_t h, int cmd)'),
    GetWindowRect: u.func('bool __stdcall GetWindowRect(intptr_t h, _Out_ PH_RECT* r)'),
    SetWindowRgn: u.func('int __stdcall SetWindowRgn(intptr_t h, intptr_t rgn, bool redraw)'),
    PostMessageW: u.func('bool __stdcall PostMessageW(intptr_t h, uint32_t msg, uintptr_t w, intptr_t l)'),
    SetFocus: u.func('intptr_t __stdcall SetFocus(intptr_t h)'),
    ClientToScreen: u.func('bool __stdcall ClientToScreen(intptr_t h, _Inout_ PH_POINT* p)'),
    GetForegroundWindow: u.func('intptr_t __stdcall GetForegroundWindow()'),
    SetForegroundWindow: u.func('bool __stdcall SetForegroundWindow(intptr_t h)'),
    GetGUIThreadInfo: u.func('bool __stdcall GetGUIThreadInfo(uint32_t tid, _Inout_ PH_GUITHREADINFO* info)'),
    CreateRectRgn: g.func('intptr_t __stdcall CreateRectRgn(int l, int t, int r, int b)'),
    CombineRgn: g.func('int __stdcall CombineRgn(intptr_t dst, intptr_t a, intptr_t b, int mode)'),
    DeleteObject: g.func('bool __stdcall DeleteObject(intptr_t o)'),
    OpenProcess: k.func('intptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'),
    CloseHandle: k.func('bool __stdcall CloseHandle(intptr_t h)'),
    QueryFullProcessImageNameW: k.func('bool __stdcall QueryFullProcessImageNameW(intptr_t p, uint32_t flags, _Out_ uint16_t* buf, _Inout_ uint32_t* size)'),
    ShellExecuteW: s.func('intptr_t __stdcall ShellExecuteW(intptr_t hwnd, str16 op, str16 file, str16 params, str16 dir, int show)')
  };
  return api;
}

const n = (v) => Number(v);
const str = (buf, len) => (len > 0 ? Buffer.from(buf.buffer, 0, len * 2).toString('utf16le') : '');

function title(a, h) { const b = new Uint16Array(512); return str(b, a.GetWindowTextW(h, b, 512)); }
function className(a, h) { const b = new Uint16Array(256); return str(b, a.GetClassNameW(h, b, 256)); }
function pidOf(a, h) { const p = [0]; const tid = a.GetWindowThreadProcessId(h, p); return { pid: p[0], tid }; }
function exeOf(a, pid) {
  const ph = n(a.OpenProcess(C.PROCESS_QUERY_LIMITED_INFORMATION, false, pid));
  if (!ph) return '';
  try { const b = new Uint16Array(1024); const size = [1024]; return a.QueryFullProcessImageNameW(ph, 0, b, size) ? str(b, size[0]) : ''; }
  finally { a.CloseHandle(ph); }
}
function rectOf(a, h) { const r = {}; a.GetWindowRect(h, r); return { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }; }

/** Visible, unowned, titled top-level windows: the things a user would call "an app window". */
function topWindows(a, { excludePids = [] } = {}) {
  const out = [];
  const cb = a.koffi.register((hv) => {
    const h = n(hv);
    try {
      if (!a.IsWindowVisible(h) || n(a.GetWindow(h, C.GW_OWNER))) return true;
      const ex = n(a.GetWindowLongPtrW(h, C.GWL_EXSTYLE));
      if (ex & C.WS_EX_TOOLWINDOW) return true;
      const t = title(a, h);
      if (!t) return true;
      const { pid, tid } = pidOf(a, h);
      if (excludePids.includes(pid)) return true;
      const style = n(a.GetWindowLongPtrW(h, C.GWL_STYLE));
      out.push({ hwnd: h, title: t, pid, tid, cls: className(a, h), style, framed: !!(style & (C.WS_CAPTION | C.WS_THICKFRAME | C.WS_SYSMENU)), rect: rectOf(a, h) });
    } catch { /* window vanished */ }
    return true;
  }, a.koffi.pointer(a.EnumProc));
  try { a.EnumWindows(cb, 0); } finally { a.koffi.unregister(cb); }
  return out;
}

module.exports = { load, C, n, title, className, pidOf, exeOf, rectOf, topWindows };
