// Decisions made under uncertainty: logged, labeled, given a tripwire, and graded later.
import fs from 'node:fs';
import path from 'node:path';
import { fail, nowIso, withLock } from './util.mjs';

const COLS = ['id', 'ts', 'pr', 'decision', 'why', 'confidence', 'reverse', 'tripwire', 'result'];
export const CONFIDENCE = ['measured', 'inferred', 'guess'];
export const REVERSE = ['cheap', 'costly'];

const file = (dir) => path.join(dir, 'decisions.tsv');
const clean = (s) => String(s ?? '').replace(/[\t\n\r]+/g, ' ').trim();

export function readDecisions(dir) {
  if (!fs.existsSync(file(dir))) return [];
  const [, ...lines] = fs.readFileSync(file(dir), 'utf8').split('\n');
  return lines.filter(Boolean).map((l) => Object.fromEntries(l.split('\t').map((v, i) => [COLS[i], v ?? ''])));
}

function writeAll(dir, rows) {
  const text = [COLS.join('\t'), ...rows.map((r) => COLS.map((c) => clean(r[c])).join('\t'))].join('\n') + '\n';
  fs.writeFileSync(file(dir), text);
}

// The marker a costly guess leaves in the code, so finish can check the tripwire is really there.
export const marker = (dir, id) => `ASSUMPTION ${path.basename(dir)}-${id}`;

export function addDecision(dir, { pr, decision, why, confidence, reverse, tripwire }) {
  if (!decision) fail('give the decision as text');
  if (!why) fail('--why is required: a decision without a reason cannot be reviewed');
  if (!CONFIDENCE.includes(confidence)) fail(`--confidence must be one of ${CONFIDENCE.join(', ')}`);
  if (!REVERSE.includes(reverse)) fail(`--reverse must be one of ${REVERSE.join(', ')}`);
  if (confidence === 'guess' && reverse === 'costly' && !tripwire)
    fail('a costly guess needs --tripwire: how a log line, metric or assert will fire when the guess is wrong');
  // PRs built in parallel worktrees share this file: number and write under one lock.
  return withLock(file(dir), () => {
    const rows = readDecisions(dir);
    const id = `D${rows.length + 1}`;
    rows.push({ id, ts: nowIso(), pr: pr || '', decision, why, confidence, reverse, tripwire: tripwire || '', result: '' });
    writeAll(dir, rows);
    return id;
  });
}

export function gradeDecision(dir, id, verdict, note) {
  if (!['right', 'wrong'].includes(verdict)) fail('the result is right or wrong');
  withLock(file(dir), () => {
    const rows = readDecisions(dir);
    const row = rows.find((r) => r.id === id);
    if (!row) fail(`no decision ${id}`);
    row.result = `${verdict}${note ? `: ${note}` : ''} (${nowIso().slice(0, 10)})`;
    writeAll(dir, rows);
  });
}

// Guesses older than `days` with no result yet: time to look at the tripwire and grade them.
export function dueGuesses(rows, days, now = Date.now()) {
  return rows.filter((r) => r.confidence === 'guess' && !r.result && now - Date.parse(r.ts) > days * 86400000);
}

export function calibration(rows) {
  const graded = rows.filter((r) => r.result);
  const by = {};
  for (const r of graded) {
    by[r.confidence] ??= { right: 0, wrong: 0 };
    by[r.confidence][r.result.startsWith('right') ? 'right' : 'wrong']++;
  }
  return by;
}
