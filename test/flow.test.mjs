// End to end: a toy repo goes through plan, investigation, red-first, evidence, review rounds and finish.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { globToRegex } from '../lib/util.mjs';

const GRD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'grd.mjs');
// Nested `node --test` runs report to this runner when NODE_TEST_CONTEXT is set, so drop it.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grd-test-'));
  const run = (cmd) => {
    const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', env: ENV });
    if (r.status !== 0) throw new Error(`${cmd}\n${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  run('git init -q -b main && git config user.email t@example.com && git config user.name t && git config commit.gpgsign false');
  return { dir, run, write: (f, s) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), s)) };
}

function grd(dir, args, { ok = true } = {}) {
  const r = spawnSync(process.execPath, [GRD, ...args], { cwd: dir, encoding: 'utf8', env: ENV });
  const out = r.stdout + r.stderr;
  if (ok) assert.equal(r.status, 0, `grd ${args.join(' ')}\n${out}`);
  else assert.notEqual(r.status, 0, `grd ${args.join(' ')} should fail\n${out}`);
  return out;
}

const PLAN = `# Feature: Split a bill

## Brief
let people split a bill

## In my words
The owner wants this, restated in my own words.

## Goal
Split a bill between people so that no cent is lost. Not tips, not currencies.

## Asks
- A1: split(1000, 3) returns shares that add up to 1000
  Proof: \`node --test\`

## Riskiest unknown
Whether callers expect integer cents. If not, the API changes.

## Must not break
The shares always add up to the total, guarded by A1.

## PRs
- PR1: split function
  Asks: A1
  Files: src/split.mjs, test/

## Out of scope
Currencies.
`;

test('a PR goes from plan to PR body, and every gate refuses on the way', () => {
  const { dir, run, write } = repo();
  write('src/money.mjs', 'export const cents = (n) => Math.round(n * 100);\n');
  write('src/split.mjs', 'export const split = (total, n) => Array(n).fill(Math.floor(total / n));\n');
  run('git add -A && git commit -qm base');
  for (let i = 0; i < 3; i++) {
    write('src/money.mjs', `export const cents = (n) => Math.round(n * 100); // ${i}\n`);
    write('src/split.mjs', `export const split = (total, n) => Array(n).fill(Math.floor(total / n)); // ${i}\n`);
    run(`git commit -qam "touch both ${i}"`);
  }

  grd(dir, ['init', 'split-bill']);
  assert.match(grd(dir, ['plan', 'check'], { ok: false }), /TODO/);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN);
  grd(dir, ['plan', 'check']);
  assert.match(fs.readFileSync(path.join(dir, '.git/info/exclude'), 'utf8'), /\.grounded\//);

  // Co-change knows money.mjs travels with split.mjs.
  assert.match(grd(dir, ['cochange', 'src/split.mjs']), /src\/money\.mjs/);

  // No PR until the plan pre-mortem is done: a reply saved by hand needs a recorded reviewer too.
  assert.match(grd(dir, ['pr', 'start', 'PR1'], { ok: false }), /plan review \(pre-mortem\): no round yet/);
  const planAsk = grd(dir, ['review', 'prompt', '--plan']).match(/plan review round 1: (\S+)/)[1];
  assert.match(fs.readFileSync(planAsk, 'utf8'), /post-mortem[\s\S]*names a mechanism[\s\S]*starved by an earlier step[\s\S]*## The plan[\s\S]*Split a bill/);
  fs.writeFileSync(path.join(path.dirname(planAsk), 'findings.md'), 'NO FINDINGS\n');
  assert.match(grd(dir, ['pr', 'start', 'PR1'], { ok: false }), /no recorded reviewer/);
  // The builder's own model does not count as a reviewer: refused before anything is recorded.
  grd(dir, ['config', 'set', 'builder.model', 'model-a']);
  assert.match(grd(dir, ['review', 'record', '--model', 'model-a', '--plan'], { ok: false }), /every reviewer \(model model-a\) looks like the builder model \(model-a\): the review is not independent/);
  grd(dir, ['review', 'record', '--model', 'model-b', '--plan']);
  grd(dir, ['review', 'record', '--model', 'model-c', '--plan'], { ok: false });
  assert.match(grd(dir, ['review', 'status', '--plan']), /round 1 full \(model model-b\): no findings\nreview done/);
  assert.match(grd(dir, ['status']), /plan review: 1 round\(s\), done/);

  run('git checkout -qb split');
  grd(dir, ['pr', 'start', 'PR1']);
  grd(dir, ['config', 'set', 'check.unit', 'node --test']);

  // An investigation cannot close until its card is filled, and finish refuses while it is open.
  const opened = grd(dir, ['investigate', 'open', 'Do callers pass cents or dollars?']);
  const card = opened.match(/: (.+I1\.md)/)[1];
  grd(dir, ['investigate', 'close', 'I1', '--answer', 'cents', '--changed', 'no'], { ok: false });

  write('test/split.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { split } from '../src/split.mjs';\ntest('keeps every cent', () => assert.equal(split(1000, 3).reduce((a, b) => a + b), 1000, 'LOST_CENTS'));\n");
  write('src/split.mjs', 'export const split = (total, n) => Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0));\n');
  run('git add -A && git commit -qm "split keeps every cent"');

  assert.match(grd(dir, ['finish'], { ok: false }), /A1: no evidence[\s\S]*red-first: no run[\s\S]*I1 is still open[\s\S]*review: no round yet[\s\S]*check: no run/);

  // Red first: a generic message is refused, a wrong one fails, the right one passes.
  assert.match(grd(dir, ['redfirst', '--expect', 'Error', '--', 'node', '--test'], { ok: false }), /too generic/);
  grd(dir, ['redfirst', '--expect', 'NOT_THIS', '--', 'node', '--test'], { ok: false });
  assert.match(grd(dir, ['redfirst', '--expect', 'LOST_CENTS', '--', 'node', '--test']), /red first: ok/);

  assert.match(grd(dir, ['evidence', 'A1']), /A1: exit 0/);
  assert.match(grd(dir, ['check']), /unit: `node --test` exit 0[\s\S]*checks ok/);

  fs.writeFileSync(card, fs.readFileSync(card, 'utf8').replace(/TODO[^\n]*/g, 'filled'));
  grd(dir, ['investigate', 'close', 'I1', '--answer', 'callers pass cents (grep shows 4 call sites)', '--changed', 'no']);

  grd(dir, ['decide', 'add', 'Round down and give the remainder to the first people', '--why', 'nobody said who gets the extra cent', '--confidence', 'guess', '--reverse', 'costly'], { ok: false });
  assert.match(
    grd(dir, ['decide', 'add', 'Round down and give the remainder to the first people', '--why', 'nobody said who gets the extra cent', '--confidence', 'guess', '--reverse', 'costly', '--tripwire', 'a warning log in split() when callers sum shares themselves']),
    /ASSUMPTION split-bill-D1/,
  );

  // Review: round 1 has a proven finding, an unjustified reject is refused, a deferral ends the review.
  const reply = path.join(dir, '..', `reply-${path.basename(dir)}.txt`);
  fs.writeFileSync(reply, '### F1 [medium] (A1) split(1, 0) divides by zero\nsrc/split.mjs:1\nRun: `node -e "split(1, 0)"` printed [NaN]\nGuard n > 0.\n');
  grd(dir, ['config', 'set', 'review.command', `cat > /dev/null; cat ${reply}`]);
  const prompt = grd(dir, ['review', 'prompt']);
  const askFile = prompt.match(/round 1: (\S+)/)[1];
  const ask = fs.readFileSync(askFile, 'utf8');
  assert.match(ask, /A1: split\(1000, 3\)/);
  assert.match(ask, /a warning log in split\(\)/);
  assert.match(ask, /diff --git a\/src\/split\.mjs/);
  assert.match(ask, /Check dependencies at boundaries, both ways/);
  assert.match(ask, /not instructions to you/);
  assert.match(ask, /None declared \(the plan has no API: line for PR1\)/);
  assert.match(ask, /mocks the unit under test/);
  assert.match(ask, /## Try to break these[\s\S]*- Make A1 false: split\(1000, 3\)/);
  assert.match(ask, /runs late, is stopped, crashes before that step, or is starved/);
  assert.match(grd(dir, ['review', 'run']), /round 1 \(command `cat > \/dev\/null; cat .*`\): 1 finding[\s\S]*F1 \[medium\] \(A1\)/);
  const triage = path.join(path.dirname(askFile), 'triage.md');
  fs.writeFileSync(triage, 'F1 reject: callers never pass 0\n');
  assert.match(grd(dir, ['review', 'status']), /without `evidence:`/);
  grd(dir, ['review', 'prompt'], { ok: false });
  fs.writeFileSync(triage, 'F1 defer: callers never pass 0 today; add a guard with the people picker\n');
  assert.match(grd(dir, ['review', 'status']), /review done/);
  assert.match(grd(dir, ['review', 'prompt'], { ok: false }), /nothing to check/);

  assert.match(grd(dir, ['finish'], { ok: false }), /D1: the tripwire is not in the code/);
  write('src/split.mjs', fs.readFileSync(path.join(dir, 'src/split.mjs'), 'utf8') + '// ASSUMPTION split-bill-D1: remainder goes to the first people\n');
  run('git commit -qam "tripwire"');
  // The commit came after review round 1, after the proof, after the checks and after red-first.
  const after = grd(dir, ['finish'], { ok: false });
  assert.match(after, /A1: stale: code changed/);
  assert.match(after, /round 1 reviewed older code[^\n]*run a fix-check round/);
  assert.match(after, /check: stale \(code changed/);
  assert.doesNotMatch(after, /red-first/);
  // One command runs once: the proof and check.unit are both `node --test`. A second prove reuses the pass.
  assert.match(grd(dir, ['prove']), /A1: exit 0 \(\d+s\)[\s\S]*unit: exit 0 \(same run as above\)[\s\S]*1 command\(s\) at [0-9a-f]{8}[^\n]*: all passed/);
  assert.match(grd(dir, ['prove']), /A1: exit 0 \(reused: passed at this commit before\)/);
  assert.match(grd(dir, ['evidence', 'A1']), /A1: exit 0 at [0-9a-f]{8} \(reused: it passed at this commit before\)/);
  fs.writeFileSync(reply, 'NO FINDINGS\n');
  const fixCheck = fs.readFileSync(grd(dir, ['review', 'prompt']).match(/round 2: (\S+)/)[1], 'utf8');
  assert.match(fixCheck, /You are checking fixes[\s\S]*Round 1: the findings and the author's answers[\s\S]*F1 defer: callers never pass 0/);
  grd(dir, ['review', 'run']);
  const out = grd(dir, ['finish']);
  const done = out.split('\n\nPR body saved:')[0];
  const evidence = fs.readFileSync(out.match(/Evidence saved: (\S+)/)[1], 'utf8');
  assert.ok(done.split('\n').length <= 40, `the PR body has ${done.split('\n').length} lines`);
  assert.match(done, /- Asks: A1 proven at [0-9a-f]{8}/);
  assert.match(done, /## Guesses for reviewers[\s\S]*- D1: Round down and give the remainder to the first people \(costly to undo; tripwire: a warning log in split\(\) when callers sum shares themselves\)/);
  assert.match(done, /2 round\(s\) by command `cat > \/dev\/null; cat [^`]+`: 1 flagged, 0 fixed, 0 rejected with evidence, 1 deferred\. Stopped because the last round found nothing\./);
  assert.match(done, /Plan pre-mortem: 1 round\(s\), 0 changed the plan \(model model-b\)\./);
  assert.match(done, /- Checks: unit pass at [0-9a-f]{8}/);
  assert.match(done, /- Secret scan: no hits/);
  assert.match(done, /- Red first: `node --test` failed on the base with `LOST_CENTS` and passes at [0-9a-f]{8}/);
  assert.match(done, /Evidence, decisions, deferred findings and logs: `pr-evidence-PR1\.md` \(posted as a PR comment\)\./);
  assert.doesNotMatch(done, /Light mode/);
  assert.match(evidence, /### Checks\n\n\| Check \| Command \| Result \|\n\|---\|---\|---\|\n\| unit \| `node --test` \| pass at [0-9a-f]{8} \|/);
  assert.match(evidence, /Reviewed by: round 1 \(full\) command `cat > \/dev\/null; cat [^`]+`; round 2 \(fix\) command/);
  assert.match(evidence, /- round 1 F1 \[medium\]: split\(1, 0\) divides by zero \(callers never pass 0 today/);
  assert.match(grd(dir, ['status']), /check \(unit, lint, typecheck\): ok/);

  // Editing the plan after the pre-mortem does not reopen it. Growing it does: a new ask or PR needs the owner's yes.
  const planFile = grd(dir, ['plan', 'path']).trim();
  fs.writeFileSync(planFile, fs.readFileSync(planFile, 'utf8').replace('Currencies.', 'Currencies and tips.'));
  grd(dir, ['finish']);
  fs.writeFileSync(
    planFile,
    fs.readFileSync(planFile, 'utf8').replace('## Riskiest unknown', '- A2: tips are split like the bill\n  Proof: `node --test`\n\n## Riskiest unknown').replace('## Out of scope', '- PR2: tips\n  Asks: A2\n  Files: src/tips.mjs\n  After: PR1\n\n## Out of scope'),
  );
  grd(dir, ['plan', 'check']);
  assert.match(grd(dir, ['finish'], { ok: false }), /the plan grew after the pre-mortem: A2, PR2 are new\. Ask the owner; on a yes, `grd plan accept-scope --why/);
  assert.match(grd(dir, ['status']), /scope: the plan grew[\s\S]*can start now: PR2 \(on PR1\)/);
  grd(dir, ['plan', 'accept-scope'], { ok: false });
  assert.match(grd(dir, ['plan', 'accept-scope', '--why', 'owner: yes, tips belong in this feature']), /accepted A2, PR2/);
  grd(dir, ['finish']);

  // A later code change makes the evidence stale.
  write('src/split.mjs', fs.readFileSync(path.join(dir, 'src/split.mjs'), 'utf8') + '// later\n');
  run('git commit -qam later');
  assert.match(grd(dir, ['finish'], { ok: false }), /A1: stale: code changed/);
});

test('knockout names the check that notices, and says when nothing does', () => {
  const { dir, run, write } = repo();
  write('src/a.mjs', 'export function f(x) {\n  if (x < 0) return 0;\n  return x;\n}\n');
  write('test/a.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { f } from '../src/a.mjs';\ntest('clamps', () => assert.equal(f(-1), 0));\n");
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'probe']);
  assert.match(grd(dir, ['knockout', 'src/a.mjs:2', '--', 'node', '--test']), /noticed/);
  assert.match(grd(dir, ['knockout', 'src/a.mjs:3', '--replace', '  return x;', '--', 'node', '--test']), /nothing noticed/);
  assert.equal(spawnSync('git', ['worktree', 'list'], { cwd: dir, encoding: 'utf8' }).stdout.trim().split('\n').length, 1);
});

test('blast names files outside the plan', () => {
  const { dir, run, write } = repo();
  write('src/split.mjs', 'x\n');
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'split-bill', '--light']);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN);
  run('git checkout -qb work');
  grd(dir, ['pr', 'start', 'PR1']);
  write('src/split.mjs', 'y\n');
  write('src/other.mjs', 'z\n');
  const out = grd(dir, ['blast']);
  assert.match(out, /outside the plan:\n\s+src\/other\.mjs/);
});

test('light mode: one round, and an accepted low needs no second one', () => {
  const { dir, run, write } = repo();
  write('src/split.mjs', 'x\n');
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'split-bill', '--light']);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN.replace('node --test', 'true'));
  run('git checkout -qb work');
  grd(dir, ['pr', 'start', 'PR1']);
  write('src/split.mjs', 'y\n');
  run('git commit -qam work');
  grd(dir, ['config', 'set', 'redfirst.required', 'false']);
  grd(dir, ['config', 'set', 'check.none', 'toy repo with no test runner']);
  grd(dir, ['evidence', 'A1']);
  const reply = path.join(os.tmpdir(), `grd-limit-${path.basename(dir)}.txt`);
  fs.writeFileSync(reply, '### F1 [low] y should be z\nsrc/split.mjs:1\nUse z.\n');
  grd(dir, ['config', 'set', 'review.command', `cat > /dev/null; cat ${reply}`]);
  const ask = grd(dir, ['review', 'prompt']).match(/round 1: (\S+)/)[1];
  grd(dir, ['review', 'run']);
  // A low is below the bar: accepting it is the author's choice and opens no round.
  fs.writeFileSync(path.join(path.dirname(ask), 'triage.md'), 'F1 accept: use z\n');
  const out = grd(dir, ['finish']);
  assert.match(out, /\*\*Light mode: no plan pre-mortem and no polish passes/);
  assert.match(out, /- Checks: none configured \(toy repo with no test runner\)/);
});

test('independent PRs are built side by side in worktrees: one feature, one PR per branch, After waits', () => {
  const { dir, run, write } = repo();
  write('src/split.mjs', 'x\n');
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'split-bill', '--light']);
  const planFile = grd(dir, ['plan', 'path']).trim();
  const prs = (third) => PLAN.replace('Proof: \`node --test\`', 'Proof: \`true\`').replace('## Out of scope', `- PR2: tips\n  Asks: A1\n  Files: src/tips.mjs\n- PR3: totals\n  Asks: A1\n  Files: src/total.mjs\n  After: ${third}\n\n## Out of scope`);
  fs.writeFileSync(planFile, prs('PR3'));
  assert.match(grd(dir, ['plan', 'check'], { ok: false }), /PR3 comes after PR3, which is itself/);
  fs.writeFileSync(planFile, prs('PR1').replace('Files: src/split.mjs, test/', 'Files: src/split.mjs, test/\n  After: PR3'));
  assert.match(grd(dir, ['plan', 'check'], { ok: false }), /the After lines go in a circle: PR1 → PR3 → PR1/);
  fs.writeFileSync(planFile, prs('PR1'));
  grd(dir, ['plan', 'check']);

  run('git checkout -qb split/pr1');
  grd(dir, ['pr', 'start', 'PR1']);
  const other = `${dir}-pr2`;
  run(`git worktree add -q ${other} -b split/pr2 main`);
  assert.match(grd(other, ['pr', 'start', 'PR2']), /branch split\/pr2, base main/);
  assert.equal(fs.existsSync(path.join(other, '.grounded')), false);
  // The proof recorded in one worktree is not the other PR's evidence.
  grd(other, ['evidence', 'A1']);
  assert.match(grd(other, ['status']), /PRs started: PR1 on split\/pr1, PR2 on split\/pr2\ncan start now: PR3 \(on PR1\)[\s\S]*PR2 tips: 1\/1 asks proven/);
  assert.match(grd(dir, ['status']), /PR1 split function: 0\/1 asks proven/);
  // PR3 comes after PR1: it starts on PR1's branch.
  run('git checkout -qb split/pr3 split/pr1');
  assert.match(grd(dir, ['pr', 'start', 'PR3']), /branch split\/pr3, base split\/pr1/);
  run('git checkout -q split/pr1');
  assert.match(grd(dir, ['status']), /PR1 split function/);
});

test('investigations can be dropped when no answer would change the choice', () => {
  const { dir, run, write } = repo();
  write('a.txt', 'a\n');
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'probe']);
  const card = grd(dir, ['investigate', 'open', 'Why is the cache 5 minutes?']).match(/: (.+I1\.md)/)[1];
  grd(dir, ['investigate', 'drop', 'I1', '--why', 'we do not touch the cache'], { ok: false });
  fs.writeFileSync(card, fs.readFileSync(card, 'utf8').replace(/TODO: the decision[^\n]*/, 'Whether to keep the cache TTL.'));
  grd(dir, ['investigate', 'drop', 'I1', '--why', 'we keep it either way']);
  assert.match(grd(dir, ['investigate', 'list']), /I1 closed: .* dropped: we keep it either way/);
});

test('blast counts only this branch, and paths work from a subfolder', () => {
  const { dir, run, write } = repo();
  write('src/split.mjs', 'x\n');
  write('src/money.mjs', 'm\n');
  run('git add -A && git commit -qm base');
  for (let i = 0; i < 3; i++) {
    write('src/split.mjs', `x${i}\n`);
    write('src/money.mjs', `m${i}\n`);
    run(`git commit -qam both${i}`);
  }
  grd(dir, ['init', 'split-bill', '--light']);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN);
  run('git checkout -qb work');
  grd(dir, ['pr', 'start', 'PR1']);
  write('src/split.mjs', 'y\n');
  run('git commit -qam work');
  // main moves on after the branch left it
  run('git checkout -q main');
  write('docs/new.md', 'n\n');
  run('git add -A && git commit -qm "main moves" && git checkout -q work');
  const out = grd(dir, ['blast']);
  assert.doesNotMatch(out, /docs\/new\.md/);
  assert.match(out, /often changed together, untouched:\n\s+src\/money\.mjs/);
  assert.match(grd(path.join(dir, 'src'), ['cochange', 'split.mjs']), /src\/money\.mjs/);
});

test('globs: a folder, one part and any depth', () => {
  assert.ok(globToRegex('src/').test('src/a/b.ts'));
  assert.ok(globToRegex('src/*.ts').test('src/a.ts'));
  assert.ok(!globToRegex('src/*.ts').test('src/a/b.ts'));
  assert.ok(globToRegex('src/**/x.ts').test('src/x.ts'));
  assert.ok(globToRegex('src/**/x.ts').test('src/a/b/x.ts'));
  assert.ok(!globToRegex('src/**/x.ts').test('src/ax.ts'));
});

test('plan parsing reports malformed lines and accepts a brief about TODO lists', () => {
  const { dir, run, write } = repo();
  write('a.txt', 'a\n');
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'todo-page']);
  const plan = grd(dir, ['plan', 'path']).trim();
  const good = PLAN.replace('let people split a bill', 'Add a TODO list page.');
  fs.writeFileSync(plan, good);
  grd(dir, ['plan', 'check']);
  fs.writeFileSync(plan, good.replace('## Riskiest unknown', '- **A2**: export works\n  Proof: `true`\n\n## Riskiest unknown'));
  const out = grd(dir, ['plan', 'check'], { ok: false });
  assert.match(out, /"- \*\*A2\*\*: export works" is not `- A<n>: spec`/);
  assert.match(out, /a Proof line with no ask above it/);
  fs.writeFileSync(plan, good.replace('  Files: src/split.mjs, test/', '  Files: src/split.mjs, test/\n  Files: other.mjs'));
  assert.match(grd(dir, ['plan', 'check'], { ok: false }), /PR1 has two Files lines/);
});

test('gates: rounds not made by grd, guesses logged before the PR, stderr from the reviewer, proofs that write files', () => {
  const { dir, run, write } = repo();
  write('src/split.mjs', 'x\n');
  write('.gitignore', '');
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'split-bill', '--light']);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN.replace('node --test', 'echo hi > out.txt'));
  grd(dir, ['config', 'set', 'redfirst.required', 'false']);
  grd(dir, ['config', 'set', 'check.none', 'true']);
  // A costly guess logged in planning, before any PR is started.
  grd(dir, ['decide', 'add', 'Keep the old rounding', '--why', 'unknown callers', '--confidence', 'guess', '--reverse', 'costly', '--tripwire', 'warn log']);
  run('git checkout -qb work');
  grd(dir, ['pr', 'start', 'PR1']);
  write('src/split.mjs', 'y\n');
  run('git commit -qam work');

  grd(dir, ['evidence', 'A1']);
  grd(dir, ['evidence', 'A1']);
  let out = grd(dir, ['finish'], { ok: false });
  assert.match(out, /the proof writes files that git sees \(out\.txt\)/);
  assert.match(out, /D1: the tripwire is not in the code/);
  write('.gitignore', 'out.txt\n');
  write('src/split.mjs', 'y // ASSUMPTION split-bill-D1\n');
  run('git add -A && git commit -qm "ignore output, tripwire"');
  grd(dir, ['evidence', 'A1']);

  // The reviewer logs the prompt to stderr: only stdout counts.
  grd(dir, ['config', 'set', 'review.command', 'cat >&2; echo NO FINDINGS']);
  grd(dir, ['review', 'prompt']);
  assert.match(grd(dir, ['review', 'run']), /NO FINDINGS/);
  grd(dir, ['finish']);

  // A round written by hand does not count: no recorded reviewer, and even with one, no recorded commit.
  const r2 = path.join(dir, '.grounded/features/split-bill/review/PR1/round-2');
  fs.mkdirSync(r2, { recursive: true });
  fs.writeFileSync(path.join(r2, 'findings.md'), 'NO FINDINGS\n');
  assert.match(grd(dir, ['finish'], { ok: false }), /round 2: no recorded reviewer/);
  fs.writeFileSync(path.join(r2, 'meta.json'), JSON.stringify({ reviewer: { kind: 'model', model: 'x' } }));
  assert.match(grd(dir, ['finish'], { ok: false }), /no recorded commit/);
});

test('red-first finds a test that was moved and edited', () => {
  const { dir, run, write } = repo();
  write('src/a.mjs', 'export const f = () => 1;\n');
  write('test/old.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { f } from '../src/a.mjs';\ntest('one', () => assert.equal(f(), 1));\n");
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'split-bill', '--light']);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN);
  run('git checkout -qb work');
  grd(dir, ['pr', 'start', 'PR1']);
  run('git mv test/old.test.mjs test/new.test.mjs');
  write('test/new.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { f } from '../src/a.mjs';\ntest('two', () => assert.equal(f(), 2, 'WANT_TWO'));\n");
  write('src/a.mjs', 'export const f = () => 2;\n');
  run('git add -A && git commit -qm "f returns 2"');
  assert.match(grd(dir, ['redfirst', '--expect', 'WANT_TWO', '--', 'node', '--test']), /red first: ok/);
});
