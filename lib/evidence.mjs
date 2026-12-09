// Evidence the tool takes itself: proof runs, red-first runs and knockout experiments.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dirtyFiles, fail, git, isDirty, nowIso, readJson, sh, short, tail, withWorktree, writeJson } from './util.mjs';

// Evidence is kept per PR: two PRs built at the same time may share an ask. Records from before that sit in evidence/.
const evidenceFile = (dir, pr, askId) => path.join(dir, 'evidence', pr, `${askId}.json`);

export function readEvidence(dir, pr, askId) {
  return readJson(evidenceFile(dir, pr, askId), null) ?? readJson(path.join(dir, 'evidence', `${askId}.json`), null);
}

// A command that passed at a commit on a clean tree passes there again: a proof and check.unit are often the same
// command, and a re-run after nothing changed only costs time. Failures are never reused (a flaky run gets its retry).
const runFile = (dir, sha, cmd) => path.join(dir, 'runs', `${crypto.createHash('sha256').update(`${sha}\0${cmd}`).digest('hex').slice(0, 16)}.json`);

export function cachedRun(dir, sha, cmd) {
  const rec = readJson(runFile(dir, sha, cmd), null);
  return rec && rec.cmd === cmd && rec.sha === sha && rec.code === 0 ? { code: 0, out: rec.out, cached: true, seconds: rec.seconds } : null;
}

export function saveRun(dir, sha, cmd, r, seconds) {
  if (r.code === 0) writeJson(runFile(dir, sha, cmd), { sha, cmd, code: 0, out: r.out, seconds, ts: nowIso() });
}

// Run cmd at HEAD from the repo root, or reuse a pass at this commit. `given` is a result run elsewhere (grd prove).
export function runAtHead(root, dir, cmd, given) {
  const sha = git(root, ['rev-parse', 'HEAD']);
  const clean = !isDirty(root);
  if (given) return { ...given, sha };
  const hit = clean ? cachedRun(dir, sha, cmd) : null;
  if (hit) return { ...hit, sha };
  const started = Date.now();
  const r = sh(cmd, { cwd: root });
  const seconds = Math.round((Date.now() - started) / 1000);
  if (clean) saveRun(dir, sha, cmd, r, seconds);
  return { ...r, sha, seconds };
}

// Run an ask's proof at HEAD. The record names the commit, so a later code change makes it stale.
export function runEvidence(root, dir, pr, askId, cmd, { given, wroteAfter } = {}) {
  const before = dirtyFiles(root);
  const dirty = before.length > 0;
  const r = runAtHead(root, dir, cmd, given);
  // A proof that writes files git can see (a report, coverage, snapshots) would make every later run dirty.
  // Files the last run of this proof wrote still count when they are why the tree is dirty now.
  const prevWrote = readEvidence(dir, pr, askId)?.wrote || [];
  const wrote = wroteAfter ?? dirtyFiles(root).filter((f) => !before.includes(f) || prevWrote.includes(f));
  const log = path.join(dir, 'evidence', pr, `${askId}.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, `$ ${cmd}\n# at ${r.sha}${dirty ? ' (working tree dirty)' : ''}${r.cached ? ' (reused: it passed at this commit before)' : ''}\n\n${r.out}\n# exit ${r.code}\n`);
  const rec = { ask: askId, pr, cmd, exit: r.code, sha: r.sha, dirty, wrote, cached: !!r.cached, ts: nowIso(), seconds: r.seconds ?? 0, log: path.relative(dir, log) };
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
  const n = fs.readdirSync(runs).filter((f) => isRunRecord(f, pr)).length + 1;
  const stem = `${pr}-${n}`;
  fs.writeFileSync(path.join(runs, `${stem}.base.log`), `$ ${cmd}\n# at ${mergeBase} with tests from ${short(head)}: ${testFiles.join(', ')}\n\n${baseRun.out}\n# exit ${baseRun.code}\n`);
  fs.writeFileSync(path.join(runs, `${stem}.head.log`), `$ ${cmd}\n# at ${head}\n\n${headRun.out}\n# exit ${headRun.code}\n`);
  const rec = { pr, cmd, expect, base: mergeBase, sha: head, tests: testFiles, baseExit: baseRun.code, baseMatched: matched, headExit: headRun.code, ok, ts: nowIso() };
  writeJson(path.join(runs, `${stem}.json`), rec);
  return { rec, baseOut: baseRun.out, headOut: headRun.out };
}

// Seen failing once: the ask's proof, run at the base with this PR's test files copied in, must fail. A proof that
// passes on the base without the change proves nothing about the change.
const proofRedFile = (dir, pr, askId) => path.join(dir, 'evidence', pr, `${askId}.red.json`);
export const readProofRed = (dir, pr, askId) => readJson(proofRedFile(dir, pr, askId), null);

export function runProofRed(root, dir, { pr, base, ask, depDirs }) {
  if (!ask.proof) fail(`${ask.id} has no proof in the plan`);
  if (isDirty(root)) fail('commit your work first: the base run copies the committed test files');
  const head = git(root, ['rev-parse', 'HEAD']);
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  const testFiles = changedTestFiles(root, base);
  const r = withWorktree(root, mergeBase, depDirs, (wt) => {
    for (const f of testFiles) {
      fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
      fs.writeFileSync(path.join(wt, f), git(root, ['show', `HEAD:${f}`], { trim: false }));
    }
    return sh(ask.proof, { cwd: wt });
  });
  const rec = { ask: ask.id, pr, cmd: ask.proof, exit: r.code, base: mergeBase, sha: head, tests: testFiles, ts: nowIso(), tail: tail(r.out, 20) };
  writeJson(proofRedFile(dir, pr, ask.id), rec);
  return rec;
}

// Has this ask's proof been seen failing: a red run of it on the base, or a red-first run of the same command.
export function proofSeenRed(dir, pr, ask) {
  const rec = readProofRed(dir, pr, ask.id);
  if (rec && rec.cmd === ask.proof && rec.exit !== 0) return true;
  return readRedFirst(dir, pr).some((r) => r.ok && r.cmd === ask.proof);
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

const isRunRecord = (f, pr) => f.startsWith(`${pr}-`) && /^\d+\.json$/.test(f.slice(pr.length + 1));

export function readRedFirst(dir, pr) {
  const runs = path.join(dir, 'redfirst');
  if (!fs.existsSync(runs)) return [];
  return fs
    .readdirSync(runs)
    .filter((f) => isRunRecord(f, pr))
    .sort((a, b) => Number(a.slice(pr.length + 1, -5)) - Number(b.slice(pr.length + 1, -5)))
    .map((f) => readJson(path.join(runs, f)));
}

// Test files this branch adds (not edits): new tests must be shown red, so a PR that adds one cannot skip red-first.
export function addedTestFiles(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  return git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=A', mergeBase, 'HEAD']).split('\n').filter((f) => f && isTestFile(f));
}

// A PR with no new behavior to pin (a refactor, config, docs, tooling) needs no new test: no test beats a bad one.
const skipFile = (dir, pr) => path.join(dir, 'redfirst', `${pr}-skip.json`);
export const readRedFirstSkip = (dir, pr) => readJson(skipFile(dir, pr), null);

export function skipRedFirst(root, dir, { pr, base, why }) {
  if (!why?.trim()) fail('--why is required: what about this PR needs no new test (a refactor the existing tests cover, config, docs)');
  const added = addedTestFiles(root, base);
  if (added.length) fail(`this PR adds test files (${added.join(', ')}): new tests must be shown red with \`grd redfirst --expect\`, not skipped`);
  const rec = { pr, why: why.trim(), sha: git(root, ['rev-parse', 'HEAD']), ts: nowIso() };
  writeJson(skipFile(dir, pr), rec);
  return rec;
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
