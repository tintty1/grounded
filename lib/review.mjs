// Independent review in rounds: the reviewer gets the diff, the asks and the decision table, never the author's reasoning.
import fs from 'node:fs';
import path from 'node:path';
import { readDecisions } from './decide.mjs';
import { planPath } from './plan.mjs';
import { fail, git, isDirty, readJson, sh, staleReason, writeJson } from './util.mjs';

const MAX_DIFF = 150_000;

export const reviewDir = (dir, scope) => path.join(dir, 'review', scope);

export function rounds(dir, scope) {
  const d = reviewDir(dir, scope);
  if (!fs.existsSync(d)) return [];
  return fs
    .readdirSync(d)
    .filter((n) => /^round-\d+$/.test(n))
    .map((n) => Number(n.slice(6)))
    .sort((a, b) => a - b)
    .map((n) => readRound(dir, scope, n));
}

export function readRound(dir, scope, n) {
  const d = path.join(reviewDir(dir, scope), `round-${n}`);
  const read = (f) => (fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null);
  const findingsText = read('findings.md');
  const triageText = read('triage.md');
  const findings = findingsText === null ? null : parseFindings(findingsText);
  const triage = triageText === null ? [] : parseTriage(triageText);
  const meta = readJson(path.join(d, 'meta.json'), {});
  return { n, dir: d, sha: meta.sha || null, findings, triage, problems: findings ? triageProblems(findings, triage) : ['no findings.md yet: run the reviewer'] };
}

export function parseFindings(text) {
  const items = [...text.matchAll(/^###\s+(F\d+)\s*(?:\[([\w-]+)\])?\s*(.*)$/gm)].map((m) => ({ id: m[1], severity: (m[2] || 'unrated').toLowerCase(), title: m[3].trim() }));
  const none = !items.length && /^\s*NO FINDINGS\s*$/m.test(text);
  return { items, none, malformed: !items.length && !none };
}

export function parseTriage(text) {
  return [...text.matchAll(/^(F\d+)\s+(accept|reject|defer)\s*:\s*(.+)$/gim)].map((m) => ({ id: m[1], action: m[2].toLowerCase(), reason: m[3].trim() }));
}

export function triageProblems(findings, triage) {
  if (findings.malformed) return ['findings.md has no `### F1 [severity] title` headings and no NO FINDINGS line: ask the reviewer to use the format'];
  const problems = [];
  const by = new Map(triage.map((t) => [t.id, t]));
  for (const f of findings.items) {
    const t = by.get(f.id);
    if (!t) problems.push(`${f.id} is not triaged: add \`${f.id} accept|reject|defer: reason\` to triage.md`);
    else if (t.action === 'reject' && !/evidence:/i.test(t.reason)) problems.push(`${f.id} is rejected without \`evidence:\` (a file:line, command output or test that shows the reviewer is wrong)`);
  }
  return problems;
}

const ROLE = `You are an independent code reviewer. You did not write this code, and you have not seen the author's reasoning, on purpose. Be brutal and specific: the question is whether this is ready to merge.

Do these, in order:
1. For each ask, say whether the diff meets it. Name the file:line that shows it, or say what is missing.
2. List every assumption this diff makes about code OUTSIDE the diff (callers, data shapes, config, ordering, concurrency, other services). For each, give the file:line that guarantees it, or say "unverified". Compare with the author's decision table below: an assumption that is missing from the table is a finding.
3. Check dependencies at boundaries, both ways. A finding: business logic that imports or constructs I/O, a database, network, an external service or SDK, the clock, randomness, the filesystem or environment variables directly instead of receiving them. Also a finding: a new interface or abstraction with one implementation that no test uses as a seam. New wiring that ignores the repo's existing way of injecting dependencies is a finding too.
4. Look for bugs, missed callers, broken invariants, unhandled cases and missing tests. Prefer a few real findings over many cosmetic ones.

Write each finding as:

### F1 [high|medium|low] one-line title
file:line
What is wrong, why it matters, and the smallest fix.

Number findings F1, F2, ... If you find nothing that should block the merge, write a single line: NO FINDINGS`;

export function buildReviewPrompt(root, dir, { scope, pr, base, asks, plan: planMode }) {
  if (!planMode && isDirty(root)) fail('commit your work first: the reviewer reviews commits');
  const previous = rounds(dir, scope);
  const open = previous.find((r) => r.problems.length);
  if (open) fail(`round ${open.n} is not finished:\n  ${open.problems.join('\n  ')}`);
  const n = previous.length + 1;
  const parts = [];

  if (planMode) {
    parts.push(
      `You are reviewing a feature plan before any code is written. Assume it is now two weeks after this plan shipped and it caused an incident. Write the post-mortem: what went wrong and which line of the plan allowed it. Then list missing asks, proofs that would pass while the feature is broken, a riskiest unknown that is not actually the riskiest, and PRs that are too big or ordered badly.\n\nWrite each finding as:\n\n### F1 [high|medium|low] one-line title\nWhat is wrong and how to change the plan.\n\nIf the plan is sound, write a single line: NO FINDINGS`,
    );
    parts.push(`## The plan\n\n${fs.readFileSync(planPath(dir), 'utf8')}`);
  } else {
    parts.push(ROLE);
    parts.push(`## Asks for ${pr}\n\n${asks.map((a) => `- ${a.id}: ${a.spec}\n  Proof: \`${a.proof}\``).join('\n')}`);
    const decisions = readDecisions(dir).filter((d) => !d.pr || d.pr === pr);
    parts.push(
      `## The author's decision table\n\n` +
        (decisions.length
          ? `| ID | Decision | Confidence | Reverse | Tripwire |\n|---|---|---|---|---|\n${decisions.map((d) => `| ${d.id} | ${d.decision} | ${d.confidence} | ${d.reverse} | ${d.tripwire || ''} |`).join('\n')}`
          : 'The author logged no decisions under uncertainty. Every unverified assumption you find is therefore unlogged.'),
    );
    const mergeBase = git(root, ['merge-base', base, 'HEAD']);
    const stat = git(root, ['diff', '--stat', mergeBase, 'HEAD', '--', '.', ':(exclude).grounded']);
    let diff = git(root, ['diff', mergeBase, 'HEAD', '--', '.', ':(exclude).grounded'], { trim: false });
    if (!diff.trim()) fail(`no committed changes since ${base}`);
    let note = '';
    if (diff.length > MAX_DIFF) {
      diff = diff.slice(0, MAX_DIFF);
      note = `\n\n(The diff was cut at ${MAX_DIFF} characters. Read the full files in the repository for the rest: ${root})`;
    }
    parts.push(`## Diff against ${base} (merge-base ${mergeBase.slice(0, 8)})\n\n${stat}\n\n\`\`\`diff\n${diff}\n\`\`\`${note}`);
    parts.push(`You may read any file in the repository at ${root} to check callers and assumptions.`);
  }

  if (previous.length) {
    const last = previous.at(-1);
    const findings = fs.readFileSync(path.join(last.dir, 'findings.md'), 'utf8');
    const triage = fs.existsSync(path.join(last.dir, 'triage.md')) ? fs.readFileSync(path.join(last.dir, 'triage.md'), 'utf8') : '';
    parts.push(
      `## Round ${last.n}: your findings and the author's answers\n\nCheck that each accepted fix landed. Challenge a rejection whose evidence does not hold, and raise it again with the reason. Do not raise a deferred finding again unless it is worse than stated. Then look for anything new.\n\n### Findings\n\n${findings}\n\n### Answers\n\n${triage}`,
    );
  }

  const d = path.join(reviewDir(dir, scope), `round-${n}`);
  fs.mkdirSync(d, { recursive: true });
  const ask = path.join(d, 'ask.md');
  fs.writeFileSync(ask, parts.join('\n\n') + '\n');
  writeJson(path.join(d, 'meta.json'), { sha: planMode ? null : git(root, ['rev-parse', 'HEAD']) });
  return { n, ask, dir: d };
}

export function runReviewer(dir, scope, command, cwd) {
  if (!command) fail('no reviewer command: set one with `grd config set review.command "<cmd>"` (it reads the prompt on stdin), or run the reviewer yourself and save its reply to findings.md');
  const all = rounds(dir, scope);
  const last = all.at(-1);
  if (!last) fail('no round yet: run `grd review prompt` first');
  if (last.findings) fail(`round ${last.n} already has findings.md`);
  const input = fs.readFileSync(path.join(last.dir, 'ask.md'), 'utf8');
  const r = sh(command, { input, cwd: cwd || dir });
  if (r.code !== 0) fail(`the reviewer command exited ${r.code}:\n${r.out.slice(-2000)}`);
  // Only stdout is the review: a CLI that logs or echoes the prompt on stderr would otherwise plant the prompt's own example finding.
  fs.writeFileSync(path.join(last.dir, 'findings.md'), r.stdout);
  fs.writeFileSync(path.join(last.dir, 'reviewer.txt'), command + '\n');
  return readRound(dir, scope, last.n);
}

// Done when every round is triaged, the last round saw the code as it is now, and either it found nothing,
// or the round limit is reached and nothing in it was accepted (an accepted finding means a code change, which needs a look).
export function reviewState(root, dir, scope, maxRounds) {
  const all = rounds(dir, scope);
  const problems = all.flatMap((r) => r.problems.map((p) => `round ${r.n}: ${p}`));
  const last = all.at(-1);
  const clean = !!last?.findings?.none;
  const stale = root && last ? (last.sha ? staleReason(root, last.sha) : 'the round has no recorded commit (meta.json): it was not made by `grd review prompt`') : null;
  const accepted = last ? last.triage.filter((t) => t.action === 'accept').length : 0;
  let blocker = null;
  if (!last) blocker = 'no round yet';
  else if (problems.length) blocker = problems[0];
  else if (stale) blocker = `round ${last.n} reviewed older code (${stale}): run another round`;
  else if (!clean && all.length < maxRounds) blocker = `round ${last.n} had findings and the limit is ${maxRounds} rounds: fix, commit and run another round`;
  else if (!clean && accepted) blocker = `round ${last.n} accepted ${accepted} finding(s): fix them, commit and run another round so the fixes get a look`;
  const done = !blocker;
  const count = { flagged: 0, accept: 0, reject: 0, defer: 0 };
  for (const r of all) {
    count.flagged += r.findings?.items.length || 0;
    for (const t of r.triage) count[t.action]++;
  }
  return { rounds: all, problems, done, blocker, stale, clean, count, last };
}
