// Shared helpers: git, shell, paths, state files, argument parsing.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class GdError extends Error {}

export const fail = (msg) => {
  throw new GdError(msg);
};

// Run git. Returns trimmed stdout, or null when allowFail and git exits non-zero.
export function git(cwd, args, { allowFail = false, trim = true } = {}) {
  // quotePath off: non-ASCII file names come back as they are, not as quoted octal escapes.
  const r = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) {
    if (allowFail) return null;
    fail(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  }
  return trim ? r.stdout.trim() : r.stdout;
}

// Run a shell command. Output is stdout followed by stderr.
export function sh(cmd, { cwd, input, env, timeoutMs = 30 * 60 * 1000 } = {}) {
  const r = spawnSync(cmd, {
    cwd,
    shell: true,
    input,
    env,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const code = r.status === null ? (r.error?.code === 'ETIMEDOUT' ? 124 : 1) : r.status;
  return { code, out, stdout: r.stdout || '', timedOut: r.error?.code === 'ETIMEDOUT' };
}

// The same, without blocking: commands that do not depend on each other (a panel of reviewers, proofs) run side by side.
export function shAsync(cmd, { cwd, input, timeoutMs = 30 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd, shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? 124 : code ?? 1, out: stdout + stderr, stdout, timedOut });
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: 1, out: stdout + stderr, stdout, timedOut });
    });
  });
}

// Run fns with at most `jobs` at a time; results keep the input order.
export async function limit(jobs, fns) {
  const out = new Array(fns.length);
  let next = 0;
  const worker = async () => {
    while (next < fns.length) {
      const i = next++;
      out[i] = await fns[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, fns.length)) }, worker));
  return out;
}

export function repoRoot(cwd = process.cwd()) {
  const root = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (!root) fail('not inside a git repository');
  return root;
}

// One .grounded per repository, in the main checkout, shared by every worktree: PRs built side by side in their own
// worktrees see the same feature. A bare repository with worktrees keeps it inside the bare directory.
export function gdDir(root) {
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { allowFail: true });
  if (!common) return path.join(root, '.grounded');
  return path.basename(common) === '.git' ? path.join(path.dirname(common), '.grounded') : path.join(common, 'grounded');
}

export const currentBranch = (root) => git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);

// Hold a lock file while fn runs, so grd processes in parallel worktrees do not interleave a read-modify-write.
export function withLock(file, fn, timeoutMs = 10000) {
  const lock = `${file}.lock`;
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (Date.now() > until) fail(`${lock} is held by another grd: delete it if no grd is running`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

// Keep .grounded out of git without touching the team's .gitignore.
export function ensureExcluded(root) {
  const common = git(root, ['rev-parse', '--git-common-dir']);
  const file = path.resolve(root, common, 'info', 'exclude');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!text.split('\n').includes('.grounded/')) {
    fs.appendFileSync(file, (text && !text.endsWith('\n') ? '\n' : '') + '.grounded/\n');
  }
}

// The feature whose state records this branch as one of its PRs, when exactly one does: features can then run at once
// in separate worktrees of one repo. Any other branch follows `current`, the feature `grd init` named last.
function branchFeature(root) {
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true });
  if (!branch || branch === 'HEAD') return null;
  const features = path.join(gdDir(root), 'features');
  if (!fs.existsSync(features)) return null;
  const owners = fs.readdirSync(features).filter((slug) => {
    const state = readJson(path.join(features, slug, 'state.json'), null);
    return state?.prs && Object.hasOwn(state.prs, branch);
  });
  return owners.length === 1 ? owners[0] : null;
}

export function currentFeature(root) {
  const file = path.join(gdDir(root), 'current');
  const owner = branchFeature(root);
  if (!owner && !fs.existsSync(file)) fail('no active feature: run `grd init <slug>` first');
  const slug = owner || fs.readFileSync(file, 'utf8').trim();
  const dir = path.join(gdDir(root), 'features', slug);
  if (!fs.existsSync(dir)) fail(`active feature ${slug} has no folder at ${dir}`);
  return { slug, dir };
}

export function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    fail(`${file} is not valid JSON (${e.message}): fix or delete it`);
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export const readState = (dir) => readJson(path.join(dir, 'state.json'), {});
export const writeState = (dir, state) => writeJson(path.join(dir, 'state.json'), state);

// The PR this branch works on. Each branch (each worktree) has its own, so independent PRs can be built at once.
// A state written before branches were tracked holds one PR for the whole feature.
export function currentPr(root, state) {
  const branch = currentBranch(root);
  if (state.prs) return state.prs[branch] ? { ...state.prs[branch], branch } : null;
  return state.pr ? { pr: state.pr, base: state.base, prStarted: state.prStarted, branch } : null;
}

// Every PR started so far, by branch.
export function startedPrs(state) {
  if (state.prs) return Object.entries(state.prs).map(([branch, e]) => ({ ...e, branch }));
  return state.pr ? [{ pr: state.pr, base: state.base, prStarted: state.prStarted, branch: null }] : [];
}

const CONFIG_DEFAULTS = {
  // panel: commands run side by side for a full round. rounds: full plus fix-check rounds of a PR. planRounds: of the plan.
  review: { command: '', panel: [], rounds: 2, planRounds: 2, stopAt: 'medium', sameModelOk: '' },
  prove: { jobs: 1 },
  builder: { model: '' },
  redfirst: { required: true, code: '' },
  check: { unit: '', lint: '', typecheck: '', none: '' },
  deps: { timeoutMs: 8000 },
  guessReviewDays: 14,
  ui: { baseUrl: '', sizes: '', storageState: '' },
  polish: { command: '', passes: 2 },
  depDirs: ['node_modules', '.venv', 'venv', 'vendor'],
};

export function readConfig(root) {
  const local = readJson(path.join(gdDir(root), 'config.json'), {});
  return deepMerge(structuredClone(CONFIG_DEFAULTS), local);
}

function deepMerge(base, over) {
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') deepMerge(base[k], v);
    else base[k] = v;
  }
  return base;
}

export function setConfig(root, key, raw) {
  const file = path.join(gdDir(root), 'config.json');
  const conf = readJson(file, {});
  let value = raw;
  if (raw === 'true' || raw === 'false') value = raw === 'true';
  else if (/^-?\d+$/.test(raw)) value = Number(raw);
  else if (/^[[{]/.test(raw.trim())) {
    try {
      value = JSON.parse(raw);
    } catch {
      fail(`${key}: the value looks like JSON but does not parse`);
    }
  }
  const parts = key.split('.');
  let node = conf;
  for (const p of parts.slice(0, -1)) node = node[p] ??= {};
  node[parts.at(-1)] = value;
  writeJson(file, conf);
  return value;
}

export const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
export const short = (sha) => (sha || '').slice(0, 8);

// Argument parsing: positionals, --flag value, --bool, and everything after `--` as one command.
export function parseArgs(argv, booleans = []) {
  const out = { _: [], flags: {}, rest: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) out.flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (booleans.includes(a.slice(2))) out.flags[a.slice(2)] = true;
      else {
        if (i + 1 >= argv.length) fail(`${a} needs a value`);
        out.flags[a.slice(2)] = argv[++i];
      }
    } else out._.push(a);
  }
  return out;
}

// Quote each word so a command given after `--` survives the shell.
export const joinCommand = (words) =>
  words.length === 1 ? words[0] : words.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(' ');

// A path the user typed, relative to where they stand, as a path relative to the repo root.
export function toRepoPath(root, p, cwd = process.cwd()) {
  const rel = path.relative(root, path.resolve(cwd, p));
  if (rel.startsWith('..') || path.isAbsolute(rel)) fail(`${p} is outside the repository`);
  return rel.split(path.sep).join('/');
}

// Files changed on this branch since it left the base (the merge-base, so new commits on the base do not count),
// committed or not, plus untracked files. .grounded is excluded.
export function changedFiles(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  const tracked = git(root, ['diff', '--name-only', mergeBase, '--']).split('\n');
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']).split('\n');
  return [...new Set([...tracked, ...untracked])].filter((f) => f && !f.startsWith('.grounded/')).sort();
}

export function dirtyFiles(root) {
  return git(root, ['status', '--porcelain']).split('\n').filter((l) => l && !l.slice(3).startsWith('.grounded')).map((l) => l.slice(3));
}

export const isDirty = (root) => dirtyFiles(root).length > 0;

export function defaultBaseRef(root) {
  for (const name of ['main', 'master', 'develop']) {
    if (git(root, ['rev-parse', '--verify', '--quiet', name], { allowFail: true })) return name;
  }
  fail('no main, master or develop branch: pass --base <ref>');
}

// Evidence is stale when the code changed after it was taken.
export function staleReason(root, sha) {
  if (git(root, ['cat-file', '-t', sha], { allowFail: true }) !== 'commit') return 'its commit no longer exists';
  if (git(root, ['merge-base', '--is-ancestor', sha, 'HEAD'], { allowFail: true }) === null) return 'its commit is not an ancestor of HEAD';
  const changed = git(root, ['diff', '--name-only', sha, 'HEAD', '--', '.', ':(exclude).grounded']);
  if (changed) return `code changed since ${short(sha)}: ${changed.split('\n').slice(0, 5).join(', ')}`;
  return null;
}

// Simple glob: `dir/` matches a folder, `*` matches inside one path part, `**` matches across parts.
export function globToRegex(glob) {
  if (glob.endsWith('/')) glob += '**';
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') {
        re += '(?:.*/)?';
        i++;
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export const matchesAny = (file, globs) => globs.some((g) => globToRegex(g).test(file));

// Run fn inside a temporary detached worktree at ref, with dependency folders linked from the main checkout.
export function withWorktree(root, ref, depDirs, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grd-wt-'));
  git(root, ['worktree', 'add', '--detach', '--quiet', tmp, ref]);
  try {
    for (const dep of depDirs) {
      const src = path.join(root, dep);
      if (fs.existsSync(src) && !fs.existsSync(path.join(tmp, dep))) fs.symlinkSync(src, path.join(tmp, dep));
    }
    return fn(tmp);
  } finally {
    git(root, ['worktree', 'remove', '--force', tmp], { allowFail: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    git(root, ['worktree', 'prune'], { allowFail: true });
  }
}

export const tail = (text, lines = 40) => text.split('\n').slice(-lines).join('\n');
