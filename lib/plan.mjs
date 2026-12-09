// The plan: written before code, parsed by every gate after it.
import fs from 'node:fs';
import path from 'node:path';
import { fail } from './util.mjs';

export const PLAN_TEMPLATE = (title, { yolo = false } = {}) => `# Feature: ${title}

## Brief
TODO: the request word for word.

## In my words
TODO: the goal and the problem behind it, restated in your own words. The owner strikes what is wrong at the checkpoint.

## Goal
TODO: one sentence that starts with a verb. Then what it is and what it is not.

## Asks
<!-- Each ask is a spec with a proof you can run. The proof is a command whose exit code decides pass or fail.
State the outcome, not the mechanism: "an expired credit can never be spent", not "the sweep expires old credits".
A proof of a rule a background job enforces runs with the job off: the job never runs, and the spend must still be refused. -->
- A1: TODO: what must be true when this is done
  Proof: \`TODO: command that exits 0 only when A1 holds\`
<!-- Optional, and needed for a PR with a UI: or API: line: a check on the real surface (the running app, API or CLI),
the cheapest one that fails when the ask breaks. Not a test runner. Or a step only the owner can do:
  Verify: \`curl -fs localhost:3000/api/export | jq -e '.rows | length > 0'\`
  Verify: manual: pay with a real card on /billing and see the receipt -->

## Riskiest unknown
TODO: one sentence. Then the 2-3 questions that decide the approach, and what changes in the plan when an answer is no.

## Must not break
TODO: the one behavior that would ruin this feature if it broke. Name the ask whose proof guards it, like "guarded by A1".
<!-- For each background job (cron, sweep, queue worker, reconcile) a correctness or money rule here depends on: what if it runs late,
is stopped, crashes before its step, or is starved by an earlier step in the same task? Enforce the rule on the write path too,
or say here that it depends on the job, with its monitoring and how big the exposure is, and log it with grd decide.
When a PR touches a migration, job, worker, cron, queue or .sql file, add a line:
Runs twice: what happens when it runs twice, or crashes halfway, and why the end state is still right. -->

<!-- Every Proof runs from the repository root. -->

## PRs
<!-- Small, reviewable PRs. The first one is a thin end-to-end slice through the least understood area. Files may be globs.
A PR that needs another PR's code says so with "After: PR1": it is built on that PR's branch. A PR with no After line
branches from trunk and can be built at the same time as the others, in its own worktree. -->
- PR1: TODO: title
  Asks: A1
  Files: TODO: path/to/file.ts, path/to/dir/
<!-- Optional, for a PR with screens: pages to screenshot and polish (paths on ui.baseUrl), or steps:<file.json> for flows.
  UI: /billing, /billing/new
Optional: the contracts this PR changes (public API, exported functions, CLI flags, HTTP or event payloads, config keys), or "none".
The reviewer compares it with the diff.
  API: adds GET /invoices/export; config key billing.export.limit
  After: PR1
Optional: this PR's own proof of one of its asks, replacing that ask's Proof for this PR only (a script its branch lacks),
and a note for the PR body that stays out of the title:
  Proof A1: \`command\`
  Note: kept whole because splitting it needs a sixth PR -->

## Out of scope
TODO: what this feature will not do.

<!-- Optional: ## Threat model. Who the reviewer defends the asks against. Without it the reviewer assumes hostile users and
external callers, an honest but fallible team, and leaves out maintainers deliberately defeating the repo's own checks.
Add the section when that is wrong for this feature, for example a guard that must hold against a malicious insider. -->
${yolo ? YOLO_SECTIONS : ''}`;

// Sections a hands-off run needs: the agent decides alone after the go, so the rules it decides by are written first.
const YOLO_SECTIONS = `
## Decision policy
P1 Security and data: permission checks on every entry point, input validated at the boundaries, no secrets in code, never weaken auth to make something work.
P2 Correctness: money and state rules enforced when data is written, not by a background job. Every job, migration and script is safe to run twice.
P3 UX: follow the platform and the repo's design system; empty, loading and error states; keyboard and labels; fewer steps.
P4 Performance: no N+1 queries, paginate lists that can grow, measure before optimizing.
P5 Maintainability: match the repo's patterns, boring proven libraries, no new dependency when the standard library does it.
P6 Reversibility: when still tied, the option cheapest to undo, behind a flag.
Ties between options that are both fine: the nearest existing screen or endpoint wins, then the repo's Defaults list, then the Recommended option, then P6.
Scope: the smallest behavior that meets the ask; list what was left out.

## Hard stops
Never on the agent's own judgment: pushing or opening a PR on a shared remote, deploying, touching production data, spending money or creating accounts, using real credentials, sending email or messages, deleting user data, adding a dependency with an unclear license. A PR that needs one is parked with grd park.

## Grants
TODO: what the owner allows up front, like "may push the branch to origin", or "none".
`;

// A bug fix: one PR whose proof is the reproduction. Filled in by grd fix.
export const FIX_TEMPLATE = (title, repro) => `# Feature: ${title}

## Brief
TODO: the bug report word for word.

## In my words
TODO: what goes wrong, for whom, and what should happen instead.

## Goal
TODO: one sentence that starts with a verb, like "Stop refunds from being counted twice". Then what the fix does not change.

## Asks
- A1: TODO: the behavior that is wrong today and must hold after the fix
  Proof: \`${repro.replace(/`/g, "'")}\`

## Riskiest unknown
The root cause. TODO: the 2-3 places it could be, and what changes in the fix if it is the other one.

## Must not break
TODO: the behavior next to the bug that must keep working, guarded by A1.

## PRs
- PR1: TODO: fix title
  Asks: A1
  Files: TODO: path/to/file.ts, path/to/test/

## Out of scope
TODO: the related problems this fix leaves alone.
`;

// Threat model is optional; the others are required by checkPlan.
const SECTIONS = ['Brief', 'In my words', 'Goal', 'Asks', 'Riskiest unknown', 'Must not break', 'PRs', 'Out of scope', 'Threat model', 'Decision policy', 'Hard stops', 'Grants'];

export function planPath(dir) {
  return path.join(dir, 'plan.md');
}

export function readPlan(dir) {
  const file = planPath(dir);
  if (!fs.existsSync(file)) fail(`no plan at ${file}`);
  return parsePlan(fs.readFileSync(file, 'utf8'));
}

export function parsePlan(text) {
  const clean = text.replace(/<!--[\s\S]*?-->/g, '');
  const title = (clean.match(/^#\s+Feature:\s*(.+)$/m) || [])[1]?.trim() || '';
  const sections = {};
  let current = null;
  for (const line of clean.split('\n')) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      current = h[1];
      sections[current] = [];
    } else if (current) sections[current].push(line);
  }
  const body = (name) => (sections[name] || []).join('\n').trim();

  // Lines that look like an item but do not parse are reported, never folded into the item above them.
  const problems = [];
  const asks = [];
  let ask = null;
  for (const line of sections.Asks || []) {
    const m = line.match(/^-\s+(A\d+):\s*(.*)$/);
    if (m) {
      ask = { id: m[1], spec: m[2].trim(), proof: null, verify: null };
      asks.push(ask);
      continue;
    }
    if (/^\s*[-*]\s/.test(line)) {
      problems.push(`Asks: "${line.trim()}" is not \`- A<n>: spec\``);
      ask = null;
      continue;
    }
    if (/^\s*Verify:/.test(line)) {
      const v = line.match(/^\s+Verify:\s*(?:`([^`]+)`|manual:\s*(\S.*))\s*$/);
      if (!ask) problems.push(`Asks: a Verify line with no ask above it: "${line.trim()}"`);
      else if (!v) problems.push(`${ask.id}: the Verify line must be indented and hold one \`command\` in backticks, or \`manual: <steps for the owner>\``);
      else if (ask.verify) problems.push(`${ask.id} has two Verify lines`);
      else ask.verify = v[1] ? { cmd: v[1].trim() } : { manual: v[2].trim() };
      continue;
    }
    const p = line.match(/^\s+Proof:\s*`([^`]+)`\s*$/);
    if (/^\s*Proof:/.test(line)) {
      if (!ask) problems.push(`Asks: a Proof line with no ask above it: "${line.trim()}"`);
      else if (!p) problems.push(`${ask.id}: the Proof line must be indented and hold one \`command\` in backticks`);
      else if (ask.proof) problems.push(`${ask.id} has two Proof lines`);
      else ask.proof = p[1].trim();
    } else if (ask && line.trim()) ask.spec += ' ' + line.trim();
  }

  const prs = [];
  let pr = null;
  for (const line of sections.PRs || []) {
    const m = line.match(/^-\s+(PR\d+):\s*(.*)$/);
    if (m) {
      pr = { id: m[1], title: m[2].trim(), asks: [], files: [], ui: [], api: '', after: [], proofs: {}, note: '' };
      prs.push(pr);
      continue;
    }
    if (/^\s*[-*]\s/.test(line)) {
      problems.push(`PRs: "${line.trim()}" is not \`- PR<n>: title\``);
      pr = null;
      continue;
    }
    // Proof A<n>: this PR's own proof of an ask, replacing the ask's Proof for this PR only (a script this branch lacks).
    const proof = line.match(/^\s+Proof\s+(A\d+):\s*(.*)$/);
    const field = proof ? null : line.match(/^\s+(Asks|Files|UI|API|After|Note):\s*(.*)$/);
    if (!field && !proof) {
      if (line.trim()) problems.push(`PRs: "${line.trim()}" is not an Asks, Files, UI, API, After, Note or Proof A<n> line`);
      continue;
    }
    if (!pr) {
      problems.push(`PRs: "${line.trim()}" has no PR above it`);
      continue;
    }
    if (proof) {
      // The same rule as an ask's Proof line: one command in backticks.
      const [, id, raw] = proof;
      const cmd = raw.match(/^`([^`]+)`\s*$/)?.[1];
      if (id in pr.proofs) problems.push(`${pr.id} has two Proof ${id} lines`);
      else if (cmd === undefined) problems.push(`${pr.id}: the Proof ${id} line must be indented and hold one \`command\` in backticks`);
      else pr.proofs[id] = cmd.trim();
      continue;
    }
    const [, key, value] = field;
    const k = key.toLowerCase();
    if (pr[`_${k}`]) problems.push(`${pr.id} has two ${key} lines`);
    pr[`_${k}`] = true;
    // API: free text, the contract changes this PR makes (or "none"). The reviewer compares it with the diff.
    // Note: free text for the PR body, kept out of the title.
    pr[k] = k === 'api' || k === 'note' ? value.trim() : k === 'asks' || k === 'after' ? value.split(/[,\s]+/).filter(Boolean) : value.split(',').map((s) => s.trim()).filter(Boolean);
  }
  for (const p of prs) for (const k of ['_asks', '_files', '_ui', '_api', '_after', '_note']) delete p[k];

  return { title, sections: Object.fromEntries(SECTIONS.map((s) => [s, body(s)])), asks, prs, problems };
}

// Only the template's own placeholders count as unfilled: a line or field that starts with "TODO:".
// A brief about a TODO list is not a placeholder.
const unfilled = (text) => !text || /^\s*TODO:/m.test(text);

// A file that holds work which can run twice or stop halfway: a migration, job, worker, cron, queue or SQL.
// A tasks/ folder is a job folder (Celery, Rake), except under a screen folder like src/pages/tasks/.
export const RUNS_TWICE_FILE = /(^|\/)(?:migrations?|migrate|jobs?|workers?|cron|crons|queues?|(?<!(?:pages|components|ui|views|screens|routes)\/)tasks?)(\/|$)|\.sql$|(^|[/_.-])(job|worker|cron|queue|sweep|reconcile|migrate|migration)s?(?:[._-][^/]*)?\.(py|[cm]?[jt]sx?|rb|go|rs|php|java|kt|ex|exs|cs|sh|bash)$/i;

// A Verify command that is a test runner proves nothing a Proof does not: Verify is the real surface.
// A named script counts as a test runner too (test:unit, test-watch), unless its name says it drives the real surface.
const SCRIPT_TEST = String.raw`test(?!\w|[:_-](?:e2e|integration|acceptance|smoke|browser|ui|api|system|visual|playwright|cypress)\b)`;
export const TEST_RUNNER = new RegExp(
  String.raw`^\s*(?:(?:cd\s+\S+\s*&&\s*)?(?:uv run\s+|poetry run\s+|npx\s+|pnpm\s+(?:exec\s+)?|yarn\s+|bunx?\s+)?)(?:pytest|py\.test|python\s+-m\s+(?:pytest|unittest)|jest|vitest|mocha|ava|tap|rspec|phpunit|go\s+test|cargo\s+test|dotnet\s+test|mvn\s+test|gradle\s+test|node\s+--test|bun\s+test|deno\s+test|(?:npm|pnpm|yarn)\s+(?:run\s+)?${SCRIPT_TEST}|make\s+${SCRIPT_TEST})`,
  'i',
);

// strict: plans written with this version (state.version 2): "In my words" and the run-twice line are required.
// yolo: a hands-off run also needs its decision policy, hard stops and grants written down.
export function checkPlan(plan, { strict = false, yolo = false } = {}) {
  const errors = [...(plan.problems || [])];
  if (strict && unfilled(plan.sections['In my words'])) errors.push('section "In my words" is empty or still has TODO: restate the goal and the problem in your own words');
  if (yolo) for (const s of ['Decision policy', 'Hard stops', 'Grants']) if (unfilled(plan.sections[s])) errors.push(`section "${s}" is empty or still has TODO: a hands-off run decides by it`);
  for (const a of plan.asks) if (a.verify?.cmd && TEST_RUNNER.test(a.verify.cmd)) errors.push(`${a.id}: Verify \`${a.verify.cmd}\` is a test runner. Verify runs the real surface (a request to the running app, the CLI on a real input, grd shots --steps); the tests belong in Proof`);
  if (strict) {
    const touches = plan.prs.flatMap((p) => p.files).filter((f) => RUNS_TWICE_FILE.test(f));
    if (touches.length && !/^\s*Runs twice:\s*\S/m.test(plan.sections['Must not break'] || ''))
      errors.push(`the PRs touch ${touches.slice(0, 3).join(', ')}: add a "Runs twice:" line under Must not break (what happens when it runs twice or crashes halfway)`);
  }
  if (!plan.title || unfilled(plan.title)) errors.push('the title line `# Feature: ...` is missing');
  for (const s of ['Brief', 'Goal', 'Riskiest unknown', 'Must not break', 'Out of scope']) {
    if (unfilled(plan.sections[s])) errors.push(`section "${s}" is empty or still has TODO`);
  }
  if (!plan.asks.length) errors.push('no asks: write `- A1: ...` lines under ## Asks');
  const ids = new Set();
  for (const a of plan.asks) {
    if (ids.has(a.id)) errors.push(`${a.id} appears twice`);
    ids.add(a.id);
    if (unfilled(a.spec)) errors.push(`${a.id} has no spec`);
    if (!a.proof) errors.push(`${a.id} has no proof: add a line \`  Proof: \\\`command\\\`\``);
    else if (unfilled(a.proof)) errors.push(`${a.id} proof is still TODO`);
  }
  if (!plan.prs.length) errors.push('no PRs: write `- PR1: ...` lines under ## PRs');
  const covered = new Set();
  for (const p of plan.prs) {
    if (unfilled(p.title)) errors.push(`${p.id} has no title`);
    if (!p.asks.length) errors.push(`${p.id} lists no asks`);
    if (!p.files.length || p.files.some(unfilled)) errors.push(`${p.id} lists no expected files (or still TODO)`);
    for (const a of p.asks) {
      if (!ids.has(a)) errors.push(`${p.id} names ${a}, which is not an ask`);
      covered.add(a);
    }
    for (const [a, cmd] of Object.entries(p.proofs || {})) {
      if (!ids.has(a)) errors.push(`${p.id}: Proof ${a} names ${a}, which is not an ask`);
      else if (!p.asks.includes(a)) errors.push(`${p.id}: Proof ${a} replaces the proof of ${a}, which ${p.id} does not list in Asks`);
      if (unfilled(cmd)) errors.push(`${p.id}: Proof ${a} is empty or still TODO`);
    }
  }
  for (const a of plan.asks) if (!covered.has(a.id)) errors.push(`${a.id} is not in any PR`);
  const prIds = new Set(plan.prs.map((p) => p.id));
  for (const p of plan.prs) for (const d of p.after) if (!prIds.has(d) || d === p.id) errors.push(`${p.id} comes after ${d}, which is ${d === p.id ? 'itself' : 'not a PR'}`);
  const cycle = afterCycle(plan.prs);
  if (cycle) errors.push(`the After lines go in a circle: ${cycle.join(' → ')}`);
  const guards = (plan.sections['Must not break'].match(/\bA\d+\b/g) || []).filter((id) => ids.has(id));
  if (!unfilled(plan.sections['Must not break']) && !guards.length) errors.push('"Must not break" names no ask: say which ask\'s proof guards it, like "guarded by A2"');
  return errors;
}

function afterCycle(prs) {
  const by = new Map(prs.map((p) => [p.id, p]));
  const state = new Map();
  const visit = (id, trail) => {
    if (state.get(id) === 'done') return null;
    if (state.get(id) === 'open') return [...trail.slice(trail.indexOf(id)), id];
    state.set(id, 'open');
    for (const d of by.get(id)?.after || []) {
      const c = by.has(d) && d !== id ? visit(d, [...trail, id]) : null;
      if (c) return c;
    }
    state.set(id, 'done');
    return null;
  };
  for (const p of prs) {
    const c = visit(p.id, []);
    if (c) return c;
  }
  return null;
}

// How strict checkPlan is for this feature: plans started with this version need "In my words" and run-twice lines,
// a hands-off feature needs its policy sections too.
export const planOpts = (state) => ({ strict: (state.version || 1) >= 2, yolo: !!state.yolo });

// A plan whose review before code (the pre-mortem) is required: not light, not a one-PR fix.
export const needsPreMortem = (state) => !state.light && !state.fix;

export function prFromPlan(plan, prId) {
  const pr = plan.prs.find((p) => p.id === prId);
  if (!pr) fail(`${prId} is not in the plan (have: ${plan.prs.map((p) => p.id).join(', ') || 'none'})`);
  return pr;
}

// The asks of one PR as that PR proves them: a `Proof A<n>:` line in the PR entry replaces the ask's proof.
// planProof keeps the ask's own, for the PR body.
export const prAsks = (plan, pr) =>
  pr.asks.map((id) => plan.asks.find((a) => a.id === id)).filter(Boolean).map((a) => (pr.proofs?.[a.id] ? { ...a, proof: pr.proofs[a.id], planProof: a.proof } : a));
