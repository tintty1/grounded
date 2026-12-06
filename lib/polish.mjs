// Polish passes for a PR that has screens: shoot, ask a judge who looks at the screenshots, triage, fix, shoot again.
import fs from 'node:fs';
import path from 'node:path';
import { parseFindings, parseTriage, triageProblems } from './review.mjs';
import { readShots, shotsIntegrity } from './shots.mjs';
import { fail, sh, staleReason } from './util.mjs';

export const polishDir = (dir, pr) => path.join(dir, 'polish', pr);

const FOCUS = {
  structure: 'STRUCTURE: layout and hierarchy at every size. Is the most important thing the most visible? Does anything break, overflow, stack badly or leave dead space on phone or desktop? Are empty, loading and error states designed?',
  craft: 'CRAFT: spacing, alignment, typography, color and contrast, consistency with the rest of the app, states of every control (hover, focus, disabled), copy that is clear and short.',
  moment: 'THE MOMENT: the one interaction this feature exists for. Does it feel fast, obvious and good? What would make a user say they want this? Remove anything that distracts from it.',
};

export function focusFor(n, passes) {
  if (passes >= 3) return [FOCUS.structure, FOCUS.craft, FOCUS.moment][Math.min(n, 3) - 1] + (n > 3 ? ' And anything still weak.' : '');
  if (passes === 1) return Object.values(FOCUS).join('\n\n');
  return n === 1 ? FOCUS.structure : `${FOCUS.craft}\n\n${FOCUS.moment}`;
}

export function passes(dir, pr) {
  const d = polishDir(dir, pr);
  if (!fs.existsSync(d)) return [];
  return fs
    .readdirSync(d)
    .filter((n) => /^pass-\d+$/.test(n))
    .map((n) => Number(n.slice(5)))
    .sort((a, b) => a - b)
    .map((n) => readPass(dir, pr, n));
}

export function readPass(dir, pr, n) {
  const d = path.join(polishDir(dir, pr), `pass-${n}`);
  const read = (f) => (fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null);
  const f = read('findings.md');
  const t = read('triage.md');
  const findings = f === null ? null : parseFindings(f);
  const triage = t === null ? [] : parseTriage(t);
  return { n, dir: d, shots: readShots(d), findings, triage, problems: findings ? triageProblems(findings, triage) : ['no findings.md yet: run the judge'] };
}

export function buildPolishPrompt(dir, { pr, asks, plan, n, total, report, shotsDir }) {
  const prev = passes(dir, pr).filter((p) => p.n < n).at(-1);
  const parts = [];
  parts.push(`You are a demanding product designer and UX reviewer. You did not build this, and you have not seen the builder's reasoning. Judge the screens below as if this ships to real users tomorrow. Be brutal and specific.

Open every screenshot file listed below and look at it (start with contact-sheet.png for the overview). Judge only what you can see, and name the screenshot and size for every finding.

Focus of this pass (${n} of ${total}):
${focusFor(n, total)}`);
  parts.push(`## What this screen is for\n\n${plan.sections.Goal}\n\nAsks:\n${asks.map((a) => `- ${a.id}: ${a.spec}`).join('\n')}`);
  parts.push(`## Screenshots\n\nFolder: ${shotsDir}\n- ${path.join(shotsDir, 'contact-sheet.png')}\n${report.pages.map((p) => `- ${path.join(shotsDir, p.file)} (${p.name}, ${p.width}x${p.height}, ${p.url})`).join('\n')}`);
  const measured = report.pages.flatMap((p) => [...p.errors.map((e) => `- error ${p.name}@${p.width}: ${e}`), ...p.warnings.map((w) => `- warning ${p.name}@${p.width}: ${w}`)]);
  parts.push(`## Measured by the tool\n\n${report.counts.errors} errors, ${report.counts.warnings} warnings${prev?.shots ? ` (previous pass: ${prev.shots.counts.errors} errors, ${prev.shots.counts.warnings} warnings)` : ''}.\n${measured.join('\n') || 'Nothing measured.'}\nMeasured errors are findings already; add them only if you have something to say about the fix.`);
  if (prev?.findings) {
    parts.push(`## Pass ${prev.n}: your findings and the builder's answers\n\nCheck in the new screenshots that each accepted fix landed. Challenge a rejection whose evidence does not hold.\n\n${fs.readFileSync(path.join(prev.dir, 'findings.md'), 'utf8')}\n\n### Answers\n\n${fs.existsSync(path.join(prev.dir, 'triage.md')) ? fs.readFileSync(path.join(prev.dir, 'triage.md'), 'utf8') : ''}`);
  }
  parts.push(`Write each finding as:

### F1 [high|medium|low] one-line title
screenshot name @ size
What is wrong, why a user would care, and the smallest change that fixes it.

Number findings F1, F2, ... Prefer five findings that matter over twenty nitpicks. If nothing should change before shipping, write a single line: NO FINDINGS`);
  const ask = path.join(shotsDir, 'ask.md');
  fs.writeFileSync(ask, parts.join('\n\n') + '\n');
  return ask;
}

export function runPolishJudge(dir, pr, command, cwd) {
  if (!command) fail('no judge command: set `grd config set polish.command "<cmd>"` (a different model that can open image files), or run a subagent on a different model with ask.md and save its reply as findings.md');
  const last = passes(dir, pr).at(-1);
  if (!last) fail('no pass yet: run `grd polish prompt` first');
  if (last.findings) fail(`pass ${last.n} already has findings.md`);
  const r = sh(command, { input: fs.readFileSync(path.join(last.dir, 'ask.md'), 'utf8'), cwd });
  if (r.code !== 0) fail(`the judge command exited ${r.code}:\n${r.out.slice(-2000)}`);
  fs.writeFileSync(path.join(last.dir, 'findings.md'), r.stdout);
  return readPass(dir, pr, last.n);
}

// For finish: the passes asked for, all judged and triaged, then a final run at HEAD with no errors.
// The last pass must have found nothing or accepted nothing: an accepted finding is a change the judge has not seen.
// The final screens must cover every UI entry of the PR at the configured sizes.
export function polishState(root, dir, prPlan, required, sizes) {
  const pr = prPlan.id;
  const all = passes(dir, pr);
  const errors = [];
  if (all.length < required) errors.push(`polish: ${all.length} of ${required} passes done: \`grd polish prompt\``);
  for (const p of all) for (const x of p.problems) errors.push(`polish pass ${p.n}: ${x}`);
  const lastPass = all.at(-1);
  if (all.length >= required && lastPass?.findings && !lastPass.problems.length && !lastPass.findings.none) {
    const accepted = lastPass.triage.filter((t) => t.action === 'accept').length;
    if (accepted) errors.push(`polish pass ${lastPass.n} accepted ${accepted} finding(s): fix them and run another pass so the judge sees the fixes`);
  }
  const finalDir = path.join(polishDir(dir, pr), 'final');
  const final = readShots(finalDir);
  if (!final) errors.push('polish: no final screens after the last pass: `grd shots --final`');
  else {
    for (const x of shotsIntegrity(finalDir, final)) errors.push(`final screens: ${x}`);
    if (final.dirty) errors.push('final screens were taken with uncommitted changes: commit, then `grd shots --final` again');
    const stale = staleReason(root, final.sha);
    if (stale) errors.push(`final screens are stale: ${stale}`);
    if (final.counts.errors) errors.push(`final screens have ${final.counts.errors} error(s): fix them, see ${path.join(finalDir, 'report.json')}`);
    if (!final.counts.screens) errors.push('final screens: no screenshots were taken');
    if (JSON.stringify(final.targets) !== JSON.stringify(prPlan.ui)) errors.push(`final screens cover ${JSON.stringify(final.targets)}, but the plan's UI line is ${JSON.stringify(prPlan.ui)}: run \`grd shots --final\` again`);
    const want = sizes.map((s) => `${s.width}x${s.height}`).join(',');
    const got = (final.sizes || []).map((s) => `${s.width}x${s.height}`).join(',');
    if (want !== got) errors.push(`final screens were taken at ${got}, but ui.sizes is ${want}: run \`grd shots --final\` again`);
  }
  return { passes: all, final, finalDir, errors };
}
