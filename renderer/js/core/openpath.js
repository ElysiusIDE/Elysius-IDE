// Paths handed to Elysius IDE from outside (Explorer's "Open with Elysius IDE", the command line):
//   folders                → open as the project
//   programs and shortcuts → run inside Elysius as a Desktop App window
//   scripts and text files → open in the editor (F5 runs them)
//   anything else          → open in its usual program, inside Elysius when possible
import { call, bus } from './api.js';
import { project, openProject } from './project.js';
import { toast, fail } from './ui.js';
import { basename } from './dom.js';
import { openDesktop } from '../apps/native.js';

const PROGRAM = /\.(exe|lnk|appref-ms|msc|com|url)$/i;

export async function openPath(p) {
  let st;
  try { st = await call('fs:stat', p); } catch (e) { fail(e, 'Open'); return; }
  if (st.dir) {
    if (project.root !== st.path) await openProject(st.path);
    toast(st.path, 'info', 'Folder opened', 2500);
    return;
  }
  const name = basename(p);
  if (PROGRAM.test(p)) { openDesktop(p, name.replace(PROGRAM, '')); return; }
  let r = null;
  try { r = await call('fs:read', p); } catch { r = { binary: true }; } // too large to edit
  if (!r.binary) { bus.emit('open-file', st.path, {}); return; }
  const sup = await call('native:supported').catch(() => ({ supported: false }));
  if (sup.supported) openDesktop(p, name);
  else call('fs:openNative', p).catch(fail);
}

export async function openPaths(list) {
  for (const p of list || []) await openPath(p);
}
