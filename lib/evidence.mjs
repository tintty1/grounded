// Evidence the tool takes itself: proof runs, red-first runs and knockout experiments.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentBranch, dirtyFiles, fail, git, isDirty, nowIso, readConfig, readJson, sh, short, tail, withWorktree, writeJson } from './util.mjs';

// Evidence is kept per PR: two PRs built at the same time may share an ask. Records from before that sit in evidence/.
const evidenceFile = (dir, pr, askId) => path.join(dir, 'evidence', pr, `${askId}.json`);

export function readEvidence(dir, pr, askId) {
  return readJson(evidenceFile(dir, pr, askId), null) ?? readJson(path.join(dir, 'evidence', `${askId}.json`), null);
}

// The build of a library's artifact (grounded-verify.json with "kind": "library"), as grd last ran it on this branch.
// Each worktree of a feature builds its own artifact, so the record is kept per branch.
export const buildFile = (root, dir) => path.join(dir, 'verify', 'build', `${encodeURIComponent(currentBranch(root))}.json`);
const readBuild = (root, dir) => readJson(buildFile(root, dir), null);

// The commit the artifact on disk was built from by grd, or null when it cannot be trusted: the build failed, ran on
// uncommitted code, wrote files git sees, or an artifact grd did not build was put in since (grd verify red).
export function builtAt(root, dir) {
  const b = readBuild(root, dir);
  return b && b.exit === 0 && !b.dirty && !b.wrote?.length && !b.invalid ? b.sha : null;
}

// A command that passed at a commit on a clean tree passes there again: a proof and check.unit are often the same
// command, and a re-run after nothing changed only costs time. Failures are never reused (a flaky run gets its retry).
// In a library repo a run is tied to the build it ran on too: a pass against an older artifact is not reused.
const runFile = (root, dir, sha, cmd) => {
  const build = readBuild(root, dir)?.ts;
  return path.join(dir, 'runs', `${crypto.createHash('sha256').update(`${sha}\0${cmd}${build ? `\0${build}` : ''}`).digest('hex').slice(0, 16)}.json`);
};

export function cachedRun(root, dir, sha, cmd) {
  const rec = readJson(runFile(root, dir, sha, cmd), null);
  return rec && rec.cmd === cmd && rec.sha === sha && rec.code === 0 ? { code: 0, out: rec.out, cached: true, seconds: rec.seconds } : null;
}

export function saveRun(root, dir, sha, cmd, r, seconds) {
  if (r.code === 0) writeJson(runFile(root, dir, sha, cmd), { sha, cmd, code: 0, out: r.out, seconds, ts: nowIso() });
}

// Run cmd at HEAD from the repo root, or reuse a pass at this commit. `given` is a result run elsewhere (grd prove).
export function runAtHead(root, dir, cmd, given) {
  const sha = git(root, ['rev-parse', 'HEAD']);
  const clean = !isDirty(root);
  if (given) return { ...given, sha };
  const hit = clean ? cachedRun(root, dir, sha, cmd) : null;
  if (hit) return { ...hit, sha };
  const started = Date.now();
  const r = sh(cmd, { cwd: root });
  const seconds = Math.round((Date.now() - started) / 1000);
  if (clean) saveRun(root, dir, sha, cmd, r, seconds);
  return { ...r, sha, seconds };
}

// The note on an item whose command another item ran at the same clean commit: it is credited from that run.
export const creditNote = (first) => `same command as ${first}: credited from that run`;

// Run an ask's proof at HEAD. The record names the commit, so a later code change makes it stale.
// credited: the item whose run of the same command `given` is (grd prove runs each command once).
export function runEvidence(root, dir, pr, askId, cmd, { given, wroteAfter, credited } = {}) {
  const before = dirtyFiles(root);
  const dirty = before.length > 0;
  const r = runAtHead(root, dir, cmd, given);
  // A proof that writes files git can see (a report, coverage, snapshots) would make every later run dirty.
  // Files the last run of this proof wrote still count when they are why the tree is dirty now.
  const prevWrote = readEvidence(dir, pr, askId)?.wrote || [];
  const wrote = wroteAfter ?? dirtyFiles(root).filter((f) => !before.includes(f) || prevWrote.includes(f));
  const log = path.join(dir, 'evidence', pr, `${askId}.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const note = credited ? `\n# ${creditNote(credited)}` : r.cached ? ' (reused: it passed at this commit before)' : '';
  fs.writeFileSync(log, `$ ${cmd}\n# at ${r.sha}${dirty ? ' (working tree dirty)' : ''}${note}\n\n${r.out}\n# exit ${r.code}\n`);
  const rec = {
    ask: askId, pr, cmd, exit: r.code, sha: r.sha, dirty, wrote, cached: !credited && !!r.cached, ts: nowIso(), seconds: r.seconds ?? 0, log: path.relative(dir, log), built: builtAt(root, dir),
    ...(credited ? { credited } : {}),
  };
  writeJson(evidenceFile(dir, pr, askId), rec);
  return { rec, out: r.out };
}

// The newest clean commit grd recorded work at for a PR (a proof, red-first, the checks, a review round), strictly past
// the commit the PR started from, or null. pr start uses it to tell whether a PR whose branch is gone was merged.
// A record on uncommitted work, or at the start commit itself, says nothing about the PR's own commits.
export function lastRecordedCommit(root, dir, pr, fork) {
  if (!fork) return null;
  const files = [];
  const list = (d, keep) => (fs.existsSync(d) ? fs.readdirSync(d).filter(keep).map((f) => path.join(d, f)) : []);
  files.push(...list(path.join(dir, 'evidence', pr), (f) => f.endsWith('.json')));
  files.push(...list(path.join(dir, 'redfirst'), (f) => isRunRecord(f, pr)));
  files.push(path.join(dir, 'check', `${pr}.json`));
  files.push(...list(path.join(dir, 'review', pr), (f) => f.startsWith('round-')).map((d) => path.join(d, 'meta.json')));
  const past = (sha) => sha !== fork && git(root, ['merge-base', '--is-ancestor', fork, sha], { allowFail: true }) !== null;
  const recs = files.map((f) => readJson(f, null)).filter((r) => r?.sha && r.ts && !r.dirty && past(r.sha));
  recs.sort((x, y) => x.ts.localeCompare(y.ts));
  return recs.at(-1)?.sha || null;
}

const TEST_PATTERN = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|py|rb)$|(^|\/)test_[^/]*\.py$|Test\.(java|kt|cs)$|_spec\.rb$/;
export const isTestFile = (f) => TEST_PATTERN.test(f);

// redfirst.code: comma-separated paths or globs (`*` within a folder, `**` across folders) of files that sit where tests
// live but are the code under test, such as a repo's own check scripts in tests/. They stay at the base's version in
// red-first runs and are never asked to be shown red.
function globRe(g) {
  const s = g.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\0').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\0/g, '.*');
  return new RegExp(`^${s}$`);
}
export function testFilter(root) {
  const code = String(readConfig(root).redfirst?.code || '').split(',').map((g) => g.trim()).filter(Boolean).map(globRe);
  return (f) => isTestFile(f) && !code.some((re) => re.test(f));
}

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
  const isTest = testFilter(root);
  return git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=AM', mergeBase, 'HEAD']).split('\n').filter((f) => f && isTest(f));
}

// The skeleton commit of a PR whose new code cannot compile at the base: the new API with naive bodies, committed
// with the tests. It is on this branch (an ancestor of HEAD, not HEAD) and not already on the base. Trunk merged into
// the branch after it moves the merge-base past it, so the base is not required to be its ancestor.
function skeletonCommit(root, stub, mergeBase, head) {
  const sha = git(root, ['rev-parse', '--verify', '--quiet', `${stub}^{commit}`], { allowFail: true });
  if (!sha) fail(`--stub ${stub} is not a commit`);
  if (sha === mergeBase) fail(`--stub ${stub} is the base: commit the tests and a skeleton (the new API with naive bodies) first, then name that commit`);
  if (sha === head) fail(`--stub ${stub} is HEAD itself: at the base it would put in the finished code. Name the earlier commit with the naive bodies`);
  if (git(root, ['merge-base', '--is-ancestor', sha, head], { allowFail: true }) === null) fail(`--stub ${stub} is not on this PR's branch: name a commit between the base (${short(mergeBase)}) and HEAD`);
  if (git(root, ['merge-base', '--is-ancestor', sha, mergeBase], { allowFail: true }) !== null) fail(`--stub ${stub} is already on the base: name the commit on this branch with the naive bodies`);
  return sha;
}

// What the skeleton changed since the branch left trunk, test files left out: [status, file] pairs. Measured from the
// skeleton's own fork point, so trunk changes merged in later are not counted as the skeleton's. Plumbing with -z:
// the user's diff settings and odd file names do not reach the list.
function skeletonChanges(root, skeleton, mergeBase, testFiles) {
  const fork = git(root, ['merge-base', mergeBase, skeleton]);
  const parts = git(root, ['diff-tree', '-r', '-z', '--name-status', '--no-renames', fork, skeleton], { trim: false }).split('\0');
  const pairs = [];
  for (let i = 0; i + 1 < parts.length; i += 2) pairs.push([parts[i], parts[i + 1]]);
  const isTest = testFilter(root);
  return pairs.filter(([, f]) => !isTest(f) && !testFiles.includes(f));
}

const chunks = (items, n = 200) => Array.from({ length: Math.ceil(items.length / n) }, (_, i) => items.slice(i * n, i * n + n));

// The skeleton of --stub, checked, and what it changes. A skeleton only adds the new code with naive bodies: a change
// to a file the base has, which the PR's final diff leaves as it was, can only break what the base already does, and
// a test that cannot load on the plain base would hide that the rest already pass there.
function skeletonFor(root, stub, mergeBase, head, testFiles) {
  const skeleton = skeletonCommit(root, stub, mergeBase, head);
  const changes = skeletonChanges(root, skeleton, mergeBase, testFiles);
  if (!changes.length) fail(`--stub ${stub} changes no file other than tests since the base: it is not a skeleton`);
  const changed = new Set(git(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', mergeBase, head], { trim: false }).split('\0'));
  const kept = changes.find(([st, f]) => st !== 'A' && !changed.has(f))?.[1];
  if (kept) fail(`the skeleton changes ${kept}, which this PR does not change: a skeleton only adds the new code with naive bodies`);
  return { skeleton, changes };
}

// The PR's test files, as committed at HEAD, into a worktree at the base: git checkout keeps the exec bit and the bytes.
function copyTests(wt, head, testFiles) {
  for (const part of chunks(testFiles)) git(wt, ['--literal-pathspecs', 'checkout', head, '--', ...part]);
}

// A tree: the fork's, with the skeleton's version of each file in files, or without it where the skeleton deleted it.
// Built in a throwaway index, so the patch needs no pathspec: a pathspec also matches what sits under a folder of
// that name, and a long list of them would need splitting.
function skeletonTree(root, fork, skeleton, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grd-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') };
  const run = (args, input) => {
    const r = spawnSync('git', args, { cwd: root, env, input, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
    if (r.status !== 0) fail(`git ${args[0]} for the skeleton failed: ${r.stderr.trim()}`);
    return r.stdout;
  };
  try {
    run(['read-tree', fork]);
    const want = new Set(files);
    const pathOf = (entry) => entry.slice(entry.indexOf('\t') + 1);
    const entries = run(['ls-tree', '-r', '-z', '--full-tree', skeleton]).split('\0').filter((e) => e && want.has(pathOf(e)));
    const present = new Set(entries.map(pathOf));
    const gone = files.filter((f) => !present.has(f)).map((f) => `0 ${'0'.repeat(fork.length)}\t${f}`);
    // Deletions first: a file can only replace a folder of the same name once the folder's files are out.
    run(['update-index', '-z', '--index-info'], [...gone, ...entries].map((e) => `${e}\0`).join(''));
    return run(['write-tree']).trim();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// The skeleton's changes, applied to the base as one patch (a three-way merge where the base moved), so trunk changes
// to the same files stay. Binary files, modes, and a file that became a folder go through git apply. The patch comes
// from plumbing with fixed prefixes and no external diff, textconv or colour, so the user's diff settings do not
// change it. A patch that does not apply is refused with what git apply said.
function applySkeleton(root, wt, skeleton, mergeBase, changes) {
  const fork = git(root, ['merge-base', mergeBase, skeleton]);
  const files = changes.map(([, f]) => f);
  const tree = skeletonTree(root, fork, skeleton, files);
  // Raw bytes: a file git diffs as text can still hold bytes that are not UTF-8.
  const args = ['diff-tree', '-r', '-p', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', fork, tree];
  const patch = spawnSync('git', args, { cwd: root, maxBuffer: 1024 * 1024 * 1024 });
  if (patch.status !== 0) fail(`git diff-tree of the skeleton failed: ${String(patch.stderr).trim()}`);
  if (!patch.stdout.length) return;
  const r = sh('git apply --3way --whitespace=nowarn', { cwd: wt, input: patch.stdout });
  if (r.code === 0) return;
  const bad = [...new Set([...r.out.matchAll(/(?:^U |patch failed: |patch to '|^error: )(\S+?)(?::\d+|'| already exists| does not exist|: )/gm)].map((m) => m[1]))].filter((f) => files.includes(f));
  const conflict = /patch failed|does not apply|with conflicts|^U /m.test(r.out);
  fail(`the skeleton ${short(skeleton)} does not apply on the base ${short(mergeBase)} (${bad.join(', ') || files.slice(0, 5).join(', ')}). ${conflict ? 'The base changed the same lines since: rebase the skeleton onto the base, or name a later commit. ' : ''}git apply said:\n${tail(r.out, 10)}`);
}

// The base runs of a red check, each in its own fresh worktree with the PR's tests copied in. With a skeleton the plain
// base runs first: if it passes, the tests already pass without the change (a fake red) and nothing else runs. Then a
// second, fresh worktree gets the skeleton, so nothing the first run wrote (a build output, a regenerated file) is seen.
function baseRuns(root, mergeBase, depDirs, { head, testFiles, skeleton, changes, cmd }) {
  const atBase = (prepare) => withWorktree(root, mergeBase, depDirs, (wt) => {
    if (prepare) prepare(wt);
    copyTests(wt, head, testFiles);
    return sh(cmd, { cwd: wt });
  });
  if (!skeleton) return { run: atBase() };
  const plain = atBase();
  if (plain.code === 0) return { plain };
  return { plain, run: atBase((wt) => applySkeleton(root, wt, skeleton, mergeBase, changes)) };
}

// The new tests must fail on the base for the stated reason, and pass on HEAD. With a skeleton (stub), the base run
// also gets every non-test file the skeleton commit changed, so tests of new code fail on behaviour, not on a missing
// module. At HEAD nothing is put in.
export function runRedFirst(root, dir, { pr, base, cmd, expect, tests, depDirs, stub }) {
  const bad = expectProblem(expect);
  if (bad) fail(bad);
  if (isDirty(root)) fail('commit your work first: red-first compares the base with HEAD');
  const head = git(root, ['rev-parse', 'HEAD']);
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  const testFiles = tests?.length
    ? tests
    : git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=AM', mergeBase, 'HEAD']).split('\n').filter((f) => f && testFilter(root)(f));
  if (!testFiles.length) fail(`no test files changed since ${short(mergeBase)}: pass --tests <path,...>`);
  const { skeleton, changes } = stub ? skeletonFor(root, stub, mergeBase, head, testFiles) : { skeleton: null, changes: [] };
  const stubFiles = changes.map(([, f]) => f);

  const { plain, run: baseRun } = baseRuns(root, mergeBase, depDirs, { head, testFiles, skeleton, changes, cmd });
  if (plain?.code === 0) fail('the tests pass on the base without the skeleton: they do not test the change. The skeleton breaks what the base already does; a skeleton only adds the new API with naive bodies');
  const headRun = sh(cmd, { cwd: root });

  const matched = baseRun.out.includes(expect);
  const ok = baseRun.code !== 0 && matched && headRun.code === 0;
  const runs = path.join(dir, 'redfirst');
  fs.mkdirSync(runs, { recursive: true });
  const n = fs.readdirSync(runs).filter((f) => isRunRecord(f, pr)).length + 1;
  const stem = `${pr}-${n}`;
  const withStub = skeleton ? `\n# with the skeleton ${short(skeleton)}: ${stubFiles.join(', ')}` : '';
  fs.writeFileSync(path.join(runs, `${stem}.base.log`), `$ ${cmd}\n# at ${mergeBase} with tests from ${short(head)}: ${testFiles.join(', ')}${withStub}\n\n${baseRun.out}\n# exit ${baseRun.code}\n`);
  fs.writeFileSync(path.join(runs, `${stem}.head.log`), `$ ${cmd}\n# at ${head}\n\n${headRun.out}\n# exit ${headRun.code}\n`);
  const rec = {
    pr, cmd, expect, base: mergeBase, sha: head, tests: testFiles, ...(skeleton ? { stub: skeleton, stubFiles } : {}),
    baseExit: baseRun.code, baseMatched: matched, headExit: headRun.code, ok, ts: nowIso(),
  };
  writeJson(path.join(runs, `${stem}.json`), rec);
  return { rec, baseOut: baseRun.out, headOut: headRun.out };
}

// Seen failing once: the ask's proof, run at the base with this PR's test files copied in, must fail. A proof that
// passes on the base without the change proves nothing about the change.
const proofRedFile = (dir, pr, askId) => path.join(dir, 'evidence', pr, `${askId}.red.json`);
export const readProofRed = (dir, pr, askId) => readJson(proofRedFile(dir, pr, askId), null);

// Exit codes a shell gives when the command itself could not run: not executable, not found.
const CANNOT_RUN = new Set([126, 127]);
const SKELETON_HINT = 'Commit a skeleton (the new API or script with naive bodies) and pass --stub <that commit>, or make the proof fail on behavior';

export function runProofRed(root, dir, { pr, base, ask, depDirs, stub }) {
  if (!ask.proof) fail(`${ask.id} has no proof in the plan`);
  if (isDirty(root)) fail('commit your work first: the base run copies the committed test files');
  const head = git(root, ['rev-parse', 'HEAD']);
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  const testFiles = changedTestFiles(root, base);
  const { skeleton, changes } = stub ? skeletonFor(root, stub, mergeBase, head, testFiles) : { skeleton: null, changes: [] };
  const { plain, run: r } = baseRuns(root, mergeBase, depDirs, { head, testFiles, skeleton, changes, cmd: ask.proof });
  if (plain?.code === 0) fail(`${ask.id}: the proof passes on the base without the skeleton: it does not test the change. The skeleton breaks what the base already does; a skeleton only adds the new API with naive bodies`);
  if (CANNOT_RUN.has(r.code)) fail(`${ask.id}: the proof could not run on the base (exit ${r.code}), a command not found or not executable: that is not seen failing. ${SKELETON_HINT}. Last lines:\n${tail(r.out, 10)}`);
  const rec = {
    ask: ask.id, pr, cmd: ask.proof, exit: r.code, base: mergeBase, sha: head, tests: testFiles, ...(skeleton ? { stub: skeleton, stubFiles: changes.map(([, f]) => f) } : {}),
    ts: nowIso(), tail: tail(r.out, 20),
  };
  writeJson(proofRedFile(dir, pr, ask.id), rec);
  return rec;
}

// Has this ask's proof been seen failing: a red run of it on the base, or a red-first run of the same command.
export function proofSeenRed(dir, pr, ask) {
  const rec = readProofRed(dir, pr, ask.id);
  // A proof that could not run there (126, 127) was never seen failing; records from before grd refused those count not.
  if (rec && rec.cmd === ask.proof && rec.exit !== 0 && !CANNOT_RUN.has(rec.exit)) return true;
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
  const isTest = testFilter(root);
  return git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=A', mergeBase, 'HEAD']).split('\n').filter((f) => f && isTest(f));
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
