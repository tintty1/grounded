// The gate: refuse a PR whose claims have no evidence behind them, then write the PR body from the saved files.
import fs from 'node:fs';
import path from 'node:path';
import { checkProblem, configuredChecks, optedOut, readCheck } from './check.mjs';
import { dueGuesses, marker, readDecisions } from './decide.mjs';
import { depsState } from './deps.mjs';
import { addedTestFiles, creditNote, proofSeenRed, readEvidence, readRedFirst, readRedFirstSkip, redFirstStale, redFirstUncovered } from './evidence.mjs';
import { blast } from './insight.mjs';
import { listInvestigations, minutesOpen } from './investigate.mjs';
import { checkPlan, needsPreMortem, planOpts, prAsks, prFromPlan, readPlan } from './plan.mjs';
import { lintProse } from './lint.mjs';
import { libraryRecipe, verifyState, verifySummary } from './verify.mjs';
import { polishState } from './polish.mjs';
import { planReviewProblem, reviewersLabel, reviewOptions, reviewState, sameModelWarning, scopeProblem } from './review.mjs';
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
  const asks = prAsks(plan, pr);
  return { state, plan, pr, asks, base: cur.base, branch: cur.branch, light: !!state.light };
}

export const LIGHT_NOTE = 'Light mode: no plan pre-mortem and no polish passes. Red-first, proofs, checks, one review round and final screens still apply.';

export function evaluate(root, dir) {
  const config = readConfig(root);
  const errors = [];
  const warnings = [];
  const ctx = prContext(root, dir);
  const { plan, pr, asks, base, light, state } = ctx;

  for (const e of checkPlan(plan, planOpts(state))) errors.push(`plan: ${e}`);
  if (needsPreMortem(state)) {
    const p = planReviewProblem(dir, config);
    if (p) errors.push(p);
    const grew = scopeProblem(dir, state);
    if (grew) errors.push(grew);
  }
  if (isDirty(root)) errors.push('the working tree has uncommitted changes: commit them, then run the proofs again');

  // A library's proofs may load its built artifact: each must have run on an artifact grd built at its commit.
  const library = !!libraryRecipe(root);
  const evidence = asks.map((a) => {
    const rec = readEvidence(dir, pr.id, a.id);
    let problem = null;
    if (!rec) problem = 'no evidence: run `grd evidence ' + a.id + '`';
    else if (rec.exit !== 0) problem = `the proof failed (exit ${rec.exit}), see ${rec.log}`;
    else if (rec.dirty) problem = rec.wrote?.length ? `the proof writes files that git sees (${rec.wrote.join(', ')}): gitignore them, commit, then run it again` : 'the proof ran on uncommitted code: commit, then run it again';
    else if (rec.cmd !== a.proof) problem = `the proof ran \`${rec.cmd}\`, but the plan says \`${a.proof}\``;
    else if (library && rec.built !== rec.sha) problem = `the proof ran on an artifact not built at ${short(rec.sha)}: \`grd prove\` builds it first, then runs every proof`;
    else {
      const stale = staleReason(root, rec.sha);
      if (stale) problem = `stale: ${stale}`;
    }
    if (problem) errors.push(`${a.id}: ${problem}`);
    return { ask: a, rec, problem };
  });

  const red = readRedFirst(dir, pr.id);
  const goodRed = red.filter((r) => r.ok && !redFirstStale(root, r));
  const skip = goodRed.length ? null : readRedFirstSkip(dir, pr.id);
  if (config.redfirst.required && skip) {
    // Skipped: fine while the PR adds no test. A test added since the skip must be shown red like any other.
    const added = addedTestFiles(root, base);
    if (added.length) errors.push(`red-first was skipped (${skip.why}), but the PR adds test files: ${added.join(', ')}. Show them red: \`grd redfirst --expect "<message>" -- <test command>\``);
  } else if (config.redfirst.required && !goodRed.length) {
    const last = red.at(-1);
    if (!last) errors.push('red-first: no run. Show the new tests fail on the base for the right reason: `grd redfirst --expect "<message>" -- <test command>`. A PR with no new behavior to pin (a refactor, config, docs): `grd redfirst skip --why "..."`');
    else if (!last.ok) errors.push(`red-first: the last run did not pass (base exit ${last.baseExit}, message matched: ${last.baseMatched}, head exit ${last.headExit})`);
    else errors.push(`red-first: stale (${redFirstStale(root, last)}): run it again`);
  } else if (config.redfirst.required) {
    // Tests added or edited after the run were never shown red.
    const missed = redFirstUncovered(root, base, goodRed.at(-1));
    if (missed.length) errors.push(`red-first: these test files changed since the last run and were never shown red: ${missed.join(', ')}. Run \`grd redfirst\` again (it picks up every changed test file)`);
  }

  // Seen failing once: a hands-off run refuses a proof or Verify nobody saw fail; a run with the owner warns.
  const yolo = !!state.yolo;
  const notRedProofs = asks.filter((a) => a.proof && !proofSeenRed(dir, pr.id, a)).map((a) => a.id);
  if (notRedProofs.length) (yolo ? errors : warnings).push(`proofs never seen failing: ${notRedProofs.join(', ')}. \`grd evidence <An> --red\` runs each on the base with the PR's tests and must fail (a red-first run of the same command counts too)`);
  const verify = verifyState(root, dir, pr, asks, { strict: planOpts(state).strict });
  errors.push(...verify.errors);
  warnings.push(...verify.warnings);
  if (verify.notRed.length) (yolo ? errors : warnings).push(`Verify never seen failing: ${verify.notRed.join(', ')}. Switch the feature off (flag off, base branch running) and \`grd verify red <An> --why "<how>"\``);
  if (verify.pending.length) warnings.push(`waiting on the owner's check: ${verify.pending.map((p) => `${p.ask} (${p.steps})`).join('; ')}. The PR body says so until \`grd verify manual <An> --done "<what you saw>"\``);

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

  const review = reviewState(root, dir, pr.id, reviewOptions(config, { light }));
  if (!review.rounds.length) errors.push('review: no round yet. An independent reviewer must look: `grd review prompt`');
  else {
    for (const p of review.problems) errors.push(`review ${p}`);
    if (!review.problems.length && review.blocker) errors.push(`review: ${review.blocker}`);
  }
  if (review.unreviewed) warnings.push(`review: ${review.unreviewed}`);
  const planReview = needsPreMortem(state) ? reviewState(null, dir, 'plan', reviewOptions(config, { plan: true })) : null;
  if (config.review.sameModelOk) warnings.push(`reviews by the builder's own model are allowed (review.sameModelOk: ${config.review.sameModelOk})`);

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
    if (polish.unjudged) warnings.push(polish.unjudged);
    if (polish.final?.counts.warnings) warnings.push(`final screens have ${polish.final.counts.warnings} warning(s)`);
    for (const p of polish.passes) {
      const w = sameModelWarning(p.judge, config.builder.model);
      if (w) warnings.push(`polish pass ${p.n}: ${w}`);
    }
  }

  const reach = blast(root, { base, planned: pr.files });
  if (reach.unplanned.length) warnings.push(`files outside the plan for ${pr.id}: ${reach.unplanned.join(', ')}`);

  return { ...ctx, config, errors, warnings, evidence, red: goodRed.at(-1) || red.at(-1), skip, invs, decisions, review, planReview, check, deps, scan, reach, polish, verify };
}

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|');
const firstSentence = (s) => (String(s || '').match(/^[\s\S]*?[.!?](\s|$)/)?.[0] || String(s || '')).trim();
const list = (items, n) => (items.length > n ? `${items.slice(0, n).join(', ')} and ${items.length - n} more` : items.join(', '));

// The PR body: a one-minute briefing of at most 40 lines. Tables, logs and deferred findings go in the evidence file,
// posted as a PR comment and linked from here.
export function prBody(ev, evidenceName) {
  const { plan, pr, asks, light, evidence, red, skip, decisions, review, planReview, check, deps, scan, reach, polish, config, verify, state } = ev;
  const out = [];
  out.push(`## ${pr.title}`, '', `Part of **${plan.title}** (${pr.id} of ${plan.prs.length}). ${firstSentence(plan.sections.Goal)}${pr.note ? ` Note: ${pr.note}` : ''}`);
  if (light) out.push('', `**${LIGHT_NOTE}**`);
  if (state?.fix) out.push('', '**A bug fix: one PR whose proof is the reproduction, no plan pre-mortem.**');
  if (state?.yolo?.go) out.push('', `**Built hands-off after the owner's go at ${state.yolo.go.ts}: decisions were made by the plan's Decision policy, and the guesses below wait for the owner.**`);
  if (pr.api) out.push('', `Contract changes declared in the plan: ${pr.api}`);

  out.push('', '## Verification', '');
  const failed = evidence.filter((e) => e.problem);
  const shas = [...new Set(evidence.filter((e) => !e.problem).map((e) => short(e.rec.sha)))];
  // A proof this PR replaced is named on the same line: the body stays within 40 lines.
  const replaced = (asks || []).filter((a) => a.planProof);
  const byOwn = replaced.length ? ` (${replaced.map((a) => `${a.id} by this PR's own proof \`${a.proof}\` instead of the ask's \`${a.planProof}\``).join('; ')})` : '';
  // An ask credited from another item's run of the same command says so, on the same line.
  const credits = evidence.filter((e) => e.rec?.credited).map((e) => `${e.ask.id} credited from ${e.rec.credited}'s run of the same command`);
  const credited = credits.length ? ` (${credits.join('; ')})` : '';
  out.push((failed.length ? `- Asks: ${evidence.length - failed.length} of ${evidence.length} proven; NOT PROVEN: ${failed.map((e) => e.ask.id).join(', ')}` : `- Asks: ${evidence.map((e) => e.ask.id).join(', ')} proven at ${shas.join(', ')}`) + byOwn + credited);
  if (red?.ok && red.stub) out.push(`- Red first: \`${red.cmd}\` failed on the base with the skeleton ${short(red.stub)} and printed \`${red.expect}\`; it passes at ${short(red.sha)}`);
  else if (red?.ok) out.push(`- Red first: \`${red.cmd}\` failed on the base with \`${red.expect}\` and passes at ${short(red.sha)}`);
  else if (skip) out.push(`- Red first: skipped, no new test (${skip.why})`);
  if (verify?.verified.length) out.push(`- Verified on the real surface: ${verifySummary(verify)}`);
  if (verify?.pending.length) out.push(`- NOT VERIFIED YET, waiting on the owner's check: ${verify.pending.map((p) => `${p.ask} (${p.steps})`).join('; ')}`);
  if (check.configured.length && check.rec) out.push(`- Checks: ${check.rec.results.map((r) => `${r.kind} ${r.exit === 0 ? 'pass' : 'FAIL'}${r.credited ? ` (credited from ${r.credited}'s run)` : ''}`).join(', ')} at ${short(check.rec.sha)}`);
  else out.push(`- Checks: none configured (${check.none || 'no reason given'})`);
  out.push(`- Secret scan: ${scan.hits.length ? `${scan.hits.length} hit(s), each marked as not a secret` : 'no hits'}`);
  if (deps.deps.length) {
    const unverified = deps.deps.filter((d) => d.status !== 'found').map((d) => d.key);
    out.push(`- New dependencies: ${deps.deps.length}${unverified.length ? `, not verified on their registry: ${list(unverified, 3)}` : ', all found on their registry'}`);
  }
  if (polish?.final) out.push(`- Screens: ${polish.passes.length ? `${polish.passes.length} polish pass(es) judged by a second model, then ` : ''}final ${polish.final.counts.errors} errors, ${polish.final.counts.warnings} warnings at ${polish.final.sizes.map((s) => `${s.width}x${s.height}`).join(', ')}`);

  const guesses = decisions.filter((d) => (!d.pr || d.pr === pr.id) && d.confidence === 'guess');
  if (guesses.length) {
    out.push('', '## Guesses for reviewers', '', 'If you know the answer to one of these, please say so.', '');
    for (const d of guesses.slice(0, 6)) out.push(`- ${d.id}: ${d.decision} (${d.reverse} to undo${d.tripwire ? `; tripwire: ${d.tripwire}` : ''})`);
    if (guesses.length > 6) out.push(`- ${guesses.length - 6} more in the evidence`);
  }

  const c = review.count;
  out.push('', '## Review', '');
  out.push(
    `${review.rounds.length} round(s) by ${[...new Set(review.rounds.map((r) => reviewersLabel(r.reviewers)))].join('; ')}: ${c.flagged} flagged, ${c.accept} fixed, ${c.reject} rejected with evidence, ${c.defer + c.auto} deferred. Stopped because ${review.ending}.` +
      (review.unreviewed ? ` Not re-reviewed: ${review.unreviewed}.` : '') +
      (config.review.sameModelOk ? ` Reviewed by the builder's own model: ${config.review.sameModelOk}.` : ''),
  );
  if (planReview) out.push(`Plan pre-mortem: ${planReview.rounds.length} round(s), ${planReview.count.accept} changed the plan (${[...new Set(planReview.rounds.map((r) => reviewersLabel(r.reviewers)))].join('; ')}).`);

  if (reach.unplanned.length) out.push('', `Changed outside the plan: ${list(reach.unplanned.map((f) => `\`${f}\``), 5)}.`);
  out.push('', `Evidence, decisions, deferred findings and logs: ${evidenceName} (posted as a PR comment).`);
  return out.join('\n');
}

// Everything the body leaves out, for the PR comment.
export function evidenceBody(ev) {
  const { pr, evidence, red, skip, invs, decisions, review, planReview, check, deps, scan, reach, polish } = ev;
  const out = [];
  out.push(`## Evidence for ${pr.id}: ${pr.title}`, '');
  out.push('### Asks and proofs', '', '| Ask | What must hold | Proof | Result |', '|---|---|---|---|');
  const creditedFrom = (rec) => (rec?.credited ? `, ${creditNote(rec.credited)}` : '');
  for (const e of evidence) out.push(`| ${e.ask.id} | ${cell(e.ask.spec)} | \`${cell(e.ask.proof)}\` | ${e.problem ? `NOT PROVEN: ${cell(e.problem)}` : `pass at ${short(e.rec.sha)}${creditedFrom(e.rec)}`} |`);
  out.push('');
  if (red?.ok)
    out.push(
      '### Red first', '', `\`${red.cmd}\` failed on the base (${short(red.base)}) with "${red.expect}", and passes at ${short(red.sha)}.`, `New tests: ${red.tests.join(', ')}`,
      ...(red.stub ? [`Skeleton at the base: ${short(red.stub)} (${red.stubFiles.join(', ')})`] : []), '',
    );
  else if (skip) out.push('### Red first', '', `Skipped: the PR adds no test. Reason: ${skip.why}`, '');

  out.push('### Checks', '');
  if (check.configured.length && check.rec) {
    out.push('| Check | Command | Result |', '|---|---|---|');
    for (const r of check.rec.results) out.push(`| ${r.kind} | \`${cell(r.cmd)}\` | ${r.exit === 0 ? 'pass' : `FAIL (exit ${r.exit})`} at ${short(check.rec.sha)}${creditedFrom(r)} |`);
  } else out.push(`No check commands are configured for this repo. Opted out with \`check.none\`: ${check.none || 'no reason given'}.`);
  out.push('', `Secret scan of the diff: ${scan.hits.length ? `${scan.hits.length} hit(s), all marked as not secrets by the author` : 'no hits'}.`);
  for (const h of scan.marked) out.push(`- \`${h.file}\` ${h.kind}: ${h.why}`);
  out.push('');

  if (deps.deps.length) {
    out.push('### New dependencies', '', '| Dependency | Manifest | Registry check |', '|---|---|---|');
    for (const d of deps.deps) out.push(`| ${cell(d.key)} | \`${cell(d.manifest)}\` | ${d.status === 'found' ? `found (${cell(d.detail)})` : `NOT VERIFIED (${cell(d.detail || 'not checked')}); author says: ${cell(d.ack)}`} |`);
    out.push('');
  }

  const own = decisions.filter((d) => !d.pr || d.pr === pr.id);
  if (own.length) {
    const order = { guess: 0, inferred: 1, measured: 2 };
    own.sort((a, b) => order[a.confidence] - order[b.confidence]);
    out.push('### Decisions under uncertainty', '', '| ID | Decision | Why | Confidence | Undo | Tripwire |', '|---|---|---|---|---|---|');
    for (const d of own) out.push(`| ${d.id} | ${cell(d.decision)} | ${cell(d.why)} | ${d.confidence} | ${d.reverse} | ${cell(d.tripwire)} |`);
    out.push('');
  }

  const ownInvs = invs.filter((i) => !i.pr || i.pr === pr.id);
  if (ownInvs.length) {
    out.push('### What was investigated', '');
    for (const i of ownInvs) out.push(`- **${i.id}** ${i.question} → ${i.answer || 'open'}${i.changedChoice ? ` (changed the choice: ${i.changedChoice})` : ''}`);
    out.push('');
  }

  const c = review.count;
  out.push('### Independent review', '', `${review.rounds.length} round(s): ${c.flagged} flagged, ${c.accept} fixed, ${c.reject} rejected with evidence, ${c.defer} deferred, ${c.auto} below the ${review.stopAt} bar. Stopped because ${review.ending}.`);
  out.push(`Reviewed by: ${review.rounds.map((r) => `round ${r.n} (${r.kind}) ${reviewersLabel(r.reviewers)}`).join('; ')}.`);
  if (planReview) {
    const pc = planReview.count;
    out.push(`Plan pre-mortem: ${planReview.rounds.length} round(s), ${pc.flagged} flagged, ${pc.accept} changed the plan, ${pc.reject} rejected, ${pc.defer} deferred (${planReview.rounds.map((r) => reviewersLabel(r.reviewers)).join('; ')}).`);
  }
  out.push('');
  if (review.followups.length) {
    out.push('### Follow-ups (deferred findings)', '');
    for (const d of review.followups) out.push(`- round ${d.n} ${d.id} [${d.severity}]: ${d.title} (${d.reason})`);
    out.push('');
  }

  if (polish?.final) {
    out.push('### Screens', '');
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
    out.push('### Blast radius', '');
    if (reach.unplanned.length) out.push(`Changed outside the plan: ${reach.unplanned.map((f) => `\`${f}\``).join(', ')}`);
    if (reach.partners.length) out.push(`Often changed together with these files, but untouched: ${reach.partners.slice(0, 8).map((p) => `\`${p.file}\` (with \`${p.with}\`, ${p.together}x)`).join(', ')}`);
    out.push('');
  }
  return out.join('\n');
}

export function finish(root, dir) {
  const ev = evaluate(root, dir);
  if (ev.errors.length) return { ok: false, ...ev };
  // The body is the reviewer's first read: words unslop cuts are fixed where they came from, the plan or a decision row.
  const hits = lintProse(prBody(ev, 'evidence'));
  if (hits.length)
    return { ok: false, ...ev, errors: hits.map((h) => `PR body line ${h.line} has ${h.term}: "${h.text.slice(0, 120)}". Reword it in the plan or the decision row it comes from`) };
  const evidenceFile = path.join(dir, `pr-evidence-${ev.pr.id}.md`);
  const evidence = evidenceBody(ev);
  fs.writeFileSync(evidenceFile, evidence + '\n');
  const body = prBody(ev, `\`${path.basename(evidenceFile)}\``);
  const file = path.join(dir, `pr-body-${ev.pr.id}.md`);
  fs.writeFileSync(file, body + '\n');
  return { ok: true, body, file, evidence, evidenceFile, ...ev };
}
