// The gate: refuse a PR whose claims have no evidence behind them, then write the PR body from the saved files.
import fs from 'node:fs';
import path from 'node:path';
import { checkProblem, configuredChecks, optedOut, readCheck } from './check.mjs';
import { dueGuesses, marker, readDecisions } from './decide.mjs';
import { depsState } from './deps.mjs';
import { readEvidence, readRedFirst, redFirstStale, redFirstUncovered } from './evidence.mjs';
import { blast } from './insight.mjs';
import { listInvestigations, minutesOpen } from './investigate.mjs';
import { checkPlan, prFromPlan, readPlan } from './plan.mjs';
import { polishState } from './polish.mjs';
import { planReviewProblem, reviewerLabel, reviewState, sameModelWarning } from './review.mjs';
import { scanState } from './scan.mjs';
import { parseSizes } from './shots.mjs';
import { currentBranch, currentPr, fail, git, isDirty, readConfig, readState, short, staleReason } from './util.mjs';

// The PR this branch works on: each branch, or worktree, carries its own.
export function prContext(root, dir) {
  const state = readState(dir);
  const cur = currentPr(root, state);
  if (!cur) fail(`no PR started on this branch (${currentBranch(root)}): run \`grd pr start PR1\``);
  const plan = readPlan(dir);
  const pr = prFromPlan(plan, cur.pr);
  const asks = pr.asks.map((id) => plan.asks.find((a) => a.id === id)).filter(Boolean);
  return { state, plan, pr, asks, base: cur.base, branch: cur.branch, light: !!state.light };
}

export const LIGHT_NOTE = 'Light mode: no plan pre-mortem and no polish passes. Red-first, proofs, checks, one review round and final screens still apply.';

export function evaluate(root, dir) {
  const config = readConfig(root);
  const errors = [];
  const warnings = [];
  const ctx = prContext(root, dir);
  const { plan, pr, asks, base, light } = ctx;
  const maxRounds = light ? 1 : config.review.rounds;

  for (const e of checkPlan(plan)) errors.push(`plan: ${e}`);
  if (!light) {
    const p = planReviewProblem(dir, config.review.rounds, config.review.stopAt);
    if (p) errors.push(p);
  }
  if (isDirty(root)) errors.push('the working tree has uncommitted changes: commit them, then run the proofs again');

  const evidence = asks.map((a) => {
    const rec = readEvidence(dir, pr.id, a.id);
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
  } else if (config.redfirst.required) {
    // Tests added or edited after the run were never shown red.
    const missed = redFirstUncovered(root, base, goodRed.at(-1));
    if (missed.length) errors.push(`red-first: these test files changed since the last run and were never shown red: ${missed.join(', ')}. Run \`grd redfirst\` again (it picks up every changed test file)`);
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

  const review = reviewState(root, dir, pr.id, maxRounds, config.review.stopAt);
  if (!review.rounds.length) errors.push('review: no round yet. An independent reviewer must look: `grd review prompt`');
  else {
    for (const p of review.problems) errors.push(`review ${p}`);
    if (!review.problems.length && review.blocker) errors.push(`review: ${review.blocker}`);
  }
  const planReview = light ? null : reviewState(null, dir, 'plan', config.review.rounds, config.review.stopAt);
  for (const [label, list] of [['plan review', planReview?.rounds || []], ['review', review.rounds]]) {
    for (const r of list) {
      const w = sameModelWarning(r.reviewer, config.builder.model);
      if (w) warnings.push(`${label} round ${r.n}: ${w}`);
    }
  }

  const check = { problem: checkProblem(root, dir, pr.id, config), rec: readCheck(dir, pr.id), configured: configuredChecks(config), none: optedOut(config) };
  if (check.problem) errors.push(`check: ${check.problem}`);

  const deps = depsState(root, dir, pr.id, base);
  for (const p of deps.problems) errors.push(`deps: ${p}`);

  const scan = scanState(root, dir, base);
  for (const h of scan.open) errors.push(`secret in the diff: ${h.file}${h.line ? `:${h.line}` : ''} ${h.kind} (${h.text}). Remove it and rewrite the commit, or if it is not a secret: \`grd scan allow ${h.id} --why "<why>"\``);

  let polish = null;
  if (pr.ui.length) {
    polish = polishState(root, dir, pr, light ? 0 : config.polish.passes, parseSizes(config.ui.sizes));
    errors.push(...polish.errors);
    if (polish.final?.counts.warnings) warnings.push(`final screens have ${polish.final.counts.warnings} warning(s)`);
    for (const p of polish.passes) {
      const w = sameModelWarning(p.judge, config.builder.model);
      if (w) warnings.push(`polish pass ${p.n}: ${w}`);
    }
  }

  const reach = blast(root, { base, planned: pr.files });
  if (reach.unplanned.length) warnings.push(`files outside the plan for ${pr.id}: ${reach.unplanned.join(', ')}`);

  return { ...ctx, errors, warnings, evidence, red: goodRed.at(-1) || red.at(-1), invs, decisions, review, planReview, check, deps, scan, reach, polish };
}

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|');

export function prBody(ev) {
  const { plan, pr, light, evidence, red, invs, decisions, review, planReview, check, deps, scan, reach, polish } = ev;
  const out = [];
  out.push(`## ${pr.title}`, '', `Part of **${plan.title}** (${pr.id} of ${plan.prs.length}).`, '', plan.sections.Goal, '');
  if (light) out.push(`**${LIGHT_NOTE}**`, '');
  if (pr.api) out.push(`Contract changes declared in the plan: ${pr.api}`, '');

  out.push('## Asks and evidence', '', '| Ask | What must hold | Proof | Result |', '|---|---|---|---|');
  for (const e of evidence) out.push(`| ${e.ask.id} | ${cell(e.ask.spec)} | \`${cell(e.ask.proof)}\` | ${e.problem ? `NOT PROVEN: ${cell(e.problem)}` : `pass at ${short(e.rec.sha)}`} |`);
  out.push('');

  if (red) {
    out.push('## Red first', '', `\`${red.cmd}\` failed on the base (${short(red.base)}) with "${red.expect}", and passes at ${short(red.sha)}.`, `New tests: ${red.tests.join(', ')}`, '');
  }

  out.push('## Checks', '');
  if (check.configured.length && check.rec) {
    out.push('| Check | Command | Result |', '|---|---|---|');
    for (const r of check.rec.results) out.push(`| ${r.kind} | \`${cell(r.cmd)}\` | ${r.exit === 0 ? 'pass' : `FAIL (exit ${r.exit})`} at ${short(check.rec.sha)} |`);
  } else out.push(`No check commands are configured for this repo. Opted out with \`check.none\`: ${check.none || 'no reason given'}.`);
  out.push('');
  out.push(`Secret scan of the diff: ${scan.hits.length ? `${scan.hits.length} hit(s), all marked as not secrets by the author` : 'no hits'}.`);
  for (const h of scan.marked) out.push(`- \`${h.file}\` ${h.kind}: ${h.why}`);
  out.push('');

  if (deps.deps.length) {
    out.push('## New dependencies', '', '| Dependency | Manifest | Registry check |', '|---|---|---|');
    for (const d of deps.deps) out.push(`| ${cell(d.key)} | \`${cell(d.manifest)}\` | ${d.status === 'found' ? `found (${cell(d.detail)})` : `NOT VERIFIED (${cell(d.detail || 'not checked')}); author says: ${cell(d.ack)}`} |`);
    out.push('');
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
  out.push('## Independent review', '', `${review.rounds.length} round(s): ${c.flagged} flagged, ${c.accept} fixed, ${c.reject} rejected with evidence, ${c.defer} deferred. Last round: ${review.clean ? 'no findings' : review.belowBar ? `only findings below the ${review.stopAt} bar, each deferred or rejected` : 'still had findings at the round limit'}.`);
  out.push(`Reviewed by: ${review.rounds.map((r) => `round ${r.n} ${reviewerLabel(r.reviewer)}`).join('; ')}.`);
  if (planReview) {
    const pc = planReview.count;
    out.push(`Plan pre-mortem: ${planReview.rounds.length} round(s), ${pc.flagged} flagged, ${pc.accept} changed the plan, ${pc.reject} rejected, ${pc.defer} deferred (${planReview.rounds.map((r) => reviewerLabel(r.reviewer)).join('; ')}).`);
  }
  out.push('');
  const deferred = review.rounds.flatMap((r) => r.triage.filter((t) => t.action === 'defer').map((t) => ({ ...t, title: r.findings.items.find((f) => f.id === t.id)?.title, n: r.n })));
  if (deferred.length) {
    out.push('Deferred:');
    for (const d of deferred) out.push(`- round ${d.n} ${d.id}: ${d.title} (${d.reason})`);
    out.push('');
  }

  if (polish?.final) {
    out.push('## Screens', '');
    const counts = polish.passes.map((p) => (p.shots ? `${p.shots.counts.errors}/${p.shots.counts.warnings}` : '?'));
    out.push(
      polish.passes.length
        ? `${polish.passes.length} polish pass(es) judged by a second model. Errors/warnings per pass: ${counts.join(' → ')} → final ${polish.final.counts.errors}/${polish.final.counts.warnings}.`
        : `No polish passes (light mode). Final screens: ${polish.final.counts.errors} errors, ${polish.final.counts.warnings} warnings.`,
    );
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
