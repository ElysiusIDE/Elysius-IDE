// "Open with Elysius IDE" on this computer: asked once, then kept pointing at wherever the app is.
import { call } from './api.js';
import { settings, setSetting } from './settings.js';
import { confirm, toast, fail } from './ui.js';

export async function setUpExplorerMenu() {
  const st = await call('shell:status').catch(() => null);
  if (!st || !st.supported) return;
  if (st.installed || st.partial) {
    if (st.stale || st.partial) await call('shell:register').catch(() => {}); // moved or updated: repair silently
    if (settings.explorerMenu !== true) setSetting('explorerMenu', true);
    return;
  }
  if (settings.explorerMenu !== undefined) return; // already answered
  const yes = await confirm('Open with Elysius IDE', 'Add "Open with Elysius IDE" to the right-click menu for files and folders?\nOn Windows 11 it is under "Show more options" and "Open with".', { ok: 'Add' });
  setSetting('explorerMenu', yes);
  if (!yes) return;
  try { await call('shell:register'); toast('Added. Right-click a file or folder to try it.', 'info', 'Explorer'); } catch (e) { fail(e, 'Explorer'); }
}
