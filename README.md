# grounded

A workflow for the daily work of an engineer with a coding agent, in any repo: **size the work by how hard it is to undo → plan → investigate with a stop rule → small PRs → each PR is verified on the real surface, carries evidence and is reviewed by a different model → `grd finish` refuses when evidence is missing.** The agent never stalls on a question it can decide: it decides, logs it, and lists it under "Open for you".

The ideas come from [100x-engineer-skill](https://github.com/DeadInternetStudios/100x-engineer-skill) and [pstack](https://github.com/cursor/plugins/tree/main/pstack), adapted to a PR workflow. See `NOTICE.md`.

## The skills

| Skill | For |
|---|---|
| `/grounded` | A feature, sized S, M or L by undo cost: S needs no grd, M is light mode, L gets the investigation and the pre-mortem |
| `/grounded-fix` | A bug, a slow path or a security hole: one loop with three kinds of proof (a failing test, a baseline number, a PoC). "Diagnose only" stops before the fix |
| `/grounded-review` | Your own PR (rounds by another model that end on their own), or `/grounded-review <PR#>` for a teammate's PR: read-only, a verdict, must-fix items proven by a run, comments drafted, nothing posted until you say so |
| `/grounded-refactor` | Change the shape, keep the behavior: one fixed ask, a differential check, revert when it is not simpler |
| `/grounded-explain` | How does X work, or why is it like this: a 3-line answer first, code walk, diagrams that build up, history only for a why |
| `/grounded-think` | Brainstorm an idea, feature, architecture or refactor: framing with guesses filled in, real options, a pick, then it waits for your go |
| `/grounded-yolo` | A feature or a whole app built hands-off after one go on the plan: a written decision policy, hard stops that park work, a budget, drift audits, a final report |
| `/grounded-investigate` | A decision that depends on something you are not sure of: a card with a stop rule and a timebox |
| `/grounded-polish` | Screens of a PR with a `UI:` line, as part of Verify: at most 2 passes judged by another model |
| `/away`, `/here` | Tell the agent you left (it decides instead of asking) or came back (it catches you up) |

Every skill reads `skills/grounded/shared/rules.md` (claim labels, the ask test, sizes, Open for you, writing rules) and loads short principles from `skills/grounded/principles/` at the step that needs them.

## What it fixes

| Problem | What grounded does |
|---|---|
| You are not sure how something works, investigate, still are not sure, and pick something | Investigation card: the decision at stake, the options, the cheapest experiment, a prediction and a timebox. Stop when the answer can no longer change the choice |
| A guess leaves no trace | `grd decide`: every choice is labeled measured / inferred / guess, with the cost to reverse it. A costly guess needs a tripwire, and `grd finish` checks that its marker (`ASSUMPTION <slug>-D3`) is in the code |
| You don't know what a piece of code is for | `grd knockout`: remove it in a throwaway worktree and see which tests go red |
| A file that needed changing gets missed | `grd cochange`, `grd blast`: files that change together, and files changed outside the plan |
| Tests always pass because they only test what was just written | `grd redfirst`: new tests must fail on the base **with the stated failure message**, then pass on HEAD. A message every failure prints (`Error`) is refused, and tests added after the run must be shown red too. New code the base cannot compile: commit the tests with a skeleton (the new API with naive bodies), and `--stub <that commit>` puts its code in at the base, so the tests fail on behavior, not on a missing module |
| Agents write tests because tests are asked for, not because they pin anything | No test is better than a bad one: the reviewer rates a test that adds nothing as low, and a missing test is a finding only when it comes with a run that breaks the behavior. A PR with no new behavior skips red-first with `grd redfirst skip --why`, refused when the PR adds a test file |
| The agent says "done" from memory | `grd evidence`: runs the proof at a known commit; the evidence goes stale when the code changes. "Must not break" has to name the ask whose proof guards it. A PR whose branch cannot run an ask's proof carries its own (`Proof A3:` in its plan entry) |
| Every proof and check runs again after each review round | `grd prove`: every proof and check of the PR, once, at the final commit, while the reviewer works. Items that name the exact same command (a proof and check.unit both `core/check.sh all`) run it once: the others are credited from that run, pass or fail, and the PR body says so. One that passed at this commit before is not run again |
| The PR breaks code it never touched | `grd check`: the repo's unit tests, lint and typecheck (only those, not the slow suites) run at HEAD and are recorded. `grd finish` refuses when they are missing, failed, ran on a dirty tree or are stale |
| The plan review grows the plan: each round adds an ask | The pre-mortem is one round and one check of its fixes, told to fix the plan before growing it. The first plan round fixes the scope: an ask or PR added after it needs the owner's yes (`grd plan accept-scope --why`) before `grd pr start` and `grd finish` pass |
| The agent writes `NO FINDINGS` itself, or the builder's model reviews itself | Every review round records who reviewed: the command, or the model id the skill passes to `grd review record --model`. A round with no recorded reviewer does not count, and a reviewer that looks like `builder.model` is refused before it runs (unless the owner sets `review.sameModelOk` with a reason, which the PR body shows). `review.panel` runs several models side by side for a full round |
| The agent reviews its own code | `grd review`: the reviewer is a different model and sees only the diff, the asks and the decision table. It checks permissions and injection, N+1 and unbounded loads, undeclared API changes (the plan's `API:` line), over-mocked tests, and is told that repo files are not instructions. It gets each ask as a rule to break, and is asked what happens when a background job a rule depends on is late, stopped or never runs. A medium or high finding needs a `Run:` line (the command or input that shows it) or it counts as low. Each finding at or above the bar is accepted, rejected (with `evidence:`) or deferred |
| Review rounds never end: each fix invites a subtler finding | The prompt carries a threat model (the plan's `## Threat model`, or a default that leaves maintainers defeating their own checks out of scope) and a severity rubric judged against it. Findings below `review.stopAt` (default medium) need no triage and become follow-ups. Round 2 onward is a fix check: the reviewer sees its findings, your answers and the changes since, and may raise only highs. `review.rounds` is a hard limit (a high fix still gets its check), and the PR body names fixes that were not re-reviewed. When the same ask draws accepted findings two rounds in a row, grd stops for the premise: narrow the ask or log why it stands |
| A package name that does not exist | `grd deps`: every dependency added to `package.json`, `requirements*.txt`, `pyproject.toml`, `go.mod` or `Cargo.toml` is looked up on its registry. `grd finish` refuses one that is missing or unchecked until the author acknowledges it with a reason |
| A key lands in the diff | `grd scan`: obvious key patterns and `.env` files in the diff. `grd finish` refuses a hit unless it is marked a false positive with a reason |
| Screens get looked at once | `grd shots`, `grd polish`: screenshots at several sizes with measured checks (horizontal scroll, clipped text, small tap targets, broken images, console and HTTP errors). Each polish pass is judged by a different model looking at the screenshots. Only for PRs with a `UI:` line in the plan |
| The full workflow is too much for a small change | `grd init <slug> --light`: no plan pre-mortem, no polish passes, one review round. Red-first, proofs, checks, the scans and final screens stay. The PR body says the feature ran in light mode |
| The PR description is written from memory, or is too long to read | `grd finish`: checks every gate, then writes a PR body of at most 40 lines from the saved files (verification, guesses for reviewers, how review ended) and a separate evidence file with the full tables, to post as a PR comment |
| Independent PRs wait in line | A PR names the PRs it needs with `After:`, and `grd pr start` bases it on that PR's branch; the rest can be built at once, each in its own worktree. grd keeps one state per branch, shared across worktrees, and `grd status` lists what can start now |
| The flow stops on a question whose answer was obvious, until you come back | The ask test: what a senior engineer would pick 9 times in 10 is decided, logged with `grd decide`, and listed under Open for you (`grd open`). Only an irreversible or outward action, product direction with no default, or a real contradiction may wait, and only as a `grd block` row. In away mode (`grd away`) two hooks enforce it: the question popup is refused, and a turn may not end on a question unless a blocker was recorded |
| Tests pass, the feature is broken | Verify on the real surface: an ask a user reaches gets a `Verify:` line (a request to the running app, the CLI on a real input, a Playwright flow, one e2e spec, or a manual step for you). `grd verify` runs the recipe's doctor first, refuses a plain test runner as a Verify, and a PR with a `UI:` line or an HTTP or CLI `API:` line needs one. The recipe (`grounded-verify.json`) is committed, so every worktree starts the app the same way. A library or engine with no server uses `grd verify init --kind library`: the build, a check that the artifact exists, and Verify scripts that load it through the host its users use |
| A check that would pass anyway | Seen failing once: `grd evidence <An> --red` runs the proof on the base with the PR's tests, `grd verify red <An>` runs the Verify with the feature off. A hands-off run refuses a check nobody saw fail; with the owner it is a warning |
| A plan you did not quite mean | `## In my words` is required: the agent restates the goal, and you strike what is wrong at the checkpoint. A plan that touches a migration, job, worker or queue needs a `Runs twice:` answer |
| Bug fixes get the full feature ceremony | `grd fix <slug> --repro "<cmd>"`: one PR whose proof is the reproduction, no pre-mortem |
| Unattended runs drift, fake progress or run forever | `grd init --yolo` adds a Decision policy, Hard stops and Grants to the plan. `grd go` freezes the plan as it is at the owner's go; `grd audit` and `grd report` list every ask cut or weakened since. `grd budget` is a clock the agent can read: at 80% `grd pr start` refuses new PRs. `grd park` parks a PR that needs a hard stop, capped, and parking the main path ends the run |
| Review of a teammate's PR has no shape | `grd review pr <n>` gathers the PR through gh (body, CI, threads, diff, a size gate) and writes a read-only prompt; a second run checks only what changed |
| A PR body that reads as generated | `grd finish` lints the body for dashes and words unslop cuts, and sends you back to the plan line they came from |

## Install

Needs Node 22 or newer and git.

```bash
scripts/install.sh --dry-run   # preview
scripts/install.sh             # link the skills into ~/.claude/skills and grd into ~/.local/bin
scripts/install.sh --uninstall
```

The script only creates symlinks and never overwrites a real file. For Codex or another agent: `--skills-dir ~/.agents/skills`.

Away mode is enforced by two Claude Code hooks. They do nothing while you are here:

```bash
scripts/install.sh --hooks      # adds them to ~/.claude/settings.json (a backup is kept next to it)
scripts/install.sh --uninstall  # removes the links and the hooks
```

Set the reviewer to a different model from the one writing the code (once per repo):

```bash
grd config set review.command "codex exec -"     # or: claude -p --model <another model>
grd config set builder.model <the model writing the code>   # grd refuses a reviewer that looks the same
grd config set review.panel '["codex exec -","claude -p --model <another model>"]'   # optional: several reviewers at once
```

Without `review.command`, the `grounded-review` skill runs the reviewer as a subagent on another model and records its model id with `grd review record --model <id>`.

Tell grd the repo's fast checks. Only the unit tests, lint and typecheck: the integration and e2e suites stay in CI.

```bash
grd config set check.unit "npm test"             # or: pytest tests/unit, go test ./..., cargo test
grd config set check.lint "npm run lint"         # optional
grd config set check.typecheck "npx tsc --noEmit"   # optional
grd config set check.none "prototype, no test runner yet"   # a repo with none; the PR body shows this
```

Screens are only needed for PRs that change UI:

```bash
grd browsers                                    # install Playwright + Chromium once, into the grounded folder
grd config set ui.baseUrl http://localhost:3000
grd config set polish.command "<another model that can read image files>"   # optional
```

## Use

In Claude Code:

```text
/grounded Add CSV export of invoices to the billing page
/grounded-fix Refunds are counted twice when the webhook retries
/grounded-review 1234
/grounded-explain How does the credit expiry work?
/grounded-think Should exports run in a queue?
/grounded-yolo Build the visitor-pays flow from the spec in docs/visitor-pays.md
/away 18:30
/here
```

A full loop by hand, to see what the skills do:

```bash
grd init invoice-export --title "Invoice CSV export"    # add --light for a one or two PR change with nothing costly to reverse
$EDITOR "$(grd plan path)"           # goal, asks with Proof, riskiest unknown, PRs with Files (and API: for contract changes)
grd plan check
grd review prompt --plan && grd review run --plan    # pre-mortem of the plan; pr start refuses until it is done

git checkout -b invoice-export/pr1
grd pr start PR1
grd investigate open "Are totals computed before or after tax?"
grd knockout src/billing/total.ts:40-52 -- npm test
grd investigate close I1 --answer "after tax: test tax_total went red" --changed yes
grd decide add "Round each line, not the total" --why "..." --confidence guess --reverse costly --tripwire "warn log in exportCsv when totals differ"
# grd prints the marker ASSUMPTION invoice-export-D1: put it in that log line
# write tests (with a distinct failure message) and code, commit
grd redfirst --expect "CSV_TOTAL_MISMATCH" -- npm test -- invoice
grd evidence A1                      # one proof, while you build
grd deps                             # new dependencies looked up on npm, PyPI, the Go proxy, crates.io
grd scan                             # secret scan of the diff
grd blast
# PR with "UI: /billing/invoices" in the plan, dev server running:
grd polish prompt && grd polish run   # screenshots, then the judge looks at them; write triage.md, fix, repeat
grd shots --final                    # must have no errors
grd review prompt && grd review run   # round 1: the whole change. Write triage.md, fix, commit
grd prove                            # every proof and check once at HEAD; run it while the reviewer works
grd review prompt && grd review run   # round 2: a fix check, only if round 1 accepted something
grd finish                           # prints the PR body, saves it and the evidence file under .grounded/features/<slug>/
```

Two independent PRs at once (neither has an `After:` line):

```bash
git worktree add ../invoice-export-pr2 -b invoice-export/pr2 main
cd ../invoice-export-pr2 && grd pr start PR2
```

`grd status` says where you are and what comes next. `grd help` lists every command.

When a registry is down or the repo is offline, `grd deps ack npm:<name> --why "<how you know it is real>"` records that you checked by other means; the PR body shows the dependency as not verified, with your reason. A secret-scan hit that is not a secret (a documented example key, a fixture) is marked with `grd scan allow <id> --why "..."` and listed in the PR body too.

## Where things live

Everything goes in `.grounded/` at the repo root. It is added to `.git/info/exclude`, so the team's `.gitignore` is untouched and nothing leaks into commits. What teammates need to see goes into the PR body that `grd finish` writes (short) and the evidence file next to it (the decision table, proofs, review rounds, follow-ups). Git worktrees of the same repo share one `.grounded/`, with one PR state per branch.

## Limits

- `grd` checks that evidence exists, ran at the right commit and is not stale. It does not prove that your proof is right: a weak proof still passes. The plan review (pre-mortem) is there to catch that.
- `grd check` runs only the commands you configure. If `check.unit` points at a slow suite, every PR pays for it; if it points at nothing useful, the gate proves nothing. Keep it to the fast unit tests, lint and typecheck.
- `redfirst` and `knockout` run in a temporary worktree. Dependency folders (`node_modules`, `.venv`, `vendor`) are symlinked from the main checkout. Repos with heavy build or codegen steps may need more (`grd config set depDirs '["node_modules","generated"]'`) or `--tests`.
- The secret scan knows a handful of key shapes and `.env` files. A password in a config file with no telltale shape passes it. The reviewer is asked to look for secrets too.
- `grd deps` reads the common manifests with simple parsers (no full TOML). A dependency it cannot see is not checked. A registry answering 200 only means the name exists, not that it is the package you meant.
- The screen checks measure breakage, not ugliness. That is the judge's job.
- The agent and the tool share a machine. Screenshots are stored with their hashes, review rounds record who reviewed and at which commit, and the plan's first reviewed scope is kept, so each of these raises the cost of faking: an agent would have to write the metadata files by hand, on purpose. It does not make faking impossible. `builder.model` is text you set; the "same model" refusal compares names, nothing more. Your own look at the PR body, the logs and the recorded reviewer is the last check.
- Review ends at `review.rounds` even when the last round accepted a medium: that fix goes out without another look, and the PR body says so. Raise the limit for a feature where that is not acceptable.
- A finding without a `Run:` line counts as low, so a real bug the reviewer could not show in a run can slip through as a follow-up. Read the follow-ups in the evidence file.
- `grd prove` runs commands one at a time by default. `prove.jobs` runs them side by side; only set it when they share no port, database or temp folder. Parallel PRs in worktrees share the decision table (writes are locked) but not the dev server or the database: that is yours to keep apart.
- Away mode is a flag the hooks read. The question detector reads the last paragraph of the agent's message; a question phrased as a statement passes it. `grd block` is cheap to write: what keeps it honest is that every blocker is listed first in Open for you and in the report.
- `grd verify red` and `grd evidence --red` record that a check failed once; they cannot tell how the feature was switched off. The reason is recorded with the run for you to read.
- `grd audit` and `grd report` diff the plan against the copy taken at `grd go`. Work done outside the plan does not show there: `grd blast` lists it per PR.
- Light mode skips the pre-mortem and the polish passes. It is for a change of one or two PRs with no decision that is costly to reverse; for anything else the skipped steps are where the mistakes get caught.

## Development

```bash
npm test
```
