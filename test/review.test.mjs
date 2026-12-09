// Review rounds that end: findings count only with a run, lows need no triage, round 2 on checks the fixes, the round
// limit is final except for a high, the premise gate, panels of reviewers, and a plan review of two rounds at most.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const GRD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'grd.mjs');
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

function grd(dir, args, { ok = true } = {}) {
  const r = spawnSync(process.execPath, [GRD, ...args], { cwd: dir, encoding: 'utf8', env: ENV });
  const out = r.stdout + r.stderr;
  if (ok) assert.equal(r.status, 0, `grd ${args.join(' ')}\n${out}`);
  else assert.notEqual(r.status, 0, `grd ${args.join(' ')} should fail\n${out}`);
  return out;
}

const PLAN = (extra = '') => `# Feature: Split a bill

## Brief
let people split a bill

## In my words
The owner wants this, restated in my own words.

## Goal
Split a bill between people so that no cent is lost.

## Asks
- A1: the file exists
  Proof: \`true\`

## Riskiest unknown
Whether callers expect integer cents. If not, the API changes.

## Must not break
The shares always add up to the total, guarded by A1.

## PRs
- PR1: split function
  Asks: A1
  Files: src/
- PR2: rounding
  Asks: A1
  Files: src/

## Out of scope
Currencies.
${extra}`;

const RUN = 'Run: `node -e "split(1, 3)"` printed [0, 0, 0]';

// A full-tier feature on PR2 with one commit of work, the plan reviewed, and a reviewer command that prints `reply`.
function setup(planExtra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grd-review-'));
  const run = (cmd) => {
    const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', env: ENV });
    if (r.status !== 0) throw new Error(`${cmd}\n${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  const write = (f, s) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), s));
  run('git init -q -b main && git config user.email t@example.com && git config user.name t && git config commit.gpgsign false');
  write('src/split.mjs', 'x\n');
  write('src/other.mjs', 'untouched-by-the-fix\n');
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'split-bill']);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN(planExtra));
  const reply = path.join(os.tmpdir(), `grd-review-reply-${path.basename(dir)}.txt`);
  fs.writeFileSync(reply, 'NO FINDINGS\n');
  grd(dir, ['config', 'set', 'review.command', `cat > /dev/null; cat ${reply}`]);
  grd(dir, ['review', 'prompt', '--plan']);
  grd(dir, ['review', 'run', '--plan']);
  run('git checkout -qb work');
  grd(dir, ['pr', 'start', 'PR1']);
  grd(dir, ['decide', 'add', 'Shares are integer cents', '--why', 'callers pass cents', '--confidence', 'inferred', '--reverse', 'cheap']);
  grd(dir, ['decide', 'add', 'The test runner is node --test', '--why', 'ran it', '--confidence', 'measured', '--reverse', 'cheap']);
  grd(dir, ['pr', 'start', 'PR2']);
  write('src/split.mjs', 'y\n');
  write('src/other.mjs', 'first-round-change\n');
  run('git commit -qam work');
  const round = (text, args = []) => {
    fs.writeFileSync(reply, text);
    const ask = grd(dir, ['review', 'prompt', ...args]).match(/round \d+: (\S+)/)[1];
    grd(dir, ['review', 'run']);
    return { ask, text: fs.readFileSync(ask, 'utf8'), triage: (t) => fs.writeFileSync(path.join(path.dirname(ask), 'triage.md'), t) };
  };
  const commit = (content, msg = 'fix') => {
    write('src/split.mjs', content);
    run(`git commit -qam ${msg}`);
  };
  return { dir, run, write, reply, round, commit };
}

const finished = (dir) => {
  const out = grd(dir, ['finish']);
  return { body: out.split('\n\nPR body saved:')[0], evidence: fs.readFileSync(out.match(/Evidence saved: (\S+)/)[1], 'utf8') };
};
const readyToFinish = (dir) => {
  grd(dir, ['config', 'set', 'redfirst.required', 'false']);
  grd(dir, ['config', 'set', 'check.none', 'toy repo']);
  grd(dir, ['evidence', 'A1']);
};

test('the full round carries the threat model, the rubric, the Run: rule and the guesses, not the measured rows', () => {
  const { round } = setup();
  const r1 = round('NO FINDINGS\n');
  assert.match(r1.text, /## Threat model\n\nHostile: the product's users[\s\S]*Out of scope: a maintainer who sets out to defeat the repo's own checks/);
  assert.match(r1.text, /- low: anything that needs deliberate misuse by the people who maintain the repo/);
  assert.match(r1.text, /A medium or high finding needs its Run: line/);
  assert.match(r1.text, /No test is better than a bad one/);
  assert.match(r1.text, /\| D1 \| PR1 \| Shares are integer cents \|/);
  assert.doesNotMatch(r1.text, /The test runner is node --test/);
  assert.doesNotMatch(r1.text, /an assumption that is missing from the table is a finding/);

  const custom = setup('\n## Threat model\nInsiders are in scope: the ledger guard must hold against a maintainer.\n');
  const c1 = custom.round('NO FINDINGS\n');
  assert.match(c1.text, /## Threat model\n\nInsiders are in scope: the ledger guard must hold against a maintainer\./);
  assert.doesNotMatch(c1.text, /Hostile: the product's users/);
});

test('lows and unproven findings need no triage and become follow-ups; the review ends there', () => {
  const { dir, round } = setup();
  round(`### F1 [low] a variable name is vague\nsrc/split.mjs:1\nRename it.\n\n### F2 [medium] (A1) shares may not add up\nsrc/split.mjs:1\nI think so.\n\n### F3 [low] a guard script can be bypassed by editing it\nscripts/x:1\nHarden it.\n`);
  // F2 has no Run: line, so it counts as low. Nothing needs a triage line.
  const status = grd(dir, ['review', 'status']);
  assert.match(status, /follow-ups \(deferred or below the medium bar\): 3/);
  assert.match(status, /review done/);
  readyToFinish(dir);
  const { body, evidence } = finished(dir);
  assert.match(body, /1 round\(s\) by command `[^`]+`: 3 flagged, 0 fixed, 0 rejected with evidence, 3 deferred\. Stopped because nothing at or above the bar is left open\./);
  assert.match(evidence, /### Follow-ups \(deferred findings\)\n\n- round 1 F1 \[low\]: a variable name is vague \(below the medium bar\)\n- round 1 F2 \[low\]: shares may not add up \(below the medium bar \(rated medium with no Run: line\)\)/);
  assert.ok(body.split('\n').length <= 40, `the body has ${body.split('\n').length} lines`);
});

test('a proven medium must be triaged; a deferred one ends the review, an accepted one needs a fix check', () => {
  const { dir, round, commit } = setup();
  const r1 = round(`### F1 [medium] (A1) shares do not add up\nsrc/split.mjs:1\n${RUN}\nGive the remainder away.\n`);
  assert.match(grd(dir, ['review', 'status'], { ok: true }), /F1 is not triaged/);
  r1.triage('F1 defer: tracked as A9 of the next PR\n');
  assert.match(grd(dir, ['review', 'status']), /review done/);
  // Nothing accepted and nothing committed: there is nothing for another round to check.
  assert.match(grd(dir, ['review', 'prompt'], { ok: false }), /nothing to check: round 1 accepted nothing/);

  r1.triage('F1 accept: give the remainder to the first shares\n');
  assert.match(grd(dir, ['review', 'status']), /round 1 accepted 1 finding\(s\) at or above medium: commit the fixes, then run a fix-check round/);
  assert.match(grd(dir, ['review', 'prompt'], { ok: false }), /nothing was committed since: commit the fixes first/);
  commit('z\n');
  const r2 = round('F1 landed (src/split.mjs:1).\n\nNO FINDINGS\n');
  assert.match(r2.text, /You are checking fixes, not reviewing the change again/);
  assert.match(r2.text, /## Changes since round 1 \([0-9a-f]{8}\.\.[0-9a-f]{8}\)/);
  assert.match(r2.text, /-y\n\+z/);
  // The other file changed only before round 1: the fix check does not repeat it, nor the attack list or decisions.
  assert.doesNotMatch(r2.text, /\+first-round-change/);
  assert.doesNotMatch(r2.text, /## Try to break these|## The author's decisions/);
  assert.match(r2.text, /F1 accept: give the remainder/);
  assert.match(grd(dir, ['review', 'status']), /round 2 fix \(command [^)]+\): no findings\nreview done/);

  // --full asks for a full review again.
  commit('zz\n', 'again');
  const r3 = round('NO FINDINGS\n', ['--full']);
  assert.match(r3.text, /## Diff against main/);
  assert.match(r3.text, /\+first-round-change/);
});

test('a docs-only commit after a round needs no new round; a code commit gets a fix check', () => {
  const { dir, round, write, run, commit } = setup();
  round('NO FINDINGS\n');
  write('docs/split.md', 'how to split\n');
  write('README.md', 'readme\n');
  run('git add -A && git commit -qm docs');
  assert.match(grd(dir, ['review', 'status']), /review done/);
  commit('w\n', 'code');
  assert.match(grd(dir, ['review', 'status'], { ok: true }), /round 1 reviewed older code \(code changed since [0-9a-f]{8}: src\/split\.mjs\): run a fix-check round/);
});

test('the round limit is final: an accepted medium is noted, a high still gets its fix check', () => {
  const { dir, round, commit } = setup();
  grd(dir, ['config', 'set', 'review.rounds', '1']);
  const r1 = round(`### F1 [medium] (A1) shares do not add up\nsrc/split.mjs:1\n${RUN}\nFix it.\n`);
  r1.triage('F1 accept: fix\n');
  commit('fixed\n');
  assert.match(grd(dir, ['review', 'status']), /review done: round 1 accepted 1 finding\(s\) at or above medium; the 1-round limit is reached, so those fixes were not re-reviewed/);
  readyToFinish(dir);
  const { body } = finished(dir);
  assert.match(body, /Not re-reviewed: round 1 accepted 1 finding/);

  const h = setup();
  grd(h.dir, ['config', 'set', 'review.rounds', '1']);
  const h1 = h.round(`### F1 [high] (A1) a stranger can read every bill\nsrc/split.mjs:1\n${RUN}\nCheck the owner.\n`);
  h1.triage('F1 accept: check the owner\n');
  h.commit('owner checked\n');
  assert.match(grd(h.dir, ['review', 'status'], { ok: true }), /F1 is high: commit the fixes, then run a fix-check round \(`grd review prompt`\)\. A high fix gets one even past the 1-round limit/);
  h.round('NO FINDINGS\n');
  assert.match(grd(h.dir, ['review', 'status']), /review done/);
});

test('premise gate: the same ask drawing accepted findings twice blocks a third round until it is narrowed or argued', () => {
  const { dir, round, commit } = setup();
  const r1 = round(`### F1 [medium] (A1) the guard misses cfg!\nsrc/split.mjs:1\n${RUN}\nCatch it.\n`);
  r1.triage('F1 accept: catch cfg!\n');
  commit('v1\n');
  const r2 = round(`### F1 [medium] (A1) the guard misses cfg_attr\nsrc/split.mjs:1\n${RUN}\nCatch it too.\n`);
  r2.triage('F1 accept: catch cfg_attr\n');
  commit('v2\n');
  const refused = grd(dir, ['review', 'prompt'], { ok: false });
  assert.match(refused, /A1 drew accepted findings in rounds 1 and 2: another patch will likely draw a third\. Narrow the ask/);
  assert.match(grd(dir, ['review', 'status']), /A1 drew accepted findings in rounds 1 and 2/);
  grd(dir, ['decide', 'add', 'A1 promises what the guard catches in its fixture, not that it cannot be bypassed', '--why', 'insiders are out of scope', '--confidence', 'inferred', '--reverse', 'cheap']);
  grd(dir, ['review', 'prompt']);
});

test('a panel runs side by side for the full round; the fix check uses one reviewer', () => {
  const { dir, reply, commit } = setup();
  const a = path.join(os.tmpdir(), `grd-panel-a-${path.basename(dir)}.txt`);
  const b = path.join(os.tmpdir(), `grd-panel-b-${path.basename(dir)}.txt`);
  fs.writeFileSync(a, `### F1 [medium] (A1) first\nsrc/split.mjs:1\n${RUN}\nx\n\n### F2 [low] second\nsrc/split.mjs:1\ny\n`);
  fs.writeFileSync(b, `### F1 [high] (A1) third\nsrc/split.mjs:1\n${RUN}\nz\n`);
  grd(dir, ['config', 'set', 'review.panel', JSON.stringify([`cat > /dev/null; sleep 0.3; cat ${a}`, `cat > /dev/null; sleep 0.3; cat ${b}`])]);
  const ask = grd(dir, ['review', 'prompt']).match(/round 1: (\S+)/)[1];
  const t = Date.now();
  const out = grd(dir, ['review', 'run']);
  assert.ok(Date.now() - t < 2000, 'the panel ran one after the other');
  assert.match(out, /round 1 \(command `[^`]*panel-a[^`]*` \+ command `[^`]*panel-b[^`]*`\): 3 finding\(s\)/);
  const findings = fs.readFileSync(path.join(path.dirname(ask), 'findings.md'), 'utf8');
  assert.match(findings, /## Reviewer 1: [\s\S]*### F1 \[medium\] \(A1\) first[\s\S]*### F2 \[low\] second[\s\S]*## Reviewer 2: [\s\S]*### F3 \[high\] \(A1\) third/);
  fs.writeFileSync(path.join(path.dirname(ask), 'triage.md'), 'F1 accept: x\nF3 accept: z\n');
  commit('fixed\n');
  fs.writeFileSync(reply, 'NO FINDINGS\n');
  grd(dir, ['review', 'prompt']);
  assert.match(grd(dir, ['review', 'run']), /round 2 \(command `cat > \/dev\/null; cat [^`]*reply[^`]*`\): NO FINDINGS/);
});

test('a subagent panel: one reply file per model, merged and recorded together', () => {
  const { dir } = setup();
  grd(dir, ['config', 'set', 'review.command', '']);
  grd(dir, ['config', 'set', 'builder.model', 'model-a']);
  const ask = grd(dir, ['review', 'prompt']).match(/round 1: (\S+)/)[1];
  const r = path.dirname(ask);
  fs.writeFileSync(path.join(r, 'findings-model-b.md'), 'NO FINDINGS\n');
  assert.match(grd(dir, ['review', 'record', '--model', 'model-b,openai/gpt-x'], { ok: false }), /Missing: .*findings-openai_gpt-x\.md/);
  fs.writeFileSync(path.join(r, 'findings-openai_gpt-x.md'), `### F1 [low] nit\nsrc/split.mjs:1\nx\n`);
  // A panel of the builder's model alone does not count; one other model is enough.
  assert.match(grd(dir, ['review', 'record', '--model', 'model-a'], { ok: false }), /every reviewer \(model model-a\) looks like the builder model \(model-a\): the review is not independent/);
  assert.match(grd(dir, ['review', 'record', '--model', 'model-b,openai/gpt-x']), /round 1 \(model model-b \+ model openai\/gpt-x\): 1 finding/);
  assert.match(fs.readFileSync(path.join(r, 'findings.md'), 'utf8'), /## Reviewer 2: model openai\/gpt-x\n\n### F1 \[low\] nit/);
  assert.match(grd(dir, ['review', 'status']), /review done/);
});

test('--round backfills an earlier round that has findings but no recorded reviewer', () => {
  const { dir, round, commit } = setup();
  const r1 = round(`### F1 [medium] y should be z\nsrc/split.mjs:1\n${RUN}\nUse z.\n`);
  r1.triage('F1 accept: use z\n');
  commit('z\n');
  round('NO FINDINGS\n');
  assert.match(grd(dir, ['review', 'record', '--model', 'm', '--round', '9'], { ok: false }), /no round 9: rounds are 1, 2/);
  assert.match(grd(dir, ['review', 'record', '--model', 'm', '--round', '1'], { ok: false }), /round 1 already has a recorded reviewer/);
});

test('the plan review is the pre-mortem and one check of its fixes; later plan edits do not reopen it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grd-plan-'));
  spawnSync('git init -q -b main && git config user.email t@example.com && git config user.name t && git config commit.gpgsign false && git commit -q --allow-empty -m base', { cwd: dir, shell: true });
  grd(dir, ['init', 'split-bill']);
  const planFile = grd(dir, ['plan', 'path']).trim();
  fs.writeFileSync(planFile, PLAN());
  const reply = path.join(os.tmpdir(), `grd-plan-reply-${path.basename(dir)}.txt`);
  grd(dir, ['config', 'set', 'review.command', `cat > /dev/null; cat ${reply}`]);
  const step = (text) => {
    fs.writeFileSync(reply, text);
    const ask = grd(dir, ['review', 'prompt', '--plan']).match(/round \d+: (\S+)/)[1];
    grd(dir, ['review', 'run', '--plan']);
    return { text: fs.readFileSync(ask, 'utf8'), triage: (t) => fs.writeFileSync(path.join(path.dirname(ask), 'triage.md'), t) };
  };
  const p1 = step('### F1 [medium] A1 names no outcome\nSay what must hold.\n');
  assert.match(p1.text, /Fix the plan you have before growing it/);
  p1.triage('F1 accept: A1 says the shares add up\n');
  assert.match(grd(dir, ['review', 'status', '--plan']), /change the plan, then run a fix-check round/);
  fs.writeFileSync(planFile, PLAN().replace('the file exists', 'the shares add up to the total'));
  const p2 = step('### F1 [medium] the proof is still `true`\nUse a real test.\n');
  assert.match(p2.text, /You are checking changes to a feature plan/);
  assert.match(p2.text, /## The plan now[\s\S]*the shares add up to the total/);
  p2.triage('F1 accept: use node --test\n');
  // Two plan rounds is the limit: an accepted medium is noted, not reviewed again.
  assert.match(grd(dir, ['review', 'status', '--plan']), /review done: round 2 accepted 1 finding/);
  fs.writeFileSync(planFile, PLAN().replace('Currencies.', 'Currencies and tips.'));
  assert.match(grd(dir, ['review', 'status', '--plan']), /review done/);
  assert.match(grd(dir, ['status']), /plan review: 2 round\(s\), done/);
});
