#!/usr/bin/env node
// grd: the command line half of the grounded workflow. Skills decide; grd measures, records and refuses.
import fs from 'node:fs';
import path from 'node:path';
import { checkProblem, configuredChecks, runChecks } from '../lib/check.mjs';
import { addDecision, calibration, dueGuesses, gradeDecision, marker, readDecisions } from '../lib/decide.mjs';
import { ackDep, depsState, verifyDeps } from '../lib/deps.mjs';
import { cachedRun, creditNote, lastRecordedCommit, readEvidence, runEvidence, runKnockout, runProofRed, runRedFirst, saveRun, skipRedFirst } from '../lib/evidence.mjs';
import { addBlock, awayState, openBlocks, parseTime, readBlocks, resolveBlock, setAway, setHere } from '../lib/away.mjs';
import { hooksInstalled, preAskHook, stopHook } from '../lib/hooks.mjs';
import { teammatePrompt } from '../lib/prreview.mjs';
import { buildArtifact, buildProblem, doctorAdvice, initRecipe, libraryRecipe, manualVerify, RECIPE_FILE, runDoctor, runVerify, verifyRed } from '../lib/verify.mjs';
import { audit, budgetInfo, budgetLine, formatOpen, go, openForYou, park, report, setBudget, wrapProblem } from '../lib/yolo.mjs';
import { evaluate, finish, prContext } from '../lib/finish.mjs';
import { blast, cochange } from '../lib/insight.mjs';
import { cardErrors, closeInvestigation, dropInvestigation, listInvestigations, minutesOpen, openInvestigation } from '../lib/investigate.mjs';
import { checkPlan, FIX_TEMPLATE, needsPreMortem, PLAN_TEMPLATE, planOpts, planPath, prFromPlan, readPlan } from '../lib/plan.mjs';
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

const HELP = `grd: plan, investigate, verify, prove and review work in small PRs, and never stall on a question

Feature
  grd init <slug> [--title "..."] [--light | --yolo]
                                       start a feature (or switch to it) and write the plan template.
                                       --light: size M, nothing costly to undo: no plan pre-mortem, no polish passes,
                                       one review round. --yolo: a hands-off build after the owner's go (grounded-yolo)
  grd fix <slug> --repro "<cmd>" [--title "..."] [--light]
                                       a bug fix: one PR whose A1 proof is the reproduction, no pre-mortem
  grd plan check                        refuse a plan with no proofs, no riskiest unknown, uncovered asks
  grd plan path                         print the plan file path
  grd plan accept-scope --why "..."     the owner agreed to the asks and PRs added after the pre-mortem
  grd pr start <PRn> [--base <ref>]     work on one PR of the plan on this branch. Base: the branch grd recorded for
                                       the PR its After: line names (trunk once that PR is merged and its branch
                                       deleted), else main/master; it prints which. PRs with no After: line can be
                                       built at once, each in its own worktree. Refuses until the plan review is done,
                                       unless --light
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
  grd redfirst --expect "<msg>" [--tests a,b] [--stub <commit>] -- <test command>
                                       new tests fail on the base with <msg>, pass on HEAD. --stub: new code the
                                       base cannot compile. At the base, every non-test file the skeleton commit
                                       (the new API with naive bodies, on this branch) changed is put in too
  grd redfirst skip --why "..."         a PR with no new behavior to pin and no new test file (a refactor, config, docs)
  grd check                             run the repo's unit tests, lint and typecheck (check.*) at HEAD and record them
  grd deps                              new dependencies in the diff: look each one up on its registry
  grd deps ack <registry:name> --why "..."
                                       accept one the registry could not confirm (offline, private package)
  grd scan                              secret scan of the diff: key patterns, .env files
  grd scan allow <id> --why "..."       mark a hit as not a secret (a fixture, a public key)

Verify (on the real surface: the running app, API or CLI)
  grd verify                            the doctor first, then every Verify line of this PR's asks, at HEAD
  grd verify init [--kind library]      write grounded-verify.json at the repo root (commit it): launch, doctor, baseUrl ...
                                       --kind library: a library or engine with no server: launch builds the artifact,
                                       doctor checks it exists, no baseUrl, login or seed. grd verify builds it first
  grd verify doctor                     is the app up?
  grd verify red <An> --why "<how>"     with the feature switched off, the Verify must fail (seen failing once)
  grd verify manual <An> [--done "<what you saw>"]
                                       a step only the owner can do: pending until --done
  grd evidence <An> --red [--stub <commit>]
                                       the ask's proof at the base with this PR's tests: must fail (seen failing once).
                                       A proof that cannot run there (exit 126/127, a script the base lacks) is refused;
                                       --stub puts in the skeleton commit's files as for redfirst

Owner and away mode
  grd away [--until <HH:MM | +4h>]      the owner is away: questions are decided, logged and listed, not asked
  grd here                              the owner is back: away mode off, and what is open for them
  grd open                              Open for you: blockers, parked PRs, cuts since the go, manual checks, guesses
  grd block "<question>" --why irreversible|direction|contradiction
                                       the only way to wait for the owner; grd block list | resolve <Bn> "<answer>"
  grd hook stop|pre-ask                 Claude Code hooks (scripts/install.sh --hooks); they act only in away mode

Hands-off runs (grounded-yolo)
  grd budget [--until <HH:MM | ISO | +4h>]
                                       a clock the agent can read; at 80% grd pr start refuses new PRs
  grd go                                the owner's go: the plan is frozen as it is now, away mode lasts the budget
  grd park <PRn> --why "<hard stop>" --question "<what the owner must decide>"
                                       park a PR that needs a hard stop; capped, then the run wraps up
  grd audit                             what drifted from the plan at the go, and a prompt for an auditor on another model
  grd report                            the final report: what works, cut, parked, open for you, try-it script

Review
  grd review pr <number> [--repo owner/name]
                                       a teammate's PR: gather it with gh and write the reviewer's prompt (read-only)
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
    review.panel     a JSON list of such commands, run side by side for a full round of an L feature, like '["codex exec -","claude -p --model x"]'
    review.rounds    default 2: rounds per PR, final except for a fix to a high finding
    review.planRounds  default 2: the pre-mortem and one check of its fixes
    review.stopAt    high|medium|low, default medium: findings below it need no triage and become follow-ups
    review.sameModelOk  "<why>": allow a round reviewed only by the builder's model (shown in the PR body)
    builder.model    the model writing the code; a round reviewed only by it does not count
    prove.jobs       how many commands grd prove runs at once, default 1
    redfirst.required  default true
    redfirst.code    paths or globs under a tests folder that are the code under test (a repo's own check scripts):
                     red-first keeps them at the base's version and never asks for them to be shown red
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

// A base that names the branch checked out here (HEAD, @, @{0}, side~0 on side): the PR would be based on itself.
// A commit sha or another branch on the same commit is fine: a new branch starts on its base.
function baseIsThisBranch(root, base, branch) {
  const sym = (ref) => git(root, ['rev-parse', '--symbolic-full-name', ref], { allowFail: true }) || '';
  const lead = base.match(/^[^~^@:]*/)[0];
  const names = [sym(base), lead ? sym(lead) : 'HEAD'];
  return names.some((n) => n === 'HEAD' || n === `refs/heads/${branch}`);
}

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
  if (cmd in ANYWHERE) return await ANYWHERE[cmd](rest);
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

// PRs with a PR body: grd finish passed for them.
const finishedPrs = (dir) => fs.readdirSync(dir).map((f) => f.match(/^pr-body-(PR\d+)\.md$/)?.[1]).filter(Boolean).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));

const readStdin = () => {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
};

// Commands that work outside a repository: away mode is about the person, and hooks run wherever a session runs.
const ANYWHERE = {
  away(argv) {
    const a = parseArgs(argv);
    const until = a.flags.until && a.flags.until !== true ? parseTime(a.flags.until) : a._[0] ? parseTime(a._[0]) : null;
    const rec = setAway({ until, reason: a.flags.why && a.flags.why !== true ? a.flags.why : '' });
    print(`away mode on${rec.until ? ` until ${rec.until}` : ''}: questions are decided with the ask test, logged and listed in Open for you. Only an irreversible or outward action, product direction with no default, or a real contradiction waits, recorded with grd block.`);
    if (!hooksInstalled()) print('warning: the away hooks are not installed, so nothing enforces this: `scripts/install.sh --hooks` in the grounded repo');
  },
  here() {
    const was = setHere();
    print(was ? `away mode off (it was on since ${was.since})` : 'away mode was already off');
    let root = null;
    try {
      root = repoRoot();
    } catch {
      return;
    }
    try {
      const cur = fs.existsSync(path.join(gdDir(root), 'current')) ? currentFeature(root).dir : null;
      print(formatOpen(openForYou(root, cur)));
    } catch (e) {
      print(`note: could not list what is open for you (${e.message})`);
    }
  },
  hook(argv) {
    // A hook must never break the session: any error lets the action through.
    try {
      const input = readStdin();
      const out = argv[0] === 'stop' ? stopHook(input, input.cwd || process.cwd()) : argv[0] === 'pre-ask' ? preAskHook(input) : null;
      if (out) print(JSON.stringify(out));
    } catch {
      /* let it through */
    }
  },
};

const COMMANDS = {
  init(root, argv) {
    const a = parseArgs(argv, ['light', 'yolo']);
    const slug = a._[0];
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) fail('give a slug: lowercase words joined by hyphens, like invoice-export');
    if (a.flags.light && a.flags.yolo) fail('--yolo is for an L-size build run hands-off: it cannot be light');
    ensureExcluded(root);
    const dir = path.join(gdDir(root), 'features', slug);
    const isNew = !fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true });
    if (isNew) {
      fs.writeFileSync(planPath(dir), PLAN_TEMPLATE(a.flags.title || slug, { yolo: !!a.flags.yolo }));
      writeState(dir, { slug, created: nowIso(), version: 2, light: !!a.flags.light, ...(a.flags.yolo ? { yolo: {} } : {}) });
    } else if (a.flags.light) writeState(dir, { ...readState(dir), light: true });
    fs.writeFileSync(path.join(gdDir(root), 'current'), slug + '\n');
    const st = readState(dir);
    const mode = st.light ? ' (light mode: no plan pre-mortem, no polish passes, one review round)' : st.yolo ? ' (hands-off: write the Decision policy, Hard stops and Grants sections, set `grd budget`, then `grd go` after the owner says go)' : '';
    print(isNew ? `started ${slug}${mode}. Write the plan: ${planPath(dir)}` : `switched to ${slug}${mode}`);
  },

  fix(root, argv) {
    const a = parseArgs(argv, ['light']);
    const slug = a._[0];
    if (!slug || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(slug)) fail('give a slug: lowercase words joined by hyphens, like refund-double-count');
    if (!a.flags.repro || a.flags.repro === true) fail('--repro is required: the command that reproduces the bug and fails today, like "npm test -- refund"');
    ensureExcluded(root);
    const dir = path.join(gdDir(root), 'features', slug);
    if (fs.existsSync(dir)) fail(`${slug} exists already: \`grd init ${slug}\` switches to it`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(planPath(dir), FIX_TEMPLATE(a.flags.title || slug, a.flags.repro));
    writeState(dir, { slug, created: nowIso(), version: 2, light: !!a.flags.light, fix: true });
    fs.writeFileSync(path.join(gdDir(root), 'current'), slug + '\n');
    print(`started the fix ${slug}: one PR, A1's proof is \`${a.flags.repro}\`, no pre-mortem, ${a.flags.light ? 'one review round' : `up to ${readConfig(root).review.rounds} review rounds`}. Fill in the plan: ${planPath(dir)}`);
  },

  plan: sub('plan', {
    check(root) {
      const { dir } = currentFeature(root);
      const errors = checkPlan(readPlan(dir), planOpts(readState(dir)));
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
      const state = readState(dir);
      const errors = checkPlan(plan, planOpts(state));
      if (errors.length) fail(`fix the plan first (grd plan check):\n  ${errors.join('\n  ')}`);
      const pr = prFromPlan(plan, a._[0]);
      const wrap = wrapProblem(state);
      if (wrap) fail(wrap);
      if (state.yolo && !state.yolo.go) fail('a hands-off feature starts its PRs after the owner\'s go: `grd go`');
      if ((state.parked || []).some((p) => p.pr === pr.id)) fail(`${pr.id} is parked: ${(state.parked || []).find((p) => p.pr === pr.id).question}`);
      if (needsPreMortem(state)) {
        const p = planReviewProblem(dir, readConfig(root));
        if (p) fail(`${p}. For a change of one or two PRs with nothing costly to reverse, \`grd init ${state.slug} --light\` skips the pre-mortem`);
        const grew = scopeProblem(dir, state);
        if (grew) fail(grew);
      }
      const branch = currentBranch(root);
      if (branch === 'HEAD') fail('check out a branch for this PR first: its state is kept per branch');
      // On trunk itself, whatever --base says, the PR's commits would land on trunk.
      const trunkName = (() => {
        try {
          return defaultBaseRef(root);
        } catch {
          return null;
        }
      })();
      if (branch === trunkName) fail(`you are on ${trunkName}: create the PR's branch first (\`git checkout -b <branch>\`), then \`grd pr start ${pr.id}\``);
      // A PR built on another PR starts from the branch grd recorded for that PR, while it exists; else from trunk.
      if (!a.flags.base && pr.after.length > 1) fail(`${pr.id} comes after ${pr.after.join(' and ')}: pass --base <the branch that holds both>`);
      let base = a.flags.base;
      let why = base ? '--base' : 'trunk';
      if (!base && pr.after.length) {
        // Trunk only when the parent's branch is gone and its work is on trunk (merged); anything else would lose its code.
        const parent = pr.after[0];
        // This branch's own entry is never the parent's branch, even after a slip that started the parent here.
        const s = startedPrs(state).findLast((x) => x.pr === parent && x.branch && x.branch !== branch);
        if (!s && currentPr(root, state)?.pr === parent) fail(`the base ${branch} is this branch: create the PR's branch first (\`git checkout -b <branch>\`), then \`grd pr start ${pr.id}\``);
        if (!s) fail(`${pr.id} comes after ${parent}: start ${parent} on its branch first, or pass --base`);
        if (git(root, ['rev-parse', '--verify', '--quiet', s.branch], { allowFail: true })) [base, why] = [s.branch, `the branch of ${parent}, which ${pr.id} comes after`];
        else {
          const trunk = defaultBaseRef(root);
          const last = lastRecordedCommit(root, dir, parent, s.fork);
          const merged = last && git(root, ['merge-base', '--is-ancestor', last, trunk], { allowFail: true }) !== null;
          if (!merged) {
            const remote = git(root, ['rev-parse', '--verify', '--quiet', `origin/${s.branch}`], { allowFail: true }) ? ` (origin/${s.branch} exists)` : '';
            fail(`${parent}'s branch ${s.branch} no longer exists and ${last ? `its last recorded commit ${short(last)} is not on ${trunk}` : `grd recorded no clean commit of ${parent} past where it started`}: pass --base${remote}`);
          }
          [base, why] = [trunk, `trunk: ${parent}'s branch ${s.branch} no longer exists, and its last recorded commit is on ${trunk}`];
        }
      }
      base ||= defaultBaseRef(root);
      git(root, ['rev-parse', '--verify', base]);
      if (baseIsThisBranch(root, base, branch)) fail(`the base ${base} is this branch: create the PR's branch first (\`git checkout -b <branch>\`), then \`grd pr start ${pr.id}\``);
      const { pr: _pr, base: _base, prStarted: _started, ...rest } = state;
      // fork: the commit the PR starts from. Only work recorded past it tells, later, whether the PR was merged.
      const prs = { ...(state.prs || {}), [branch]: { pr: pr.id, base, fork: git(root, ['rev-parse', 'HEAD']), prStarted: nowIso() } };
      writeState(dir, { ...rest, prs });
      print(`${pr.id}: ${pr.title}\nbranch ${branch}, base ${base} (${why})\nasks ${pr.asks.join(', ')}\nfiles ${pr.files.join(', ')}${pr.api ? `\napi ${pr.api}` : ''}${state.light ? '\nlight mode' : ''}`);
    },
  }),

  status(root) {
    const { slug, dir } = currentFeature(root);
    const config = readConfig(root);
    const state = readState(dir);
    const plan = readPlan(dir);
    const planErrors = checkPlan(plan, planOpts(state));
    print(`feature ${slug}: ${plan.title}${state.fix ? ` (bug fix${state.light ? ', light' : ''})` : state.light ? ' (light mode)' : state.yolo ? ` (hands-off${state.yolo.go ? `, go at ${state.yolo.go.ts}` : ', waiting for the go'})` : ''}`);
    const away = awayState();
    if (away) print(`away mode: on${away.until ? ` until ${away.until}` : ''} (questions are decided and listed, not asked)`);
    const budget = budgetInfo(state);
    if (budget) print(`budget: ${budgetLine(budget)}`);
    const open = openForYou(root, dir);
    if (open.length) print(`open for you: ${open.length} (\`grd open\`), first: ${open[0].text}`);
    if (planErrors.length) {
      print(`plan: ${planErrors.length} problem(s), first: ${planErrors[0]}`);
      return print('next: finish the plan, then `grd plan check`');
    }
    const cur = currentPr(root, state);
    const started = startedPrs(state);
    if (needsPreMortem(state)) {
      const planReview = reviewState(null, dir, 'plan', reviewOptions(config, { plan: true }));
      print(`plan review: ${planReview.rounds.length} round(s), ${planReview.done ? 'done' : planReview.blocker}`);
      const grew = scopeProblem(dir, state);
      if (grew) print(`scope: ${grew}`);
      if (!planReview.done && !started.length) return print('next: `grd review prompt --plan`, then the reviewer on another model (grounded-review skill)');
    }
    if (started.length) print(`PRs started: ${started.map((s) => `${s.pr}${s.branch ? ` on ${s.branch}` : ''}`).join(', ')}`);
    const ready = plan.prs.filter((p) => !started.some((s) => s.pr === p.id) && p.after.every((d) => started.some((s) => s.pr === d)));
    if (ready.length) print(`can start now: ${ready.map((p) => `${p.id}${p.after.length ? ` (on ${p.after.join(', ')})` : ' (from trunk, in its own worktree)'}`).join(', ')}`);
    const openInv = listInvestigations(dir).filter((i) => !i.closed);
    for (const i of openInv) print(`open ${i.id} (${minutesOpen(i)}/${i.timebox} min${minutesOpen(i) > i.timebox ? ', OVER TIME: ask or decide' : ''}): ${i.question}`);
    const decisions = readDecisions(dir);
    const guesses = decisions.filter((d) => d.confidence === 'guess');
    if (decisions.length) print(`decisions ${decisions.length}, guesses ${guesses.length}, due a grade ${dueGuesses(decisions, config.guessReviewDays).length}`);
    if (state.yolo && !state.yolo.go) return print(budget ? 'next: the owner\'s go, then `grd go`' : 'next: `grd budget --until <HH:MM | +4h>`, then the owner\'s go and `grd go`');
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
    const a = parseArgs(argv, ['red']);
    const askId = a._[0];
    if (!askId) fail('grd evidence <An> [--red [--stub <commit>]] [-- <command>]');
    const { dir } = currentFeature(root);
    const { pr, base, asks } = prContext(root, dir);
    // This PR's own proof of the ask when its entry has a `Proof A<n>:` line.
    const ask = asks.find((x) => x.id === askId) || readPlan(dir).asks.find((x) => x.id === askId);
    if (!ask) fail(`${askId} is not an ask in the plan`);
    if (a.flags.stub && !a.flags.red) fail('--stub goes with --red: `grd evidence <An> --red --stub <commit>`');
    if (a.flags.red) {
      const rec = runProofRed(root, dir, { pr: pr.id, base, ask, depDirs: readConfig(root).depDirs, stub: a.flags.stub });
      print(rec.tail);
      if (rec.exit === 0) {
        print(`${askId}: the proof PASSED on the base (${short(rec.base)}) with this PR's tests: it does not prove the change. Make it fail when ${askId} is broken`);
        process.exitCode = 1;
      } else print(`${askId}: seen failing on the base (${short(rec.base)}${rec.stub ? ` with the skeleton ${short(rec.stub)}` : ''}, exit ${rec.exit}): the proof can tell the change apart`);
      return;
    }
    const cmd = a.rest?.length ? joinCommand(a.rest) : ask.proof;
    if (!cmd) fail(`${askId} has no proof in the plan`);
    const { rec, out } = runEvidence(root, dir, pr.id, askId, cmd);
    print(out.split('\n').slice(-15).join('\n'));
    print(`${askId}: exit ${rec.exit} at ${short(rec.sha)}${rec.cached ? ' (reused: it passed at this commit before)' : ''}${rec.dirty ? ' (uncommitted: commit and run again before finish)' : ''}`);
    if (rec.wrote.length) print(`note: the proof writes files git sees (${rec.wrote.join(', ')}): gitignore them, or finish will see a dirty tree`);
    if (rec.cmd !== ask.proof) print(`note: the plan's proof${ask.planProof ? ` for ${pr.id}` : ''} is \`${ask.proof}\`; finish only counts that one`);
    if (rec.exit !== 0) process.exitCode = 1;
  },

  async prove(root) {
    const { dir } = currentFeature(root);
    const config = readConfig(root);
    const { pr, asks } = prContext(root, dir);
    if (isDirty(root)) fail('commit your work first: proofs and checks count only on committed code');
    const sha = git(root, ['rev-parse', 'HEAD']);
    // A library's artifact is built from HEAD before any proof or check runs, so none of them sees an older build.
    const library = libraryRecipe(root);
    const build = library ? buildArtifact(root, dir, library) : null;
    if (build) {
      const problem = buildProblem(build);
      print(problem ? `build: ${problem}` : `build: ok at ${short(build.sha)} (${build.seconds}s)  \`${build.cmd}\``);
      if (problem) {
        process.exitCode = 1;
        return print(`nothing else ran at ${short(sha)}: ${build.exit !== 0 ? 'the build FAILED' : 'the build does not count'}`);
      }
    }
    const checks = configuredChecks(config);
    // Each distinct command (exact string, trimmed) runs once, at most prove.jobs at a time; a pass at this commit is
    // reused. The first item that names a command owns the run; every other item naming it is credited from that run.
    const key = (cmd) => cmd.trim();
    const firsts = new Map();
    for (const [item, cmd] of [...asks.map((x) => [x.id, x.proof]), ...checks.map((c) => [c.kind, c.cmd])]) if (!firsts.has(key(cmd))) firsts.set(key(cmd), item);
    const cmds = [...firsts.keys()];
    const started = Date.now();
    const results = await limit(Number(config.prove.jobs) || 1, cmds.map((cmd) => async () => {
      const hit = cachedRun(root, dir, sha, cmd);
      if (hit) return [cmd, { ...hit, sha }];
      const t = Date.now();
      const r = await shAsync(cmd, { cwd: root });
      const seconds = Math.round((Date.now() - t) / 1000);
      saveRun(root, dir, sha, cmd, r, seconds);
      return [cmd, { ...r, sha, seconds }];
    }));
    const given = new Map(results);
    const wrote = dirtyFiles(root);
    const how = (rec) => (rec.credited ? ` (${creditNote(rec.credited)})` : rec.cached ? ' (reused: passed at this commit before)' : ` (${rec.seconds}s)`);
    for (const x of asks) {
      const first = firsts.get(key(x.proof));
      const { rec } = runEvidence(root, dir, pr.id, x.id, x.proof, { given: given.get(key(x.proof)), wroteAfter: wrote, credited: first !== x.id ? first : null });
      print(`${x.id}: exit ${rec.exit}${how(rec)}  \`${x.proof}\``);
      if (rec.exit !== 0) process.exitCode = 1;
    }
    if (checks.length) {
      const { rec } = runChecks(root, dir, pr.id, config, given, firsts);
      for (const r of rec.results) print(`${r.kind}: exit ${r.exit}${how(r)}  \`${r.cmd}\``);
      if (!rec.ok) process.exitCode = 1;
    } else print(`checks: none configured${config.check.none ? ` (${config.check.none})` : ''}`);
    if (asks.some((x) => x.verify?.cmd)) {
      const v = runVerify(root, dir, pr.id, asks, { build });
      if (v.buildFailed) {
        print(`verify: ${buildProblem(v.build)}`);
        process.exitCode = 1;
      } else if (v.down) {
        print(`verify: ${doctorAdvice(v.recipe, { built: !!v.build })}`);
        process.exitCode = 1;
      } else for (const r of v.results) {
        print(`${r.ask} verify: exit ${r.exit} (${r.seconds}s)  \`${r.cmd}\``);
        if (r.exit !== 0) process.exitCode = 1;
      }
    }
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
    if (!a.rest?.length) fail('grd redfirst --expect "<msg>" [--tests a,b] [--stub <commit>] -- <test command>, or grd redfirst skip --why "..."');
    const { dir } = currentFeature(root);
    const { pr, base } = prContext(root, dir);
    const { rec, baseOut, headOut } = runRedFirst(root, dir, {
      pr: pr.id, base, cmd: joinCommand(a.rest), expect: a.flags.expect,
      tests: a.flags.tests ? a.flags.tests.split(',').map((s) => toRepoPath(root, s.trim())) : null, depDirs: readConfig(root).depDirs,
      stub: a.flags.stub,
    });
    const skeleton = rec.stub ? ` with the skeleton ${short(rec.stub)} (${rec.stubFiles.length} file${rec.stubFiles.length === 1 ? '' : 's'})` : '';
    print(`base ${short(rec.base)}${skeleton}: exit ${rec.baseExit}, message ${rec.baseMatched ? 'found' : 'NOT found'}`);
    print(`head ${short(rec.sha)}: exit ${rec.headExit}`);
    if (!rec.ok) {
      if (rec.baseExit === 0) print('the new tests pass without the change: they do not test it');
      else if (!rec.baseMatched) {
        print(`the tests fail on the base, but not with "${rec.expect}". Last base lines:\n${baseOut.split('\n').slice(-20).join('\n')}`);
        if (!rec.stub) print('a missing module or a compile error is not a red: when the new code cannot compile at the base, commit the tests with a skeleton (the new API with naive bodies) and pass --stub <that commit>');
      }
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
        const state = readState(dir);
        if (!needsPreMortem(state)) fail(`${state.fix ? 'a bug fix' : 'light mode'} has no plan pre-mortem`);
        if (!planReviewProblem(dir, readConfig(root)) && startedPrs(state).length)
          fail('the plan review is done and frozen: a PR has started. Plan edits reach the reviewer through the PR rounds; an ask or PR added since needs the owner\'s yes (`grd plan accept-scope`)');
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
      const state = readState(dir);
      const round = await runReviewer(dir, scope, config, root, { panel: !state.light && !state.fix });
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
    pr(root, argv) {
      const a = parseArgs(argv);
      const r = teammatePrompt(root, a._[0], { repo: a.flags.repo });
      print(`PR #${a._[0]} ${r.title}: round ${r.n}${r.recheck ? ' (a re-check of the changes since the last round)' : ''}${r.large ? ', a large PR: the reviewer maps it first and reviews the riskiest slice' : ''}\nprompt ${r.ask}\nGive it to a reviewer (a second model for a big or risky PR) and save the reply as ${path.join(r.dir, 'findings.md')}. Draft the comments locally: nothing is posted until the owner says so.`);
    },
  }),

  check(root) {
    const { dir } = currentFeature(root);
    const { pr } = prContext(root, dir);
    const { rec, results } = runChecks(root, dir, pr.id, readConfig(root));
    for (const r of results) {
      print(`${r.kind}: \`${r.cmd}\` exit ${r.exit} (${r.credited ? creditNote(r.credited) : `${r.seconds}s`})`);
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
      if (done.length >= config.polish.passes)
        fail(`${done.length} of ${config.polish.passes} polish passes are done: that is the limit. Measure what is left instead of nudging it, then \`grd shots --final\``);
      const n = done.length + 1;
      const total = config.polish.passes;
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
    print(`\n${formatOpen(openForYou(root, dir))}`);
  },

  verify: sub('verify', {
    run(root) {
      const { dir } = currentFeature(root);
      const { pr, asks } = prContext(root, dir);
      const manual = asks.filter((x) => x.verify?.manual);
      for (const m of manual) manualVerify(dir, pr.id, m);
      if (!asks.some((x) => x.verify?.cmd)) return print(manual.length ? `only manual checks: ${manual.map((m) => m.id).join(', ')} wait for the owner (\`grd open\`)` : `${pr.id}: no ask has a Verify line`);
      const v = runVerify(root, dir, pr.id, asks);
      if (v.buildFailed) fail(buildProblem(v.build));
      if (v.build) print(`build: ok at ${short(v.build.sha)} (${v.build.seconds}s)  \`${v.build.cmd}\`${v.build.dirty ? ' (uncommitted: commit and run again before finish)' : ''}`);
      if (v.down) fail(doctorAdvice(v.recipe, { built: !!v.build }));
      print(`doctor: ok at ${short(v.doctor.sha)}${v.doctor.dirty ? ' (uncommitted: commit and run again before finish)' : ''}`);
      for (const r of v.results) print(`${r.ask}: exit ${r.exit} (${r.seconds}s)  \`${r.cmd}\`${r.exit ? `  see ${path.join(dir, r.log)}` : ''}`);
      if (manual.length) print(`waiting on the owner: ${manual.map((m) => `${m.id} (${m.verify.manual})`).join('; ')}`);
      if (v.results.some((r) => r.exit !== 0)) process.exitCode = 1;
    },
    init(root, argv) {
      const a = parseArgs(argv);
      const kind = a.flags.kind === undefined ? 'app' : a.flags.kind;
      const file = initRecipe(root, kind);
      if (kind === 'library') print(`wrote ${file}: fill in launch (the build command) and doctor (a check that the artifact exists), then commit it. Each Verify is a script that loads the built artifact through the host its users use`);
      else print(`wrote ${file}: fill in launch and doctor at least, then commit it. Every worktree and teammate starts the app the same way`);
    },
    doctor(root) {
      const { dir } = currentFeature(root);
      const { rec, recipe } = runDoctor(root, dir);
      if (rec.exit !== 0) fail(`${doctorAdvice(recipe)}\n${rec.tail}`);
      print(`doctor: ok (\`${rec.cmd}\`)`);
    },
    red(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      const { pr, asks } = prContext(root, dir);
      const ask = asks.find((x) => x.id === a._[0]);
      if (!ask) fail(`grd verify red <An> --why "..." (asks of ${pr.id}: ${asks.map((x) => x.id).join(', ')})`);
      const rec = verifyRed(root, dir, pr.id, ask, a.flags.why);
      print(`${ask.id}: seen failing with the feature off (${rec.why}), exit ${rec.exit}. Switch the feature back on before \`grd verify\``);
    },
    manual(root, argv) {
      const a = parseArgs(argv);
      const { dir } = currentFeature(root);
      const { pr, asks } = prContext(root, dir);
      const ask = asks.find((x) => x.id === a._[0]);
      if (!ask) fail(`grd verify manual <An> [--done "<what you saw>"]`);
      const rec = manualVerify(dir, pr.id, ask, a.flags.done);
      print(rec.done ? `${ask.id}: checked by the owner: ${rec.done.what}` : `${ask.id}: waiting for the owner: ${rec.steps}`);
    },
  }, 'run'),

  block: sub('block', {
    add(root, argv) {
      const a = parseArgs(argv);
      const b = addBlock(root, a._.join(' '), a.flags.why);
      print(`${b.id} BLOCKING since ${b.ts} (${b.why}): ${b.question}\nFinish every piece of work that does not depend on it, then stop. It is first on the Open for you list.`);
    },
    list(root) {
      const all = readBlocks(root);
      if (!all.length) return print('no blockers');
      for (const b of all) print(`${b.id} [${b.resolved ? `resolved: ${b.resolved.answer}` : `OPEN since ${b.ts}`}] (${b.why}) ${b.question}`);
    },
    resolve(root, argv) {
      const [id, ...answer] = argv;
      const b = resolveBlock(root, id, answer.join(' '));
      print(`${b.id} resolved: ${b.resolved.answer}`);
    },
  }, 'add'),

  open(root) {
    const cur = fs.existsSync(path.join(gdDir(root), 'current')) ? currentFeature(root).dir : null;
    print(formatOpen(openForYou(root, cur)));
  },

  budget(root, argv) {
    const a = parseArgs(argv);
    const { dir } = currentFeature(root);
    if (a.flags.until) print(`budget: ${budgetLine(setBudget(dir, parseTime(a.flags.until)))}`);
    else print(`budget: ${budgetLine(budgetInfo(readState(dir)))}`);
  },

  go(root) {
    const { dir } = currentFeature(root);
    const r = go(dir, { planReviewProblem: needsPreMortem(readState(dir)) ? planReviewProblem(dir, readConfig(root)) : null });
    print(`go recorded at ${r.ts} (plan ${r.planHash}). Away mode is on until ${r.away.until}: questions are decided by the plan's Decision policy and listed, not asked. ${budgetLine(r.budget)}`);
    if (!hooksInstalled()) print('warning: the away hooks are not installed, so nothing enforces away mode: `scripts/install.sh --hooks` in the grounded repo');
    print(`next: ${readPlan(dir).prs.filter((p) => !p.after.length).map((p) => p.id).join(', ')} can start now, each on its own branch and worktree`);
  },

  park(root, argv) {
    const a = parseArgs(argv);
    const { dir } = currentFeature(root);
    const r = park(dir, a._[0], { why: a.flags.why, question: a.flags.question });
    print(`${a._[0]} parked. Leave a stub or a flag that is off, give the stub its own Verify (it must not crash), and carry on with the other PRs.`);
    if (r.cap) print(`cap reached (${r.cap}): wrap up now. No new PRs: finish or flag off what is half done, then \`grd report\``);
  },

  audit(root) {
    const { dir } = currentFeature(root);
    const r = audit(root, dir, { finished: finishedPrs(dir) });
    print(fs.readFileSync(r.file, 'utf8'));
    print(`prompt for the auditor ${r.askFile}\nGive it to a reviewer on another model and save its reply next to it as audit-${r.n}-findings.md. Fix what drifted, or log why it stands with grd decide.`);
  },

  report(root) {
    const { dir } = currentFeature(root);
    const r = report(root, dir, { finished: finishedPrs(dir) });
    print(r.text);
    print(`\nreport saved: ${r.file}`);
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
