#!/usr/bin/env node
// grd: the command line half of the grounded workflow. Skills decide; grd measures, records and refuses.
import fs from 'node:fs';
import path from 'node:path';
import { checkProblem, configuredChecks, runChecks } from '../lib/check.mjs';
import { addDecision, calibration, dueGuesses, gradeDecision, marker, readDecisions } from '../lib/decide.mjs';
import { ackDep, depsState, verifyDeps } from '../lib/deps.mjs';
import { cachedRun, readEvidence, runEvidence, runKnockout, runRedFirst, saveRun, skipRedFirst } from '../lib/evidence.mjs';
import { evaluate, finish, prContext } from '../lib/finish.mjs';
import { blast, cochange } from '../lib/insight.mjs';
import { cardErrors, closeInvestigation, dropInvestigation, listInvestigations, minutesOpen, openInvestigation } from '../lib/investigate.mjs';
import { checkPlan, PLAN_TEMPLATE, planPath, prFromPlan, readPlan } from '../lib/plan.mjs';
import { buildPolishPrompt, passes as polishPasses, polishDir, polishState, recordJudge, runPolishJudge } from '../lib/polish.mjs';
import {
  buildReviewPrompt, notIndependent, planReviewProblem, recordReviewer, reviewersLabel, reviewerLabel, reviewOptions, reviewState, runReviewer,
  sameModelWarning, scopeGrowth, scopeProblem,
} from '../lib/review.mjs';
import { allowSecret, describeHit, scanState } from '../lib/scan.mjs';
import { installBrowsers, parseSizes, runShots, summarize } from '../lib/shots.mjs';
import {
  currentBranch, currentFeature, currentPr, defaultBaseRef, dirtyFiles, ensureExcluded, fail, gdDir, GdError, git, isDirty, joinCommand, limit, nowIso,
  parseArgs, readConfig, readState, repoRoot, setConfig, shAsync, short, staleReason, startedPrs, toRepoPath, writeState,
} from '../lib/util.mjs';

const HELP = `grd: plan, investigate, prove and review a feature in small PRs

Feature
  grd init <slug> [--title "..."] [--light]
                                       start a feature (or switch to it) and write the plan template.
                                       --light: one or two PRs, nothing costly to reverse: no plan pre-mortem,
                                       no polish passes, one review round
  grd plan check                        refuse a plan with no proofs, no riskiest unknown, uncovered asks
  grd plan path                         print the plan file path
  grd plan accept-scope --why "..."     the owner agreed to the asks and PRs added after the pre-mortem
  grd pr start <PRn> [--base <ref>]     work on one PR of the plan on this branch. Base: the branch of the PR its
                                       After: line names, else main/master. PRs with no After: line can be built
                                       at once, each in its own worktree. Refuses until the plan review is done, unless --light
  grd status                            where the feature and this branch's PR stand, PRs in flight, the next step

Understanding
  grd investigate open "<question>" [--timebox 30]
  grd investigate check <In>            is the card filled in (decision, options, experiment, prediction)
  grd investigate close <In> --answer "..." --changed yes|no [--decision "..."]
  grd investigate drop <In> --why "..."  stop early: no answer would change the choice
  grd investigate list
  grd cochange <file> [--top 15]        files that change in the same commits
  grd blast                             changed files vs the PR's planned files, and untouched partners
  grd knockout <file>:<from>[-<to>] [--replace "..."] -- <test command>

Decisions
  grd decide add "<decision>" --why "..." --confidence measured|inferred|guess --reverse cheap|costly [--tripwire "..."]
  grd decide result <Dn> right|wrong ["note"]
  grd decide list [--due]

Proof
  grd prove                             every proof of this PR and every check, once each, at HEAD: run it before finish,
                                       while the reviewer works. A command that passed at this commit is not run again
  grd evidence <An> [-- <command>]      run the ask's proof at HEAD (default: the plan's Proof)
  grd redfirst --expect "<msg>" [--tests a,b] -- <test command>
                                       new tests fail on the base with <msg>, pass on HEAD
  grd redfirst skip --why "..."         a PR with no new behavior to pin and no new test file (a refactor, config, docs)
  grd check                             run the repo's unit tests, lint and typecheck (check.*) at HEAD and record them
  grd deps                              new dependencies in the diff: look each one up on its registry
  grd deps ack <registry:name> --why "..."
                                       accept one the registry could not confirm (offline, private package)
  grd scan                              secret scan of the diff: key patterns, .env files
  grd scan allow <id> --why "..."       mark a hit as not a secret (a fixture, a public key)

Review
  grd review prompt [--plan] [--full]   write the reviewer's prompt for the next round (--plan: the pre-mortem).
                                       Round 1 is a full review; later rounds check the fixes in the changes since
                                       the last round. --full: a full review again
  grd review run [--plan]               pipe it to review.command (a full round: to every review.panel command at once)
                                       and save findings.md
  grd review record --model <id>[,<id>...] [--plan] [--round <n>]
                                       a subagent reviewed: findings.md is saved (a panel: findings-<model>.md each),
                                       record which model wrote it (--round: an earlier round held before reviewers were recorded)
  grd review status [--plan]            rounds, untriaged findings, done or not

Screens (only for a PR with a UI: line in the plan, or when you ask)
  grd browsers                          install Playwright and Chromium once, into the grounded folder
  grd shots [paths...] [--steps f.json] [--base-url u] [--sizes 375x812,...] [--name x | --final]
                                       screenshots at several sizes, measured checks, contact sheet
  grd polish prompt [--base-url u]      shoot the PR's screens and write the judge prompt for the next pass
  grd polish run                        pipe it to polish.command and save findings.md
  grd polish record --model <id>        a subagent judged: findings.md is saved, record which model wrote it
  grd polish status

Finish
  grd finish                            check every gate, then write the PR body from the saved files

Settings
  grd config get | grd config set <key> <value>
    review.command   a command that reads a prompt on stdin and prints the review (a different model)
    review.panel     a JSON list of such commands, run side by side for a full round, like '["codex exec -","claude -p --model x"]'
    review.rounds    default 3: rounds per PR, final except for a fix to a high finding
    review.planRounds  default 2: the pre-mortem and one check of its fixes
    review.stopAt    high|medium|low, default medium: findings below it need no triage and become follow-ups
    review.sameModelOk  "<why>": allow a round reviewed only by the builder's model (shown in the PR body)
    builder.model    the model writing the code; a round reviewed only by it does not count
    prove.jobs       how many commands grd prove runs at once, default 1
    redfirst.required  default true
    check.unit       the unit test command, like "npm test" or "pytest tests/unit" (not the full suite)
    check.lint       the lint command, optional
    check.typecheck  the typecheck command, optional
    check.none       "<why>" for a repo with no checks at all; shown in the PR body
    deps.timeoutMs   registry lookup timeout, default 8000
    ui.baseUrl       where the dev server answers, like http://localhost:3000
    ui.sizes         WIDTHxHEIGHT list; default phone, tablet, laptop, desktop
    ui.storageState  a Playwright storage file for logged-in pages
    polish.command   a judge that can open image files (a different model)
    polish.passes    default 2
`;

const print = (s = '') => process.stdout.write(s + '\n');

async function shoot(root, config, outDir, targets, flags, label) {
  let steps = null;
  let paths = targets;
  const stepsFile = flags.steps || targets.find((t) => t.startsWith('steps:'))?.slice(6);
  if (stepsFile) {
    // --steps is relative to where you stand; a steps: entry in the plan is relative to the repo root.
    const file = flags.steps ? path.resolve(flags.steps) : path.resolve(root, stepsFile);
    try {
      steps = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      fail(`cannot read steps from ${file}: ${e.message}`);
    }
    if (!Array.isArray(steps)) fail(`${file} must hold a JSON list of steps`);
    paths = null;
  }
  const storage = flags.storage || config.ui.storageState;
  return runShots(root, outDir, {
    baseUrl: flags['base-url'] || config.ui.baseUrl,
    paths,
    steps,
    sizes: parseSizes(flags.sizes || config.ui.sizes),
    storageState: storage ? (flags.storage ? path.resolve(storage) : path.resolve(root, storage)) : null,
    label,
    targets: flags.steps ? [`steps:${flags.steps}`] : targets,
  });
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return print(HELP);
  const root = repoRoot();
  const handler = COMMANDS[cmd];
  if (!handler) fail(`unknown command ${cmd}: run grd help`);
  return await handler(root, rest);
}

// A command with subcommands. With a default, `grd deps` means `grd deps run`.
const sub = (name, table, dflt) => async (root, argv) => {
  const [s, ...rest] = argv;
  if (dflt && (s === undefined || !(s in table))) return await table[dflt](root, argv);
  const h = table[s];
  if (!h) fail(`grd ${name} ${Object.keys(table).join('|')}`);
  return await h(root, rest);
};

function printRound(round, config, builder = config.builder.model) {
  print(`round ${round.n} (${reviewersLabel(round.reviewers)}): ${round.findings.none ? 'NO FINDINGS' : `${round.findings.items.length} finding(s)`}`);
  for (const f of round.findings.items) print(`  ${f.id} [${f.unproven ? `${f.rated}, counted as low: no Run: line` : f.severity}]${f.ask ? ` (${f.ask})` : ''} ${f.title}`);
  if (round.findings.items.length)
    print(`triage each one at or above ${config.review.stopAt} in ${path.join(round.dir, 'triage.md')} as \`F1 accept|reject|defer: reason\` (a reject needs \`evidence:\`). Below it, no line is needed: those become follow-ups`);
  const w = notIndependent(round.reviewers, builder);
  if (w) print(`${config.review.sameModelOk ? 'warning' : 'refused'}: ${w}`);
}

function printPass(p, builder) {
  print(`pass ${p.n} (${reviewerLabel(p.judge)}): ${p.findings.none ? 'NO FINDINGS' : `${p.findings.items.length} finding(s)`}`);
  for (const f of p.findings.items) print(`  ${f.id} [${f.severity}] ${f.title}`);
  if (p.findings.items.length) print(`triage every one in ${path.join(p.dir, 'triage.md')}`);
  const w = sameModelWarning(p.judge, builder);
  if (w) print(`warning: ${w}`);
}

const COMMANDS = {
  init(root, argv) {
    const a = parseArgs(argv, ['light']);
    const slug = a._[0];
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) fail('give a slug: lowercase words joined by hyphens, like invoice-export');
    ensureExcluded(root);
    const dir = path.join(gdDir(root), 'features', slug);
    const isNew = !fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true });
    if (isNew) {
      fs.writeFileSync(planPath(dir), PLAN_TEMPLATE(a.flags.title || slug));
      writeState(dir, { slug, created: nowIso(), light: !!a.flags.light });
    } else if (a.flags.light) writeState(dir, { ...readState(dir), light: true });
    fs.writeFileSync(path.join(gdDir(root), 'current'), slug + '\n');
    const light = readState(dir).light ? ' (light mode: no plan pre-mortem, no polish passes, one review round)' : '';
    print(isNew ? `started ${slug}${light}. Write the plan: ${planPath(dir)}` : `switched to ${slug}${light}`);
  },

  plan: sub('plan', {
    check(root) {
      const { dir } = currentFeature(root);
      const errors = checkPlan(readPlan(dir));
      if (errors.length) fail(`the plan is not ready:\n  ${errors.join('\n  ')}`);
      print('plan ok');
    },
    path(root) {
      print(planPath(currentFeature(root).dir));
    },
    'accept-scope'(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      if (!a.flags.why || a.flags.why === true) fail('--why is required: what the owner said when they agreed');
      const state = readState(dir);
      const ids = scopeGrowth(dir, state);
      if (!ids.length) return print('nothing to accept: every ask and PR in the plan was in the pre-mortem or is already accepted');
      writeState(dir, { ...state, scopeAccepted: [...(state.scopeAccepted || []), { ids, why: a.flags.why, ts: nowIso() }] });
      print(`accepted ${ids.join(', ')}; the PR bodies do not list this, so tell the owner what was added`);
    },
  }),

  pr: sub('pr', {
    start(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      const plan = readPlan(dir);
      const errors = checkPlan(plan);
      if (errors.length) fail(`fix the plan first (grd plan check):\n  ${errors.join('\n  ')}`);
      const pr = prFromPlan(plan, a._[0]);
      const state = readState(dir);
      if (!state.light) {
        const p = planReviewProblem(dir, readConfig(root));
        if (p) fail(`${p}. For a change of one or two PRs with nothing costly to reverse, \`grd init ${state.slug} --light\` skips the pre-mortem`);
        const grew = scopeProblem(dir, state);
        if (grew) fail(grew);
      }
      const branch = currentBranch(root);
      if (branch === 'HEAD') fail('check out a branch for this PR first: its state is kept per branch');
      // A PR built on another PR starts from that PR's branch; one with no After line starts from trunk.
      const started = startedPrs(state);
      const parents = pr.after.map((id) => {
        const s = started.find((x) => x.pr === id && x.branch);
        if (!s && !a.flags.base) fail(`${pr.id} comes after ${id}: start ${id} on its branch first, or pass --base`);
        return s?.branch;
      });
      if (!a.flags.base && parents.length > 1) fail(`${pr.id} comes after ${pr.after.join(' and ')}: pass --base <the branch that holds both>`);
      const base = a.flags.base || parents[0] || defaultBaseRef(root);
      git(root, ['rev-parse', '--verify', base]);
      const { pr: _pr, base: _base, prStarted: _started, ...rest } = state;
      const prs = { ...(state.prs || {}), [branch]: { pr: pr.id, base, prStarted: nowIso() } };
      writeState(dir, { ...rest, prs });
      print(`${pr.id}: ${pr.title}\nbranch ${branch}, base ${base}\nasks ${pr.asks.join(', ')}\nfiles ${pr.files.join(', ')}${pr.api ? `\napi ${pr.api}` : ''}${state.light ? '\nlight mode' : ''}`);
    },
  }),

  status(root) {
    const { slug, dir } = currentFeature(root);
    const config = readConfig(root);
    const state = readState(dir);
    const plan = readPlan(dir);
    const planErrors = checkPlan(plan);
    print(`feature ${slug}: ${plan.title}${state.light ? ' (light mode)' : ''}`);
    if (planErrors.length) {
      print(`plan: ${planErrors.length} problem(s), first: ${planErrors[0]}`);
      return print('next: finish the plan, then `grd plan check`');
    }
    const cur = currentPr(root, state);
    const started = startedPrs(state);
    if (!state.light) {
      const planReview = reviewState(null, dir, 'plan', reviewOptions(config, { plan: true }));
      print(`plan review: ${planReview.rounds.length} round(s), ${planReview.done ? 'done' : planReview.blocker}`);
      const grew = scopeProblem(dir, state);
      if (grew) print(`scope: ${grew}`);
      if (!planReview.done && !started.length) return print('next: `grd review prompt --plan`, then the reviewer on another model (grounded-review skill)');
    }
    if (started.length) print(`PRs started: ${started.map((s) => `${s.pr}${s.branch ? ` on ${s.branch}` : ''}`).join(', ')}`);
    const ready = plan.prs.filter((p) => !started.some((s) => s.pr === p.id) && p.after.every((d) => started.some((s) => s.pr === d)));
    if (ready.length) print(`can start now: ${ready.map((p) => `${p.id}${p.after.length ? ` (on ${p.after.join(', ')})` : ' (from trunk, in its own worktree)'}`).join(', ')}`);
    const open = listInvestigations(dir).filter((i) => !i.closed);
    for (const i of open) print(`open ${i.id} (${minutesOpen(i)}/${i.timebox} min${minutesOpen(i) > i.timebox ? ', OVER TIME: ask or decide' : ''}): ${i.question}`);
    const decisions = readDecisions(dir);
    const guesses = decisions.filter((d) => d.confidence === 'guess');
    if (decisions.length) print(`decisions ${decisions.length}, guesses ${guesses.length}, due a grade ${dueGuesses(decisions, config.guessReviewDays).length}`);
    if (!cur) return print(`next: \`grd pr start ${(ready[0] || plan.prs[0]).id}\` on a branch for it`);
    const { pr, asks, base } = prContext(root, dir);
    const proven = asks.filter((a) => {
      const r = readEvidence(dir, pr.id, a.id);
      return r && r.exit === 0 && !r.dirty && r.cmd === a.proof && !staleReason(root, r.sha);
    });
    print(`${pr.id} ${pr.title}: ${proven.length}/${asks.length} asks proven`);
    const check = checkProblem(root, dir, pr.id, config);
    print(`check (unit, lint, typecheck): ${check || 'ok'}`);
    const deps = depsState(root, dir, pr.id, base);
    if (deps.deps.length) print(`new dependencies: ${deps.deps.length}, ${deps.problems.length ? `${deps.problems.length} not verified` : 'all verified or acknowledged'}`);
    const scan = scanState(root, dir, base);
    if (scan.hits.length) print(`secret scan: ${scan.open.length} open hit(s), ${scan.marked.length} marked as not secrets`);
    const review = reviewState(root, dir, pr.id, reviewOptions(config, { light: state.light }));
    print(`review: ${review.rounds.length} round(s), ${review.done ? `done${review.unreviewed ? ` (${review.unreviewed})` : ''}` : review.blocker}`);
    const ev = evaluate(root, dir);
    for (const w of ev.warnings) print(`warning: ${w}`);
    print(ev.errors.length ? `next: ${ev.errors[0]}` : 'next: `grd finish`');
  },

  investigate: sub('investigate', {
    open(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      const { id, card } = openInvestigation(dir, a._.join(' '), a.flags.timebox || 30, currentPr(root, readState(dir))?.pr || null);
      print(`${id} opened. Fill the card before reading code: ${card}`);
    },
    check(root, argv) {
      const errors = cardErrors(currentFeature(root).dir, argv[0]);
      if (errors.length) fail(errors.join('\n'));
      print(`${argv[0]} card ok`);
    },
    close(root, argv) {
      const a = parseArgs(argv);
      const item = closeInvestigation(currentFeature(root).dir, a._[0], { answer: a.flags.answer, changed: a.flags.changed, decision: a.flags.decision });
      print(`${item.id} closed after ${minutesOpen(item, Date.parse(item.closed))} min`);
    },
    drop(root, argv) {
      const a = parseArgs(argv);
      const item = dropInvestigation(currentFeature(root).dir, a._[0], a.flags.why);
      print(`${item.id} dropped`);
    },
    list(root) {
      const list = listInvestigations(currentFeature(root).dir);
      if (!list.length) return print('no investigations');
      for (const i of list) print(`${i.id} ${i.closed ? 'closed' : `open ${minutesOpen(i)}/${i.timebox} min`}: ${i.question}${i.answer ? ` → ${i.answer}` : ''}`);
    },
  }),

  cochange(root, argv) {
    const a = parseArgs(argv);
    if (!a._[0]) fail('grd cochange <file>');
    const r = cochange(root, toRepoPath(root, a._[0]));
    print(`${r.file}: ${r.commits} commits${r.skipped ? ` (${r.skipped} large commits skipped)` : ''}`);
    for (const p of r.partners.slice(0, Number(a.flags.top || 15))) print(`${String(p.together).padStart(4)}  ${Math.round(p.ratio * 100).toString().padStart(3)}%  ${p.file}`);
  },

  blast(root) {
    const { dir } = currentFeature(root);
    const { pr, base } = prContext(root, dir);
    const r = blast(root, { base, planned: pr.files });
    print(`${pr.id}: ${r.changed.length} file(s) changed since ${base}`);
    print(r.unplanned.length ? `outside the plan:\n  ${r.unplanned.join('\n  ')}` : 'outside the plan: none');
    if (r.untouched.length) print(`planned but untouched:\n  ${r.untouched.join('\n  ')}`);
    if (r.partners.length) print(`often changed together, untouched:\n  ${r.partners.slice(0, 10).map((p) => `${p.file} (with ${p.with}, ${p.together}x, ${Math.round(p.ratio * 100)}%)`).join('\n  ')}`);
  },

  knockout(root, argv) {
    const a = parseArgs(argv);
    if (!a._[0] || !a.rest?.length) fail('grd knockout <file>:<from>[-<to>] [--replace "..."] -- <test command>');
    const { dir } = currentFeature(root);
    const sep = a._[0].lastIndexOf(':');
    const target = sep > 0 ? `${toRepoPath(root, a._[0].slice(0, sep))}${a._[0].slice(sep)}` : a._[0];
    const r = runKnockout(root, dir, { target, replace: a.flags.replace, cmd: joinCommand(a.rest), depDirs: readConfig(root).depDirs });
    if (r.dirty) print('note: uncommitted changes are not in the knockout');
    print(`${r.id}: baseline exit ${r.baselineExit}, knocked out exit ${r.knockedExit}`);
    if (r.baselineExit !== 0) print('the baseline already fails: the knockout tells you nothing until it passes');
    else if (r.knockedExit === 0) print('nothing noticed: the lines are dead, or no check covers them. Look for other callers (cron, flags, other services) before trusting that.');
    else print(`noticed. Last lines:\n${r.knockedTail}`);
    print(`log ${r.log}`);
  },

  decide: sub('decide', {
    add(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      const id = addDecision(dir, { pr: currentPr(root, readState(dir))?.pr, decision: a._.join(' '), why: a.flags.why, confidence: a.flags.confidence, reverse: a.flags.reverse, tripwire: a.flags.tripwire });
      print(`${id} logged`);
      if (a.flags.confidence === 'guess' && a.flags.reverse === 'costly') print(`put "${marker(dir, id)}" in the tripwire's log line, metric or assert; finish checks that it is in the code`);
    },
    result(root, argv) {
      const [id, verdict, ...note] = argv;
      gradeDecision(currentFeature(root).dir, id, verdict, note.join(' '));
      print(`${id} graded ${verdict}`);
    },
    list(root, argv) {
      const a = parseArgs(argv, ['due']);
      const { dir } = currentFeature(root);
      let rows = readDecisions(dir);
      if (a.flags.due) rows = dueGuesses(rows, readConfig(root).guessReviewDays);
      if (!rows.length) return print('no decisions');
      for (const d of rows) print(`${d.id} [${d.confidence}, ${d.reverse}] ${d.decision}${d.tripwire ? ` | tripwire: ${d.tripwire}` : ''}${d.result ? ` | ${d.result}` : ''}`);
      const cal = calibration(readDecisions(dir));
      const parts = Object.entries(cal).map(([k, v]) => `${k} ${v.right}/${v.right + v.wrong} right`);
      if (parts.length) print(`calibration: ${parts.join(', ')}`);
    },
  }),

  evidence(root, argv) {
    const a = parseArgs(argv);
    const askId = a._[0];
    if (!askId) fail('grd evidence <An> [-- <command>]');
    const { dir } = currentFeature(root);
    const { pr } = prContext(root, dir);
    const ask = readPlan(dir).asks.find((x) => x.id === askId);
    if (!ask) fail(`${askId} is not an ask in the plan`);
    const cmd = a.rest?.length ? joinCommand(a.rest) : ask.proof;
    if (!cmd) fail(`${askId} has no proof in the plan`);
    const { rec, out } = runEvidence(root, dir, pr.id, askId, cmd);
    print(out.split('\n').slice(-15).join('\n'));
    print(`${askId}: exit ${rec.exit} at ${short(rec.sha)}${rec.cached ? ' (reused: it passed at this commit before)' : ''}${rec.dirty ? ' (uncommitted: commit and run again before finish)' : ''}`);
    if (rec.wrote.length) print(`note: the proof writes files git sees (${rec.wrote.join(', ')}): gitignore them, or finish will see a dirty tree`);
    if (rec.cmd !== ask.proof) print(`note: the plan's proof is \`${ask.proof}\`; finish only counts that one`);
    if (rec.exit !== 0) process.exitCode = 1;
  },

  async prove(root) {
    const { dir } = currentFeature(root);
    const config = readConfig(root);
    const { pr, asks } = prContext(root, dir);
    if (isDirty(root)) fail('commit your work first: proofs and checks count only on committed code');
    const sha = git(root, ['rev-parse', 'HEAD']);
    const checks = configuredChecks(config);
    // Each distinct command runs once, at most prove.jobs at a time; a pass at this commit is reused.
    const cmds = [...new Set([...asks.map((x) => x.proof), ...checks.map((c) => c.cmd)])];
    const started = Date.now();
    const results = await limit(Number(config.prove.jobs) || 1, cmds.map((cmd) => async () => {
      const hit = cachedRun(dir, sha, cmd);
      if (hit) return [cmd, { ...hit, sha }];
      const t = Date.now();
      const r = await shAsync(cmd, { cwd: root });
      const seconds = Math.round((Date.now() - t) / 1000);
      saveRun(dir, sha, cmd, r, seconds);
      return [cmd, { ...r, sha, seconds }];
    }));
    const given = new Map(results);
    const wrote = dirtyFiles(root);
    const shown = new Set();
    const how = (cmd, cached, seconds) => (shown.has(cmd) ? ' (same run as above)' : (shown.add(cmd), cached ? ' (reused: passed at this commit before)' : ` (${seconds}s)`));
    for (const x of asks) {
      const { rec } = runEvidence(root, dir, pr.id, x.id, x.proof, { given: given.get(x.proof), wroteAfter: wrote });
      print(`${x.id}: exit ${rec.exit}${how(x.proof, rec.cached, rec.seconds)}  \`${x.proof}\``);
      if (rec.exit !== 0) process.exitCode = 1;
    }
    if (checks.length) {
      const { rec } = runChecks(root, dir, pr.id, config, given);
      for (const r of rec.results) print(`${r.kind}: exit ${r.exit}${how(r.cmd, r.cached, r.seconds)}  \`${r.cmd}\``);
      if (!rec.ok) process.exitCode = 1;
    } else print(`checks: none configured${config.check.none ? ` (${config.check.none})` : ''}`);
    if (wrote.length) print(`note: the proofs wrote files git sees (${wrote.join(', ')}): gitignore them, or finish will see a dirty tree`);
    print(`${cmds.length} command(s) at ${short(sha)} in ${Math.round((Date.now() - started) / 1000)}s${process.exitCode ? ': something FAILED' : ': all passed'}`);
  },

  redfirst(root, argv) {
    if (argv[0] === 'skip') {
      const a = parseArgs(argv.slice(1));
      const { dir } = currentFeature(root);
      const { pr, base } = prContext(root, dir);
      const rec = skipRedFirst(root, dir, { pr: pr.id, base, why: a.flags.why === true ? '' : a.flags.why });
      return print(`red-first skipped for ${pr.id}: ${rec.why}. A test file added later must still be shown red`);
    }
    const a = parseArgs(argv);
    if (!a.rest?.length) fail('grd redfirst --expect "<msg>" [--tests a,b] -- <test command>, or grd redfirst skip --why "..."');
    const { dir } = currentFeature(root);
    const { pr, base } = prContext(root, dir);
    const { rec, baseOut, headOut } = runRedFirst(root, dir, {
      pr: pr.id, base, cmd: joinCommand(a.rest), expect: a.flags.expect,
      tests: a.flags.tests ? a.flags.tests.split(',').map((s) => toRepoPath(root, s.trim())) : null, depDirs: readConfig(root).depDirs,
    });
    print(`base ${short(rec.base)}: exit ${rec.baseExit}, message ${rec.baseMatched ? 'found' : 'NOT found'}`);
    print(`head ${short(rec.sha)}: exit ${rec.headExit}`);
    if (!rec.ok) {
      if (rec.baseExit === 0) print('the new tests pass without the change: they do not test it');
      else if (!rec.baseMatched) print(`the tests fail on the base, but not with "${rec.expect}". Last base lines:\n${baseOut.split('\n').slice(-20).join('\n')}`);
      if (rec.headExit !== 0) print(`the tests fail on HEAD. Last lines:\n${headOut.split('\n').slice(-20).join('\n')}`);
      process.exitCode = 1;
    } else print('red first: ok');
  },

  review: sub('review', {
    prompt(root, argv) {
      const a = parseArgs(argv, ['plan', 'full']);
      const { dir } = currentFeature(root);
      const threat = readPlan(dir).sections['Threat model'] || '';
      const stopAt = readConfig(root).review.stopAt;
      const kindNote = (r) => (r.kind === 'fix' ? '\nThis is a fix check: the reviewer gets the last findings, your answers and the changes since.' : '');
      if (a.flags.plan) {
        const r = buildReviewPrompt(root, dir, { scope: 'plan', plan: true, threat, full: !!a.flags.full, stopAt });
        return print(`plan review round ${r.n}: ${r.ask}${kindNote(r)}`);
      }
      const { pr, asks, base } = prContext(root, dir);
      const r = buildReviewPrompt(root, dir, { scope: pr.id, pr: pr.id, base, asks, api: pr.api, threat, full: !!a.flags.full, stopAt });
      print(
        `round ${r.n}: ${r.ask}${kindNote(r)}\nGive this file, and only this file, to a reviewer on a different model (a full round: one or more, side by side). Save its reply as ${path.join(r.dir, 'findings.md')} (a panel: findings-<model>.md each), then \`grd review record --model <its model id>\`. Run \`grd prove\` while it works.`,
      );
    },
    async run(root, argv) {
      const a = parseArgs(argv, ['plan']);
      const { dir } = currentFeature(root);
      const config = readConfig(root);
      const scope = a.flags.plan ? 'plan' : prContext(root, dir).pr.id;
      const round = await runReviewer(dir, scope, config, root);
      printRound(round, config);
    },
    record(root, argv) {
      const a = parseArgs(argv, ['plan']);
      const { dir } = currentFeature(root);
      const config = readConfig(root);
      const scope = a.flags.plan ? 'plan' : prContext(root, dir).pr.id;
      const round = recordReviewer(dir, scope, a.flags.model, a.flags.round, { builder: a.flags.builder || config.builder.model, sameModelOk: config.review.sameModelOk });
      printRound(round, config, a.flags.builder || config.builder.model);
    },
    status(root, argv) {
      const a = parseArgs(argv, ['plan']);
      const { dir } = currentFeature(root);
      const state = readState(dir);
      const scope = a.flags.plan ? 'plan' : prContext(root, dir).pr.id;
      const config = readConfig(root);
      const s = reviewState(a.flags.plan ? null : root, dir, scope, reviewOptions(config, { plan: !!a.flags.plan, light: state.light }));
      if (!s.rounds.length) return print('no rounds yet');
      for (const r of s.rounds) print(`round ${r.n} ${r.kind} (${reviewersLabel(r.reviewers)}): ${!r.findings ? 'waiting for findings' : r.findings.none ? 'no findings' : `${r.findings.items.length} finding(s), ${r.triage.length} triaged`}`);
      if (s.followups.length) print(`follow-ups (deferred or below the ${s.stopAt} bar): ${s.followups.length}`);
      print(s.done ? `review done${s.unreviewed ? `: ${s.unreviewed}` : ''}` : `review not done: ${s.blocker}`);
    },
  }),

  check(root) {
    const { dir } = currentFeature(root);
    const { pr } = prContext(root, dir);
    const { rec, results } = runChecks(root, dir, pr.id, readConfig(root));
    for (const r of results) {
      print(`${r.kind}: \`${r.cmd}\` exit ${r.exit} (${r.seconds}s)`);
      if (r.exit !== 0) print(r.tail);
    }
    print(`${rec.ok ? 'checks ok' : 'checks FAILED'} at ${short(rec.sha)}${rec.dirty ? ' (uncommitted: commit and run again before finish)' : ''}`);
    if (!rec.ok) process.exitCode = 1;
  },

  deps: sub('deps', {
    async run(root) {
      const { dir } = currentFeature(root);
      const { pr, base } = prContext(root, dir);
      const rec = await verifyDeps(root, dir, pr.id, base, { timeoutMs: readConfig(root).deps.timeoutMs });
      if (!rec.deps.length) return print(`no new dependencies since ${base}`);
      for (const d of rec.deps) print(`${d.status === 'found' ? 'found    ' : d.status === 'missing' ? 'MISSING  ' : 'UNCHECKED'} ${d.registry}:${d.name} (${d.manifest}): ${d.detail}`);
      const s = depsState(root, dir, pr.id, base);
      for (const p of s.problems) print(`  ${p}`);
      if (s.problems.length) process.exitCode = 1;
    },
    ack(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      ackDep(dir, a._[0], a.flags.why);
      print(`${a._[0]} acknowledged; the PR body will show it as not verified, with your reason`);
    },
  }, 'run'),

  scan: sub('scan', {
    run(root) {
      const { dir } = currentFeature(root);
      const { base } = prContext(root, dir);
      const s = scanState(root, dir, base);
      if (!s.hits.length) return print(`secret scan: no hits in the diff against ${base}`);
      for (const h of s.open) print(`HIT      ${describeHit(h)}`);
      for (const h of s.marked) print(`allowed  ${describeHit(h)} (${h.why})`);
      if (s.open.length) {
        print('remove each secret and rewrite the commit, or mark a false positive: `grd scan allow <id> --why "<why it is not a secret>"`');
        process.exitCode = 1;
      }
    },
    allow(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      const { base } = prContext(root, dir);
      const hit = allowSecret(dir, scanState(root, dir, base).hits, a._[0], a.flags.why);
      print(`${hit.id} marked as not a secret (${hit.file}, ${hit.kind}); the PR body will say so, with your reason`);
    },
  }, 'run'),

  browsers() {
    installBrowsers();
    print('Playwright and Chromium are ready');
  },

  async shots(root, argv) {
    const a = parseArgs(argv, ['final']);
    const config = readConfig(root);
    let outDir;
    let targets = a._;
    let label;
    if (targets.length && !a.flags.final && !fs.existsSync(path.join(gdDir(root), 'current'))) {
      // Screenshots on request, with no feature started.
      ensureExcluded(root);
      outDir = path.join(gdDir(root), 'shots', a.flags.name || 'latest');
      const report = await shoot(root, config, outDir, targets, a.flags, a.flags.name || 'latest');
      print(summarize(report));
      print(`contact sheet ${path.join(outDir, 'contact-sheet.png')}`);
      if (report.counts.errors) process.exitCode = 1;
      return;
    }
    const { dir } = currentFeature(root);
    if (a.flags.final && (targets.length || a.flags.sizes || a.flags.steps))
      fail('--final always shoots the PR\'s UI line at ui.sizes: drop the paths, --sizes and --steps (change the plan or the config instead)');
    if (a.flags.final || !targets.length) {
      const { pr } = prContext(root, dir);
      if (!targets.length) targets = pr.ui;
      if (!targets.length && !a.flags.steps) fail(`${pr.id} has no UI: line in the plan; give paths or --steps`);
      outDir = a.flags.final ? path.join(polishDir(dir, pr.id), 'final') : path.join(dir, 'shots', a.flags.name || 'latest');
      label = a.flags.final ? `${pr.id} final` : a.flags.name || 'latest';
    } else {
      outDir = path.join(dir, 'shots', a.flags.name || 'latest');
      label = a.flags.name || 'latest';
    }
    const report = await shoot(root, config, outDir, targets, a.flags, label);
    print(summarize(report));
    print(`contact sheet ${path.join(outDir, 'contact-sheet.png')}`);
    if (report.counts.errors) process.exitCode = 1;
  },

  polish: sub('polish', {
    async prompt(root, argv) {
      const a = parseArgs(argv);
      const config = readConfig(root);
      const { dir } = currentFeature(root);
      const { pr, asks, plan } = prContext(root, dir);
      if (!pr.ui.length) fail(`${pr.id} has no UI: line in the plan`);
      if (a.flags.steps || a.flags.sizes) fail('polish shoots the PR\'s UI line at ui.sizes: change the plan or the config instead of passing --steps or --sizes');
      const done = polishPasses(dir, pr.id);
      const open = done.find((p) => p.problems.length);
      if (open) fail(`pass ${open.n} is not finished:\n  ${open.problems.join('\n  ')}`);
      const n = done.length + 1;
      const total = Math.max(config.polish.passes, n);
      const shotsDir = path.join(polishDir(dir, pr.id), `pass-${n}`);
      const report = await shoot(root, config, shotsDir, pr.ui, a.flags, `${pr.id} polish pass ${n}`);
      const ask = buildPolishPrompt(dir, { pr: pr.id, asks, plan, n, total, report, shotsDir });
      print(summarize(report));
      print(`pass ${n} of ${config.polish.passes}: ${ask}\nGive this file to a judge on a different model that can open images. Save its reply as ${path.join(shotsDir, 'findings.md')}`);
    },
    run(root) {
      const { dir } = currentFeature(root);
      const { pr } = prContext(root, dir);
      const config = readConfig(root);
      printPass(runPolishJudge(dir, pr.id, config.polish.command, root), config.builder.model);
    },
    record(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      const { pr } = prContext(root, dir);
      printPass(recordJudge(dir, pr.id, a.flags.model), a.flags.builder || readConfig(root).builder.model);
    },
    status(root) {
      const { dir } = currentFeature(root);
      const { pr, light } = prContext(root, dir);
      const config = readConfig(root);
      const s = polishState(root, dir, pr, light ? 0 : config.polish.passes, parseSizes(config.ui.sizes));
      for (const p of s.passes) print(`pass ${p.n}: ${p.shots ? `${p.shots.counts.errors} errors, ${p.shots.counts.warnings} warnings` : 'no screens'}; ${!p.findings ? 'waiting for the judge' : p.findings.none ? 'no findings' : `${p.findings.items.length} finding(s), ${p.triage.length} triaged`}`);
      if (s.final) print(`final: ${s.final.counts.errors} errors, ${s.final.counts.warnings} warnings at ${short(s.final.sha)}`);
      for (const e of s.errors) print(`  ${e}`);
      print(s.errors.length ? 'polish not done' : 'polish done');
    },
  }),

  finish(root) {
    const { dir } = currentFeature(root);
    const r = finish(root, dir);
    for (const w of r.warnings) print(`warning: ${w}`);
    if (!r.ok) fail(`not ready, ${r.errors.length} problem(s):\n  ${r.errors.join('\n  ')}`);
    print(r.body);
    print(`\nPR body saved: ${r.file}\nEvidence saved: ${r.evidenceFile} (post it as a PR comment)`);
  },

  config: sub('config', {
    get(root) {
      print(JSON.stringify(readConfig(root), null, 2));
    },
    set(root, argv) {
      const [key, ...value] = argv;
      if (!key || !value.length) fail('grd config set <key> <value>');
      fs.mkdirSync(gdDir(root), { recursive: true });
      ensureExcluded(root);
      print(`${key} = ${JSON.stringify(setConfig(root, key, value.join(' ')))}`);
    },
  }),
};

try {
  await main(process.argv.slice(2));
} catch (err) {
  if (err instanceof GdError) {
    process.stderr.write(`grd: ${err.message}\n`);
    process.exit(2);
  }
  throw err;
}
