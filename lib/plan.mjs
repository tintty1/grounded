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
<!-- Each ask is a spec with a proof you can run. The proof is a command whose exit code decides pass or fail. -->
- A1: TODO what must be true when this is done
  Proof: \`TODO command that exits 0 only when A1 holds\`

## Riskiest unknown
TODO: one sentence. Then the 2-3 questions that decide the approach, and what changes in the plan when an answer is no.

## Must not break
TODO: the one behavior that would ruin this feature if it broke. Name the ask whose proof guards it, like "guarded by A1".

<!-- Every Proof runs from the repository root. -->

## PRs
<!-- Small, reviewable PRs. The first one is a thin end-to-end slice through the least understood area. Files may be globs. -->
- PR1: TODO title
  Asks: A1
  Files: TODO path/to/file.ts, path/to/dir/
<!-- Optional, for a PR with screens: pages to screenshot and polish (paths on ui.baseUrl), or steps:<file.json> for flows.
  UI: /billing, /billing/new -->

## Out of scope
TODO: what this feature will not do.
`;

const SECTIONS = ['Brief', 'Goal', 'Asks', 'Riskiest unknown', 'Must not break', 'PRs', 'Out of scope'];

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

  const asks = [];
  let ask = null;
  for (const line of sections.Asks || []) {
    const m = line.match(/^-\s+(A\d+):\s*(.*)$/);
    if (m) {
      ask = { id: m[1], spec: m[2].trim(), proof: null };
      asks.push(ask);
      continue;
    }
    const p = line.match(/^\s+Proof:\s*`([^`]+)`/);
    if (p && ask) ask.proof = p[1].trim();
    else if (ask && line.trim() && !/^\s+Proof:/.test(line)) ask.spec += ' ' + line.trim();
  }

  const prs = [];
  let pr = null;
  for (const line of sections.PRs || []) {
    const m = line.match(/^-\s+(PR\d+):\s*(.*)$/);
    if (m) {
      pr = { id: m[1], title: m[2].trim(), asks: [], files: [], ui: [] };
      prs.push(pr);
      continue;
    }
    const a = line.match(/^\s+Asks:\s*(.*)$/);
    const f = line.match(/^\s+Files:\s*(.*)$/);
    if (a && pr) pr.asks = a[1].split(/[,\s]+/).filter(Boolean);
    if (f && pr) pr.files = f[1].split(',').map((s) => s.trim()).filter(Boolean);
    const u = line.match(/^\s+UI:\s*(.*)$/);
    if (u && pr) pr.ui = u[1].split(',').map((s) => s.trim()).filter(Boolean);
  }

  return { title, sections: Object.fromEntries(SECTIONS.map((s) => [s, body(s)])), asks, prs };
}

const unfilled = (text) => !text || /\bTODO\b/.test(text);

export function checkPlan(plan) {
  const errors = [];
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
  const guards = (plan.sections['Must not break'].match(/\bA\d+\b/g) || []).filter((id) => ids.has(id));
  if (!unfilled(plan.sections['Must not break']) && !guards.length) errors.push('"Must not break" names no ask: say which ask\'s proof guards it, like "guarded by A2"');
  return errors;
}

export function prFromPlan(plan, prId) {
  const pr = plan.prs.find((p) => p.id === prId);
  if (!pr) fail(`${prId} is not in the plan (have: ${plan.prs.map((p) => p.id).join(', ') || 'none'})`);
  return pr;
}
