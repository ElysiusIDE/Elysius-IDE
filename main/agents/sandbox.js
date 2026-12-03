'use strict';
// Agent sandboxes. Agents that must not touch the user's files directly work in a git worktree:
//  - git projects: a snapshot commit of the *current* working tree (uncommitted and untracked files
//    included, .gitignore respected) built with a throwaway index, so the user's index, branch and
//    working tree are never touched;
//  - other folders: a private copy turned into a git repository.
// Changes are read back as a diff against the worktree's base and applied file by file.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { run, which, walk, exists } = require('../util');

const IDENT = {
  GIT_AUTHOR_NAME: 'Elysius IDE agents', GIT_AUTHOR_EMAIL: 'agents@elysius.local',
  GIT_COMMITTER_NAME: 'Elysius IDE agents', GIT_COMMITTER_EMAIL: 'agents@elysius.local'
};
// Heavy dependency folders are linked into worktrees (so agents can build and test) and never staged.
const LINKED = ['node_modules', '.venv', 'venv'];
const EXCLUDES = [];

/** A core.excludesFile = the user's global ignore rules + the linked dependency folders. Excluding
 *  them by pathspec would make `git add` fail whenever the project already ignores them. */
let excludesPath = null;
function excludesFile() {
  if (excludesPath && fs.existsSync(excludesPath)) return excludesPath;
  let user = '';
  const r = require('child_process').spawnSync('git', ['config', '--global', '--path', 'core.excludesFile'], { encoding: 'utf8', windowsHide: true });
  const cfg = (r.stdout || '').trim();
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  for (const p of [cfg, path.join(xdg, 'git', 'ignore')]) { if (!p) continue; try { user = fs.readFileSync(p, 'utf8'); break; } catch { /* none */ } }
  excludesPath = path.join(os.tmpdir(), `phantom-agent-excludes-${process.pid}`);
  fs.writeFileSync(excludesPath, user + '\n' + LINKED.map((d) => `${d}\n`).join(''));
  return excludesPath;
}

async function git(cwd, args, { env, allowFail = false, timeout = 180000 } = {}) {
  if (!which('git')) throw new Error('git is not installed or not on PATH (agents need it for sandboxes)');
  const r = await run('git', ['-c', `core.excludesFile=${excludesFile()}`, '-c', 'core.quotepath=off', '-c', 'color.ui=never', '-c', 'advice.detachedHead=false', ...args], {
    cwd, timeout, env: { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...IDENT, ...env }
  });
  if (r.code !== 0 && !allowFail) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed (${r.code})`);
  return r;
}

const flat = (p) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** The git repository a project lives in, ignoring a repository rooted at (or above) the home folder. */
async function repoOf(dir) {
  const r = await git(dir, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (r.code !== 0) return null;
  const root = path.resolve(r.stdout.trim());
  const home = flat(os.homedir());
  if (flat(root) !== flat(dir) && (flat(root) === home || home.startsWith(flat(root) + '/'))) return null;
  return root;
}

/** Commit object holding the working tree exactly as it is on disk now. Touches nothing the user sees. */
async function snapshotCommit(repo, tmpDir) {
  await fsp.mkdir(tmpDir, { recursive: true });
  const index = path.join(tmpDir, `index-${process.pid}-${Date.now()}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    const head = await git(repo, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true });
    const parent = head.code === 0 ? head.stdout.trim() : null;
    if (parent) await git(repo, ['read-tree', parent], { env });
    await git(repo, ['add', '-A', '--', '.', ...EXCLUDES], { env });
    const tree = (await git(repo, ['write-tree'], { env })).stdout.trim();
    const args = ['commit-tree', tree, '-m', 'Elysius IDE snapshot'];
    if (parent) args.splice(2, 0, '-p', parent);
    return (await git(repo, args)).stdout.trim();
  } finally { await fsp.rm(index, { force: true }).catch(() => {}); }
}

/** Mirror a non-git folder into `dest` (a private repo) and commit it. Returns the commit. */
async function mirrorFolder(src, dest) {
  await fsp.mkdir(dest, { recursive: true });
  if (!(await exists(path.join(dest, '.git')))) {
    await git(dest, ['init', '-q']);
    await fsp.writeFile(path.join(dest, '.git', 'info', 'exclude'), LINKED.map((d) => `${d}/\n${d}\n`).join(''), 'utf8').catch(() => {});
  }
  const files = await walk(src, { maxFiles: 40000 });
  if (files.length >= 40000) throw new Error('Folder is too large to sandbox (40k+ files). Put it under git to use review mode.');
  const want = new Set(files.map((f) => path.relative(src, f)));
  const have = (await git(dest, ['ls-files', '-z'])).stdout.split('\0').filter(Boolean).map((f) => f.split('/').join(path.sep));
  for (const f of have) if (!want.has(f)) await fsp.rm(path.join(dest, f), { force: true }).catch(() => {});
  for (const rel of want) {
    const to = path.join(dest, rel);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(path.join(src, rel), to).catch(() => {});
  }
  await git(dest, ['add', '-A']);
  await git(dest, ['commit', '-q', '--allow-empty', '-m', 'Elysius IDE snapshot']);
  return (await git(dest, ['rev-parse', 'HEAD'])).stdout.trim();
}

/**
 * Prepare the base every agent worktree of one session/run branches from.
 * Returns { kind, repo, base, prefix, applyRoot, project }.
 *   repo      repository the worktrees belong to
 *   prefix    project folder relative to the repo root ('' for the repo root)
 *   applyRoot where repo-relative paths land on the user's disk
 */
async function prepareBase(project, workDir) {
  project = path.resolve(project);
  const repo = await repoOf(project);
  if (repo) {
    return { kind: 'git', repo, base: await snapshotCommit(repo, workDir), prefix: path.relative(repo, project), applyRoot: repo, project };
  }
  const mirror = path.join(workDir, 'mirror');
  return { kind: 'copy', repo: mirror, base: await mirrorFolder(project, mirror), prefix: '', applyRoot: project, project };
}

/** Refresh a base from the project as it is now (same repo, new base commit). */
async function refreshBase(b, workDir) {
  b.base = b.kind === 'git' ? await snapshotCommit(b.repo, workDir) : await mirrorFolder(b.project, b.repo);
  return b.base;
}

async function linkDeps(b, dir) {
  for (const name of LINKED) {
    const real = path.join(b.project, name);
    const link = path.join(dir, b.prefix, name);
    if (!(await exists(real)) || (await exists(link))) continue;
    await fsp.mkdir(path.dirname(link), { recursive: true }).catch(() => {});
    await fsp.symlink(real, link, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
  }
}
async function unlinkDeps(b, dir) {
  for (const name of LINKED) {
    const link = path.join(dir, b.prefix, name);
    try { if ((await fsp.lstat(link)).isSymbolicLink()) await fsp.unlink(link); } catch { /* not linked */ }
  }
}

/** Add a worktree at `dir` on `from` (commit). With `branch`, creates that branch; otherwise detached. */
async function addWorktree(b, dir, { from, branch } = {}) {
  await fsp.mkdir(path.dirname(dir), { recursive: true });
  const args = ['worktree', 'add', '-f'];
  if (branch) args.push('-b', branch); else args.push('--detach');
  args.push(dir, from || b.base);
  await git(b.repo, args);
  await linkDeps(b, dir);
  return { dir, cwd: path.join(dir, b.prefix) };
}

/** Point an existing detached worktree at a new commit, discarding its changes (keeps its path stable). */
async function resetWorktree(b, dir, commit) {
  await git(dir, ['checkout', '-q', '-f', '--detach', commit]);
  await git(dir, ['clean', '-fdq', ...LINKED.flatMap((d) => ['-e', d])]);
  await linkDeps(b, dir);
}

async function removeWorktree(b, dir) {
  if (!dir) return;
  await unlinkDeps(b, dir); // never let a recursive delete follow a junction into the real node_modules
  await git(b.repo, ['worktree', 'remove', '--force', dir], { allowFail: true });
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  await git(b.repo, ['worktree', 'prune'], { allowFail: true });
}

async function stageAll(dir) { await git(dir, ['add', '-A', '--', '.', ...EXCLUDES]); }

/** Commit everything in a worktree. Returns the new HEAD, or null when there was nothing to commit. */
async function commitAll(dir, message) {
  await stageAll(dir);
  const st = await git(dir, ['diff', '--cached', '--quiet'], { allowFail: true });
  if (st.code === 0) return null;
  await git(dir, ['commit', '-q', '--no-verify', '-m', message]);
  return (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim();
}

async function head(dir) { return (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim(); }

/** Files that differ between `ref` and the worktree (working files included). [{path, status}] repo-relative, '/' separators. */
async function changes(dir, ref = 'HEAD') {
  await stageAll(dir);
  const r = await git(dir, ['diff', '--cached', '--name-status', '-z', '--no-renames', ref]);
  const parts = r.stdout.split('\0').filter(Boolean);
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i][0], path: parts[i + 1] });
  return out;
}

async function fileDiff(dir, rel, ref = 'HEAD') {
  await stageAll(dir);
  const r = await git(dir, ['diff', '--cached', '--no-ext-diff', ref, '--', rel]);
  return r.stdout.length > 400000 ? r.stdout.slice(0, 400000) + '\n… diff truncated …\n' : r.stdout;
}

/** Unified diff between two commits (for reviews). */
async function rangeDiff(dir, from, to = 'HEAD', max = 80000) {
  const r = await git(dir, ['diff', '--no-ext-diff', '--stat', '--patch', `${from}..${to}`]);
  return r.stdout.length > max ? r.stdout.slice(0, max) + `\n… diff truncated (${r.stdout.length} chars) …\n` : r.stdout;
}

function confine(root, rel) {
  const full = path.resolve(root, rel);
  const r = path.relative(root, full);
  if (!r || r.startsWith('..') || path.isAbsolute(r)) throw new Error('path escapes the project: ' + rel);
  return full;
}

/** Blob id of `ref:rel`, or null if the path does not exist there. */
async function blobAt(dir, ref, rel) {
  const r = await git(dir, ['rev-parse', '-q', '--verify', `${ref}:${rel}`], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}
async function blobOfFile(dir, rel, file) {
  if (!(await exists(file))) return null;
  return (await git(dir, ['hash-object', `--path=${rel}`, '--', file])).stdout.trim();
}

/**
 * Copy one changed file from a worktree onto the user's disk.
 * `ref` is the commit the change was made against: if the user's copy no longer matches it, the
 * file is reported as a conflict and left alone unless `force`.
 */
async function applyFile(b, dir, rel, ref, { force = false } = {}) {
  const src = confine(dir, rel);
  const dst = confine(b.applyRoot, rel);
  if (!force) {
    const [expected, actual] = await Promise.all([blobAt(dir, ref, rel), blobOfFile(dir, rel, dst)]);
    if (expected !== actual) return { path: rel, conflict: true };
  }
  if (await exists(src)) {
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    const tmp = path.join(path.dirname(dst), `.${path.basename(dst)}.phantom-agent-${process.pid}`);
    await fsp.copyFile(src, tmp);
    try { const mode = (await fsp.stat(dst)).mode; await fsp.chmod(tmp, mode); } catch { /* new file */ }
    try { await fsp.rename(tmp, dst); } catch { await fsp.copyFile(tmp, dst); await fsp.rm(tmp, { force: true }); }
    return { path: rel, applied: 'written' };
  }
  await fsp.rm(dst, { force: true });
  return { path: rel, applied: 'deleted' };
}

/** Undo one file in a worktree back to `ref`. */
async function revertFile(dir, rel, ref = 'HEAD') {
  confine(dir, rel);
  if (await blobAt(dir, ref, rel)) await git(dir, ['checkout', ref, '--', rel]);
  else { await git(dir, ['rm', '-q', '--cached', '--ignore-unmatch', '--', rel]); await fsp.rm(path.join(dir, rel), { force: true }); }
}

/** Commit just these paths (accepted changes become the worktree's new base). */
async function commitPaths(dir, rels, message) {
  if (!rels.length) return;
  await stageAll(dir);
  await git(dir, ['commit', '-q', '--no-verify', '--allow-empty', '-m', message, '--', ...rels]);
}

module.exports = {
  git, repoOf, prepareBase, refreshBase, addWorktree, resetWorktree, removeWorktree, commitAll, commitPaths, head,
  changes, fileDiff, rangeDiff, applyFile, revertFile, stageAll, confine, LINKED
};
