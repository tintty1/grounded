// Review rounds that end: the threat model and severity rubric in the prompt, the stop bar (review.stopAt),
// delta rounds from round 2, the whole decision table, and the over-limit note.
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
  grd(dir, ['pr', 'start', 'PR2']);
  write('src/split.mjs', 'y\n');
  write('src/other.mjs', 'first-round-change\n');
  run('git commit -qam work');
  const round = (text) => {
    fs.writeFileSync(reply, text);
    const ask = grd(dir, ['review', 'prompt']).match(/round \d+: (\S+)/)[1];
    grd(dir, ['review', 'run']);
    return { ask, text: fs.readFileSync(ask, 'utf8'), triage: (t) => fs.writeFileSync(path.join(path.dirname(ask), 'triage.md'), t) };
  };
  return { dir, run, write, reply, round };
}

test('the prompt carries the threat model and the rubric; the plan section replaces the default', () => {
  const { dir, round } = setup();
  const r1 = round('NO FINDINGS\n');
  assert.match(r1.text, /## Threat model\n\nHostile: the product's users[\s\S]*Out of scope: a maintainer who sets out to defeat the repo's own checks/);
  assert.match(r1.text, /- low: anything that needs deliberate misuse by the people who maintain the repo/);
  assert.doesNotMatch(r1.text, /Be brutal/);
  // Decisions logged under an earlier PR are in the table, with their PR.
  assert.match(r1.text, /\| D1 \| PR1 \| Shares are integer cents \|/);

  const custom = setup('\n## Threat model\nInsiders are in scope: the ledger guard must hold against a maintainer.\n');
  const c1 = custom.round('NO FINDINGS\n');
  assert.match(c1.text, /## Threat model\n\nInsiders are in scope: the ledger guard must hold against a maintainer\./);
  assert.doesNotMatch(c1.text, /Hostile: the product's users/);
  assert.ok(dir);
});

test('a round with only findings below the bar ends the review once they are deferred', () => {
  const { dir, round } = setup();
  const r1 = round('### F1 [low] a variable name is vague\nsrc/split.mjs:1\nRename it.\n\n### F2 [low] a guard script can be bypassed by editing it\nscripts/x:1\nHarden it.\n');
  // Accepting a low still means a code change that the reviewer must see.
  r1.triage('F1 accept: rename\nF2 defer: tooling hardening, tracked as A9\n');
  assert.match(grd(dir, ['review', 'status']), /accepted 1 finding\(s\)[^\n]*deferring them instead ends the review/);
  r1.triage('F1 defer: rename with the next change to split\nF2 defer: tooling hardening, tracked as A9\n');
  assert.match(grd(dir, ['review', 'status']), /review done/);
  // The PR body says why the review stopped.
  grd(dir, ['config', 'set', 'redfirst.required', 'false']);
  grd(dir, ['config', 'set', 'check.none', 'toy repo']);
  grd(dir, ['evidence', 'A1']);
  assert.match(grd(dir, ['finish']), /Last round: only findings below the medium bar, each deferred or rejected\./);
});

test('a medium (or unrated) finding needs another round below the limit; stopAt low keeps lows blocking', () => {
  const { dir, round } = setup();
  const r1 = round('### F1 an unrated finding\nsrc/split.mjs:1\nFix it.\n');
  r1.triage('F1 defer: later\n');
  assert.match(grd(dir, ['review', 'status']), /had 1 finding\(s\) at or above medium and the limit is 3 rounds/);

  const low = setup();
  grd(low.dir, ['config', 'set', 'review.stopAt', 'low']);
  const l1 = low.round('### F1 [low] nit\nsrc/split.mjs:1\nFix it.\n');
  l1.triage('F1 defer: later\n');
  assert.match(grd(low.dir, ['review', 'status']), /at or above low/);
  assert.ok(dir);
});

test('from round 2 the prompt holds the changes since the last round; --full holds the whole diff', () => {
  const { dir, run, write, round, reply } = setup();
  const r1 = round('### F1 [medium] y should be z\nsrc/split.mjs:1\nUse z.\n');
  assert.match(r1.text, /## Diff against main/);
  r1.triage('F1 accept: use z\n');
  write('src/split.mjs', 'z\n');
  run('git commit -qam fix');
  const r2 = round('NO FINDINGS\n');
  assert.match(r2.text, /## Changes since round 1 \([0-9a-f]{8}\.\.[0-9a-f]{8}\)/);
  assert.match(r2.text, /-y\n\+z/);
  // The other file changed only before round 1: its hunk is not repeated, the stat still names it.
  assert.doesNotMatch(r2.text, /\+first-round-change/);
  assert.match(r2.text, /src\/other\.mjs/);
  assert.match(r2.text, /a further variant of a deferred low is still low/);
  assert.match(grd(dir, ['review', 'status']), /review done/);

  // --full gives the whole diff again.
  fs.writeFileSync(reply, 'NO FINDINGS\n');
  write('src/split.mjs', 'zz\n');
  run('git commit -qam again');
  const ask = grd(dir, ['review', 'prompt', '--full']).match(/round \d+: (\S+)/)[1];
  const text = fs.readFileSync(ask, 'utf8');
  assert.match(text, /## Diff against main/);
  assert.match(text, /\+first-round-change/);
});

test('past the round limit the blocker asks to tell the owner', () => {
  const { dir, run, write, round } = setup();
  grd(dir, ['config', 'set', 'review.rounds', '1']);
  const r1 = round('### F1 [high] wrong total\nsrc/split.mjs:1\nFix it.\n');
  r1.triage('F1 accept: fix\n');
  write('src/split.mjs', 'fixed\n');
  run('git commit -qam fix');
  const r2 = round('### F2 [high] still wrong\nsrc/split.mjs:1\nFix it.\n');
  r2.triage('F2 accept: fix again\n');
  assert.match(grd(dir, ['review', 'status']), /This is round 2 of a 1-round limit: before another round, tell the owner/);
});

test('--round backfills an earlier round that has findings but no recorded reviewer', () => {
  const { dir, run, write, round } = setup();
  const r1 = round('### F1 [medium] y should be z\nsrc/split.mjs:1\nUse z.\n');
  r1.triage('F1 accept: use z\n');
  write('src/split.mjs', 'z\n');
  run('git commit -qam fix');
  round('NO FINDINGS\n');
  // Both rounds came from review.command, so round 1 is already recorded; a missing round is named.
  assert.match(grd(dir, ['review', 'record', '--model', 'm', '--round', '9'], { ok: false }), /no round 9: rounds are 1, 2/);
  assert.match(grd(dir, ['review', 'record', '--model', 'm', '--round', '1'], { ok: false }), /round 1 already has a recorded reviewer/);
});
