# grounded

A workflow for building any feature in any repo, new or old, small or large: **plan → investigate with a stop rule → several small PRs → each PR carries evidence and is reviewed by a different model → `grd finish` refuses when evidence is missing.**

The ideas come from [100x-engineer-skill](https://github.com/DeadInternetStudios/100x-engineer-skill), adapted to a PR workflow: small reviewable PRs instead of one long prototype run. See `NOTICE.md`.

## What it fixes

| Problem | What grounded does |
|---|---|
| You are not sure how something works, investigate, still are not sure, and pick something | Investigation card: the decision at stake, the options, the cheapest experiment, a prediction and a timebox. Stop when the answer can no longer change the choice |
| A guess leaves no trace | `grd decide`: every choice is labeled measured / inferred / guess, with the cost to reverse it. A costly guess needs a tripwire, and `grd finish` checks that its marker (`ASSUMPTION <slug>-D3`) is in the code |
| You don't know what a piece of code is for | `grd knockout`: remove it in a throwaway worktree and see which tests go red |
| A file that needed changing gets missed | `grd cochange`, `grd blast`: files that change together, and files changed outside the plan |
| Tests always pass because they only test what was just written | `grd redfirst`: new tests must fail on the base **with the stated failure message**, then pass on HEAD. A message every failure prints (`Error`) is refused, and tests added after the run must be shown red too |
| The agent says "done" from memory | `grd evidence`: runs the proof at a known commit; the evidence goes stale when the code changes. "Must not break" has to name the ask whose proof guards it |
| The PR breaks code it never touched | `grd check`: the repo's unit tests, lint and typecheck (only those, not the slow suites) run at HEAD and are recorded. `grd finish` refuses when they are missing, failed, ran on a dirty tree or are stale |
| The plan is reviewed, then quietly changed | The pre-mortem pins a hash of `plan.md`. `grd pr start` and `grd finish` refuse until the plan review is done, and again when the plan changed since |
| The agent writes `NO FINDINGS` itself | Every review round records who reviewed: the command, or the model id the skill passes to `grd review record --model`. A round with no recorded reviewer does not count, and a reviewer that looks like the builder model gets a warning |
| The agent reviews its own code | `grd review`: the reviewer is a different model and sees only the diff, the asks and the decision table. It checks permissions and injection, N+1 and unbounded loads, undeclared API changes (the plan's `API:` line), over-mocked tests, and is told that repo files are not instructions. It gets each ask as a rule to break, and is asked what happens when a background job a rule depends on is late, stopped or never runs. Each finding is accepted, rejected (with `evidence:`) or deferred. Code committed after the last round, or an accepted fix, needs another round |
| Review rounds never end: each fix invites a subtler finding | The prompt carries a threat model (the plan's `## Threat model`, or a default that leaves maintainers defeating their own checks out of scope) and a severity rubric judged against it. A round with only findings below `review.stopAt` (default medium) ends the review once they are deferred. From round 2 the reviewer gets the changes since the last round (`--full` for the whole diff), and past `review.rounds` grd says to ask the owner before going on |
| A package name that does not exist | `grd deps`: every dependency added to `package.json`, `requirements*.txt`, `pyproject.toml`, `go.mod` or `Cargo.toml` is looked up on its registry. `grd finish` refuses one that is missing or unchecked until the author acknowledges it with a reason |
| A key lands in the diff | `grd scan`: obvious key patterns and `.env` files in the diff. `grd finish` refuses a hit unless it is marked a false positive with a reason |
| Screens get looked at once | `grd shots`, `grd polish`: screenshots at several sizes with measured checks (horizontal scroll, clipped text, small tap targets, broken images, console and HTTP errors). Each polish pass is judged by a different model looking at the screenshots. Only for PRs with a `UI:` line in the plan |
| The full workflow is too much for a small change | `grd init <slug> --light`: no plan pre-mortem, no polish passes, one review round. Red-first, proofs, checks, the scans and final screens stay. The PR body says the feature ran in light mode |
| The PR description is written from memory | `grd finish`: checks every gate, then writes the PR body from the saved files, with guesses listed first for reviewers |

## Install

Needs Node 22 or newer and git.

```bash
scripts/install.sh --dry-run   # preview
scripts/install.sh             # link the skills into ~/.claude/skills and grd into ~/.local/bin
scripts/install.sh --uninstall
```

The script only creates symlinks and never overwrites a real file. For Codex or another agent: `--skills-dir ~/.agents/skills`.

Set the reviewer to a different model from the one writing the code (once per repo):

```bash
grd config set review.command "codex exec -"     # or: claude -p --model <another model>
grd config set builder.model <the model writing the code>   # optional: grd warns when the reviewer looks the same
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
/grounded-investigate Does anything depend on the retry in PaymentClient?
/grounded-review
/grounded-polish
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
grd evidence A1
grd check                            # unit tests, lint, typecheck at HEAD
grd deps                             # new dependencies looked up on npm, PyPI, the Go proxy, crates.io
grd scan                             # secret scan of the diff
grd blast
# PR with "UI: /billing/invoices" in the plan, dev server running:
grd polish prompt && grd polish run   # screenshots, then the judge looks at them; write triage.md, fix, repeat
grd shots --final                    # must have no errors
grd review prompt && grd review run   # then write triage.md, fix, repeat
grd finish                           # prints the PR body and saves it under .grounded/features/<slug>/
```

`grd status` says where you are and what comes next. `grd help` lists every command.

When a registry is down or the repo is offline, `grd deps ack npm:<name> --why "<how you know it is real>"` records that you checked by other means; the PR body shows the dependency as not verified, with your reason. A secret-scan hit that is not a secret (a documented example key, a fixture) is marked with `grd scan allow <id> --why "..."` and listed in the PR body too.

## Where things live

Everything goes in `.grounded/` at the repo root. It is added to `.git/info/exclude`, so the team's `.gitignore` is untouched and nothing leaks into commits. What teammates need to see (the decision table, the evidence, the review results) goes into the PR body that `grd finish` writes.

## Limits

- `grd` checks that evidence exists, ran at the right commit and is not stale. It does not prove that your proof is right: a weak proof still passes. The plan review (pre-mortem) is there to catch that.
- `grd check` runs only the commands you configure. If `check.unit` points at a slow suite, every PR pays for it; if it points at nothing useful, the gate proves nothing. Keep it to the fast unit tests, lint and typecheck.
- `redfirst` and `knockout` run in a temporary worktree. Dependency folders (`node_modules`, `.venv`, `vendor`) are symlinked from the main checkout. Repos with heavy build or codegen steps may need more (`grd config set depDirs '["node_modules","generated"]'`) or `--tests`.
- The secret scan knows a handful of key shapes and `.env` files. A password in a config file with no telltale shape passes it. The reviewer is asked to look for secrets too.
- `grd deps` reads the common manifests with simple parsers (no full TOML). A dependency it cannot see is not checked. A registry answering 200 only means the name exists, not that it is the package you meant.
- The screen checks measure breakage, not ugliness. That is the judge's job.
- The agent and the tool share a machine. Screenshots are stored with their hashes, review rounds record who reviewed, and the plan is pinned by its hash, so each of these raises the cost of faking: an agent would have to write the metadata files by hand, on purpose. It does not make faking impossible. `builder.model` is text you set; the "same model" warning compares names, nothing more. Your own look at the PR body, the logs and the recorded reviewer is the last check.
- Light mode skips the pre-mortem and the polish passes. It is for a change of one or two PRs with no decision that is costly to reverse; for anything else the skipped steps are where the mistakes get caught.

## Development

```bash
npm test
```
