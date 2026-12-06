// The gate: refuse a PR whose claims have no evidence behind them, then write the PR body from the saved files.
import fs from 'node:fs';
import path from 'node:path';
import { dueGuesses, marker, readDecisions } from './decide.mjs';
import { readEvidence, readRedFirst, redFirstStale } from './evidence.mjs';
import { blast } from './insight.mjs';
import { listInvestigations, minutesOpen } from './investigate.mjs';
import { checkPlan, prFromPlan, readPlan } from './plan.mjs';
import { polishState } from './polish.mjs';
import { reviewState } from './review.mjs';
import { parseSizes } from './shots.mjs';
import { fail, git, isDirty, readConfig, readState, short, staleReason } from './util.mjs';

export function prContext(root, dir) {
  const state = readState(dir);
  if (!state.pr) fail('no PR started: run `grd pr start PR1`');
  const plan = readPlan(dir);
  const pr = prFromPlan(plan, state.pr);
  const asks = pr.asks.map((id) => plan.asks.find((a) => a.id === id)).filter(Boolean);
  return { state, plan, pr, asks, base: state.base };
}

export function evaluate(root, dir) {
  const config = readConfig(root);
  const errors = [];
  const warnings = [];
  const ctx = prContext(root, dir);
  const { plan, pr, asks, base } = ctx;

  for (const e of checkPlan(plan)) errors.push(`plan: ${e}`);
  if (isDirty(root)) errors.push('the working tree has uncommitted changes: commit them, then run the proofs again');

  const evidence = asks.map((a) => {
    const rec = readEvidence(dir, a.id);
    let problem = null;
    if (!rec) problem = 'no evidence: run `grd evidence ' + a.id + '`';
    else if (rec.exit !== 0) problem = `the proof failed (exit ${rec.exit}), see ${rec.log}`;
    else if (rec.dirty) problem = rec.wrote?.length ? `the proof writes files that git sees (${rec.wrote.join(', ')}): gitignore them, commit, then run it again` : 'the proof ran on uncommitted code: commit, then run it again';
    else if (rec.cmd !== a.proof) problem = `the proof ran \`${rec.cmd}\`, but the plan says \`${a.proof}\``;
    else {
      const stale = staleReason(root, rec.sha);
      if (stale) problem = `stale: ${stale}`;
    }
    if (problem) errors.push(`${a.id}: ${problem}`);
    return { ask: a, rec, problem };
  });

  const red = readRedFirst(dir, pr.id);
  const goodRed = red.filter((r) => r.ok && !redFirstStale(root, r));
  if (config.redfirst.required && !goodRed.length) {
    const last = red.at(-1);
    if (!last) errors.push('red-first: no run. Show the new tests fail on the base for the right reason: `grd redfirst --expect "<message>" -- <test command>`');
    else if (!last.ok) errors.push(`red-first: the last run did not pass (base exit ${last.baseExit}, message matched: ${last.baseMatched}, head exit ${last.headExit})`);
    else errors.push(`red-first: stale (${redFirstStale(root, last)}): run it again`);
  }

  const invs = listInvestigations(dir);
  for (const i of invs.filter((x) => !x.closed)) errors.push(`${i.id} is still open (${minutesOpen(i)} of ${i.timebox} min): close it with \`grd investigate close ${i.id}\` or \`grd investigate drop ${i.id}\``);

  const decisions = readDecisions(dir);
  for (const d of decisions) {
    if (d.confidence !== 'guess' || d.reverse !== 'costly' || d.result) continue;
    if (!d.tripwire) errors.push(`${d.id}: a costly guess with no tripwire`);
    else if ((!d.pr || d.pr === pr.id) && git(root, ['grep', '-q', '-F', marker(dir, d.id), 'HEAD', '--'], { allowFail: true }) === null)
      errors.push(`${d.id}: the tripwire is not in the code: put "${marker(dir, d.id)}" in the log line, metric or assert that fires when the guess is wrong, and commit`);
  }
  const due = dueGuesses(decisions, config.guessReviewDays);
  if (due.length) warnings.push(`${due.length} older guess(es) are due a grade: ${due.map((d) => d.id).join(', ')} (\`grd decide result <id> right|wrong\`)`);

  const review = reviewState(root, dir, pr.id, config.review.rounds);
  if (!review.rounds.length) errors.push('review: no round yet. An independent reviewer must look: `grd review prompt`');
  else {
    for (const p of review.problems) errors.push(`review ${p}`);
    if (!review.problems.length && review.blocker) errors.push(`review: ${review.blocker}`);
  }

  let polish = null;
  if (pr.ui.length) {
    polish = polishState(root, dir, pr, config.polish.passes, parseSizes(config.ui.sizes));
    errors.push(...polish.errors);
    if (polish.final?.counts.warnings) warnings.push(`final screens have ${polish.final.counts.warnings} warning(s)`);
  }

  const reach = blast(root, { base, planned: pr.files });
  if (reach.unplanned.length) warnings.push(`files outside the plan for ${pr.id}: ${reach.unplanned.join(', ')}`);

  return { ...ctx, errors, warnings, evidence, red: goodRed.at(-1) || red.at(-1), invs, decisions, review, reach, polish };
}

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|');

export function prBody(ev) {
  const { plan, pr, evidence, red, invs, decisions, review, reach, polish } = ev;
  const out = [];
  out.push(`## ${pr.title}`, '', `Part of **${plan.title}** (${pr.id} of ${plan.prs.length}).`, '', plan.sections.Goal, '');

  out.push('## Asks and evidence', '', '| Ask | What must hold | Proof | Result |', '|---|---|---|---|');
  for (const e of evidence) out.push(`| ${e.ask.id} | ${cell(e.ask.spec)} | \`${cell(e.ask.proof)}\` | ${e.problem ? `NOT PROVEN: ${cell(e.problem)}` : `pass at ${short(e.rec.sha)}`} |`);
  out.push('');

  if (red) {
    out.push('## Red first', '', `\`${red.cmd}\` failed on the base (${short(red.base)}) with "${red.expect}", and passes at ${short(red.sha)}.`, `New tests: ${red.tests.join(', ')}`, '');
  }

  const own = decisions.filter((d) => !d.pr || d.pr === pr.id);
  if (own.length) {
    const order = { guess: 0, inferred: 1, measured: 2 };
    own.sort((a, b) => order[a.confidence] - order[b.confidence]);
    out.push('## Decisions under uncertainty', '', '**Reviewers: the guesses come first. If you know the answer, please say so.**', '', '| ID | Decision | Why | Confidence | Undo | Tripwire |', '|---|---|---|---|---|---|');
    for (const d of own) out.push(`| ${d.id} | ${cell(d.decision)} | ${cell(d.why)} | ${d.confidence} | ${d.reverse} | ${cell(d.tripwire)} |`);
    out.push('');
  }

  const ownInvs = invs.filter((i) => !i.pr || i.pr === pr.id);
  if (ownInvs.length) {
    out.push('## What was investigated', '');
    for (const i of ownInvs) out.push(`- **${i.id}** ${i.question} → ${i.answer || 'open'}${i.changedChoice ? ` (changed the choice: ${i.changedChoice})` : ''}`);
    out.push('');
  }

  const c = review.count;
  out.push('## Independent review', '', `${review.rounds.length} round(s): ${c.flagged} flagged, ${c.accept} fixed, ${c.reject} rejected with evidence, ${c.defer} deferred. Last round: ${review.clean ? 'no findings' : 'still had findings at the round limit'}.`, '');
  const deferred = review.rounds.flatMap((r) => r.triage.filter((t) => t.action === 'defer').map((t) => ({ ...t, title: r.findings.items.find((f) => f.id === t.id)?.title, n: r.n })));
  if (deferred.length) {
    out.push('Deferred:');
    for (const d of deferred) out.push(`- round ${d.n} ${d.id}: ${d.title} (${d.reason})`);
    out.push('');
  }

  if (polish?.final) {
    out.push('## Screens', '');
    const counts = polish.passes.map((p) => (p.shots ? `${p.shots.counts.errors}/${p.shots.counts.warnings}` : '?'));
    out.push(`${polish.passes.length} polish pass(es) judged by a second model. Errors/warnings per pass: ${counts.join(' → ')} → final ${polish.final.counts.errors}/${polish.final.counts.warnings}.`);
    out.push(`Final: ${polish.final.counts.screens} screens at ${polish.final.sizes.map((s) => `${s.width}x${s.height}`).join(', ')}, taken at ${short(polish.final.sha)}.`);
    const fixed = polish.passes.reduce((n, p) => n + p.triage.filter((t) => t.action === 'accept').length, 0);
    out.push(`Judge findings fixed: ${fixed}. Contact sheet (local): \`${path.join(polish.finalDir, 'contact-sheet.png')}\``, '');
  }

  if (reach.unplanned.length || reach.partners.length) {
    out.push('## Blast radius', '');
    if (reach.unplanned.length) out.push(`Changed outside the plan: ${reach.unplanned.map((f) => `\`${f}\``).join(', ')}`);
    if (reach.partners.length) out.push(`Often changed together with these files, but untouched: ${reach.partners.slice(0, 8).map((p) => `\`${p.file}\` (with \`${p.with}\`, ${p.together}x)`).join(', ')}`);
    out.push('');
  }
  return out.join('\n');
}

export function finish(root, dir) {
  const ev = evaluate(root, dir);
  if (ev.errors.length) return { ok: false, ...ev };
  const body = prBody(ev);
  const file = path.join(dir, `pr-body-${ev.pr.id}.md`);
  fs.writeFileSync(file, body + '\n');
  return { ok: true, body, file, ...ev };
}
