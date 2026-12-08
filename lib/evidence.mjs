// Evidence the tool takes itself: proof runs, red-first runs and knockout experiments.
import fs from 'node:fs';
import path from 'node:path';
import { dirtyFiles, fail, git, isDirty, nowIso, readJson, sh, short, tail, withWorktree, writeJson } from './util.mjs';

// Evidence is kept per PR: two PRs built at the same time may share an ask. Records from before that sit in evidence/.
const evidenceFile = (dir, pr, askId) => path.join(dir, 'evidence', pr, `${askId}.json`);

export function readEvidence(dir, pr, askId) {
  return readJson(evidenceFile(dir, pr, askId), null) ?? readJson(path.join(dir, 'evidence', `${askId}.json`), null);
}

// Run an ask's proof at HEAD. The record names the commit, so a later code change makes it stale.
export function runEvidence(root, dir, pr, askId, cmd) {
  const before = dirtyFiles(root);
  const dirty = before.length > 0;
  const sha = git(root, ['rev-parse', 'HEAD']);
  const started = Date.now();
  const r = sh(cmd, { cwd: root });
  // A proof that writes files git can see (a report, coverage, snapshots) would make every later run dirty.
  // Files the last run of this proof wrote still count when they are why the tree is dirty now.
  const prevWrote = readEvidence(dir, pr, askId)?.wrote || [];
  const wrote = dirtyFiles(root).filter((f) => !before.includes(f) || prevWrote.includes(f));
  const log = path.join(dir, 'evidence', pr, `${askId}.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, `$ ${cmd}\n# at ${sha}${dirty ? ' (working tree dirty)' : ''}\n\n${r.out}\n# exit ${r.code}\n`);
  const rec = { ask: askId, pr, cmd, exit: r.code, sha, dirty, wrote, ts: nowIso(), seconds: Math.round((Date.now() - started) / 1000), log: path.relative(dir, log) };
  writeJson(evidenceFile(dir, pr, askId), rec);
  return { rec, out: r.out };
}

const TEST_PATTERN = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py|rb)$|(^|\/)test_[^/]*\.py$|Test\.(java|kt|cs)$|_spec\.rb$/;
export const isTestFile = (f) => TEST_PATTERN.test(f);

// Words every failing test prints. An --expect made of them would match any failure, including an import error.
const GENERIC_EXPECT = /^(error|errors|fail|failed|failure|failing|assert|assertion|assertionerror|expected|exception|throw|thrown|not ok|false|true|undefined|null|none|test|tests|ok|wrong)$/i;

// null when the expected message can tell a real red from any other failure, else why not.
export function expectProblem(expect) {
  if (!expect?.trim()) return '--expect is required: a piece of the failure message that names the missing behavior, so a test that fails for the wrong reason (an import error) does not count';
  if (GENERIC_EXPECT.test(expect.trim())) return `--expect "${expect}" is too generic: any failing test prints it. Use the message your new assertion prints, like LOST_CENTS or EXPIRED_TOKEN_ACCEPTED`;
  return null;
}

// Test files changed since the base (what a run with no --tests picks up).
export function changedTestFiles(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  return git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=AM', mergeBase, 'HEAD']).split('\n').filter((f) => f && isTestFile(f));
}

// The new tests must fail on the base for the stated reason, and pass on HEAD.
export function runRedFirst(root, dir, { pr, base, cmd, expect, tests, depDirs }) {
  const bad = expectProblem(expect);
  if (bad) fail(bad);
  if (isDirty(root)) fail('commit your work first: red-first compares the base with HEAD');
  const head = git(root, ['rev-parse', 'HEAD']);
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  const testFiles = tests?.length
    ? tests
    : git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=AM', mergeBase, 'HEAD']).split('\n').filter((f) => f && isTestFile(f));
  if (!testFiles.length) fail(`no test files changed since ${short(mergeBase)}: pass --tests <path,...>`);

  const baseRun = withWorktree(root, mergeBase, depDirs, (wt) => {
    for (const f of testFiles) {
      const content = git(root, ['show', `HEAD:${f}`], { trim: false });
      fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
      fs.writeFileSync(path.join(wt, f), content);
    }
    return sh(cmd, { cwd: wt });
  });
  const headRun = sh(cmd, { cwd: root });

  const matched = baseRun.out.includes(expect);
  const ok = baseRun.code !== 0 && matched && headRun.code === 0;
  const runs = path.join(dir, 'redfirst');
  fs.mkdirSync(runs, { recursive: true });
  const n = fs.readdirSync(runs).filter((f) => f.startsWith(`${pr}-`) && f.endsWith('.json')).length + 1;
  const stem = `${pr}-${n}`;
  fs.writeFileSync(path.join(runs, `${stem}.base.log`), `$ ${cmd}\n# at ${mergeBase} with tests from ${short(head)}: ${testFiles.join(', ')}\n\n${baseRun.out}\n# exit ${baseRun.code}\n`);
  fs.writeFileSync(path.join(runs, `${stem}.head.log`), `$ ${cmd}\n# at ${head}\n\n${headRun.out}\n# exit ${headRun.code}\n`);
  const rec = { pr, cmd, expect, base: mergeBase, sha: head, tests: testFiles, baseExit: baseRun.code, baseMatched: matched, headExit: headRun.code, ok, ts: nowIso() };
  writeJson(path.join(runs, `${stem}.json`), rec);
  return { rec, baseOut: baseRun.out, headOut: headRun.out };
}

// A red-first run stays good until its tests change: later code fixes are covered by the proofs, not by this.
export function redFirstStale(root, rec) {
  if (git(root, ['cat-file', '-t', rec.sha], { allowFail: true }) !== 'commit') return 'its commit no longer exists';
  if (git(root, ['merge-base', '--is-ancestor', rec.sha, 'HEAD'], { allowFail: true }) === null) return 'its commit is not an ancestor of HEAD';
  const changed = git(root, ['diff', '--name-only', rec.sha, 'HEAD', '--', ...rec.tests]);
  return changed ? `the tests changed since ${short(rec.sha)}: ${changed.split('\n').join(', ')}` : null;
}

// Test files changed on this branch that the run never saw: added or edited after it, or left out with --tests.
export function redFirstUncovered(root, base, rec) {
  return changedTestFiles(root, base).filter((f) => !rec.tests.includes(f));
}

export function readRedFirst(dir, pr) {
  const runs = path.join(dir, 'redfirst');
  if (!fs.existsSync(runs)) return [];
  return fs
    .readdirSync(runs)
    .filter((f) => f.startsWith(`${pr}-`) && f.endsWith('.json'))
    .sort((a, b) => Number(a.slice(pr.length + 1, -5)) - Number(b.slice(pr.length + 1, -5)))
    .map((f) => readJson(path.join(runs, f)));
}

// Knock out lines in a throwaway worktree and see which checks notice.
export function runKnockout(root, dir, { target, replace, cmd, depDirs }) {
  const m = target.match(/^(.+?):(\d+)(?:-(\d+))?$/);
  if (!m) fail('target is <file>:<line> or <file>:<from>-<to>');
  const [, file, fromS, toS] = m;
  const from = Number(fromS);
  const to = Number(toS || fromS);
  if (to < from) fail('the range ends before it starts');
  const sha = git(root, ['rev-parse', 'HEAD']);
  const dirty = isDirty(root);

  const result = withWorktree(root, 'HEAD', depDirs, (wt) => {
    const full = path.join(wt, file);
    if (!fs.existsSync(full)) fail(`${file} is not in HEAD (knockout runs on committed code)`);
    const lines = fs.readFileSync(full, 'utf8').split('\n');
    if (to > lines.length) fail(`${file} has ${lines.length} lines`);
    // The baseline runs on the same committed code, before the knockout, so the two runs differ only by the knockout.
    const baseline = sh(cmd, { cwd: wt });
    const removed = lines.slice(from - 1, to);
    lines.splice(from - 1, to - from + 1, ...(replace === undefined ? [] : [replace]));
    fs.writeFileSync(full, lines.join('\n'));
    const knocked = sh(cmd, { cwd: wt });
    return { removed, baseline, knocked };
  });

  const outDir = path.join(dir, 'knockouts');
  fs.mkdirSync(outDir, { recursive: true });
  const n = fs.readdirSync(outDir).filter((f) => f.endsWith('.log')).length + 1;
  const log = path.join(outDir, `K${n}.log`);
  fs.writeFileSync(
    log,
    `target ${target} at ${sha}${dirty ? ' (uncommitted changes are not in the knockout)' : ''}\nremoved:\n${result.removed.map((l) => `  ${l}`).join('\n')}\n` +
      (replace === undefined ? '' : `replaced with:\n  ${replace}\n`) +
      `\n$ ${cmd}\n# baseline exit ${result.baseline.code}, knocked out exit ${result.knocked.code}\n\n${result.knocked.out}\n`,
  );
  return { id: `K${n}`, log, dirty, removed: result.removed, baselineExit: result.baseline.code, knockedExit: result.knocked.code, knockedTail: tail(result.knocked.out, 30) };
}
