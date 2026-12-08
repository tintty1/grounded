// The plan: written before code, parsed by every gate after it.
import fs from 'node:fs';
import path from 'node:path';
import { fail } from './util.mjs';

export const PLAN_TEMPLATE = (title) => `# Feature: ${title}

## Brief
TODO: the request word for word.

## Goal
TODO: one sentence that starts with a verb. Then what it is and what it is not.

## Asks
<!-- Each ask is a spec with a proof you can run. The proof is a command whose exit code decides pass or fail.
State the outcome, not the mechanism: "an expired credit can never be spent", not "the sweep expires old credits".
A proof of a rule a background job enforces runs with the job off: the job never runs, and the spend must still be refused. -->
- A1: TODO: what must be true when this is done
  Proof: \`TODO: command that exits 0 only when A1 holds\`

## Riskiest unknown
TODO: one sentence. Then the 2-3 questions that decide the approach, and what changes in the plan when an answer is no.

## Must not break
TODO: the one behavior that would ruin this feature if it broke. Name the ask whose proof guards it, like "guarded by A1".
<!-- For each background job (cron, sweep, queue worker, reconcile) a correctness or money rule here depends on: what if it runs late,
is stopped, crashes before its step, or is starved by an earlier step in the same task? Enforce the rule on the write path too,
or say here that it depends on the job, with its monitoring and how big the exposure is, and log it with grd decide. -->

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
  After: PR1 -->

## Out of scope
TODO: what this feature will not do.

<!-- Optional: ## Threat model. Who the reviewer defends the asks against. Without it the reviewer assumes hostile users and
external callers, an honest but fallible team, and leaves out maintainers deliberately defeating the repo's own checks.
Add the section when that is wrong for this feature, for example a guard that must hold against a malicious insider. -->
`;

// Threat model is optional; the others are required by checkPlan.
const SECTIONS = ['Brief', 'Goal', 'Asks', 'Riskiest unknown', 'Must not break', 'PRs', 'Out of scope', 'Threat model'];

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
      ask = { id: m[1], spec: m[2].trim(), proof: null };
      asks.push(ask);
      continue;
    }
    if (/^\s*[-*]\s/.test(line)) {
      problems.push(`Asks: "${line.trim()}" is not \`- A<n>: spec\``);
      ask = null;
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
      pr = { id: m[1], title: m[2].trim(), asks: [], files: [], ui: [], api: '', after: [] };
      prs.push(pr);
      continue;
    }
    if (/^\s*[-*]\s/.test(line)) {
      problems.push(`PRs: "${line.trim()}" is not \`- PR<n>: title\``);
      pr = null;
      continue;
    }
    const field = line.match(/^\s+(Asks|Files|UI|API|After):\s*(.*)$/);
    if (!field) {
      if (line.trim()) problems.push(`PRs: "${line.trim()}" is not an Asks, Files, UI, API or After line`);
      continue;
    }
    if (!pr) {
      problems.push(`PRs: "${line.trim()}" has no PR above it`);
      continue;
    }
    const [, key, value] = field;
    const k = key.toLowerCase();
    if (pr[`_${k}`]) problems.push(`${pr.id} has two ${key} lines`);
    pr[`_${k}`] = true;
    // API: free text, the contract changes this PR makes (or "none"). The reviewer compares it with the diff.
    pr[k] = k === 'api' ? value.trim() : k === 'asks' || k === 'after' ? value.split(/[,\s]+/).filter(Boolean) : value.split(',').map((s) => s.trim()).filter(Boolean);
  }
  for (const p of prs) for (const k of ['_asks', '_files', '_ui', '_api', '_after']) delete p[k];

  return { title, sections: Object.fromEntries(SECTIONS.map((s) => [s, body(s)])), asks, prs, problems };
}

// Only the template's own placeholders count as unfilled: a line or field that starts with "TODO:".
// A brief about a TODO list is not a placeholder.
const unfilled = (text) => !text || /^\s*TODO:/m.test(text);

export function checkPlan(plan) {
  const errors = [...(plan.problems || [])];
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

export function prFromPlan(plan, prId) {
  const pr = plan.prs.find((p) => p.id === prId);
  if (!pr) fail(`${prId} is not in the plan (have: ${plan.prs.map((p) => p.id).join(', ') || 'none'})`);
  return pr;
}
