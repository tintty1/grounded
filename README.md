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
| Tests always pass because they only test what was just written | `grd redfirst`: new tests must fail on the base **with the stated failure message**, then pass on HEAD |
| The agent says "done" from memory | `grd evidence`: runs the proof at a known commit; the evidence goes stale when the code changes. "Must not break" has to name the ask whose proof guards it |
| The agent reviews its own code | `grd review`: the reviewer is a different model and sees only the diff, the asks and the decision table. Each finding is accepted, rejected (with `evidence:`) or deferred. Code committed after the last round, or an accepted fix, needs another round |
| Screens get looked at once | `grd shots`, `grd polish`: screenshots at several sizes with measured checks (horizontal scroll, clipped text, small tap targets, broken images, console and HTTP errors). Each polish pass is judged by a different model looking at the screenshots. Only for PRs with a `UI:` line in the plan |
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
```

Without it, the `grounded-review` skill runs the reviewer as a subagent on another model.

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
grd init invoice-export --title "Invoice CSV export"
$EDITOR "$(grd plan path)"           # goal, asks with Proof, riskiest unknown, PRs with Files
grd plan check
grd review prompt --plan && grd review run --plan    # pre-mortem of the plan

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
grd blast
# PR with "UI: /billing/invoices" in the plan, dev server running:
grd polish prompt && grd polish run   # screenshots, then the judge looks at them; write triage.md, fix, repeat
grd shots --final                    # must have no errors
grd review prompt && grd review run   # then write triage.md, fix, repeat
grd finish                           # prints the PR body and saves it under .grounded/features/<slug>/
```

`grd status` says where you are and what comes next. `grd help` lists every command.

## Where things live

Everything goes in `.grounded/` at the repo root. It is added to `.git/info/exclude`, so the team's `.gitignore` is untouched and nothing leaks into commits. What teammates need to see (the decision table, the evidence, the review results) goes into the PR body that `grd finish` writes.

## Limits

- `grd` checks that evidence exists, ran at the right commit and is not stale. It does not prove that your proof is right: a weak proof still passes. The plan review (pre-mortem) is there to catch that.
- `redfirst` and `knockout` run in a temporary worktree. Dependency folders (`node_modules`, `.venv`, `vendor`) are symlinked from the main checkout. Repos with heavy build or codegen steps may need more (`grd config set depDirs '["node_modules","generated"]'`) or `--tests`.
- The screen checks measure breakage, not ugliness. That is the judge's job.
- Screenshots are stored with their hashes, so an image swapped after it was measured is caught. The agent and the tool share a machine, though, so an agent set on faking evidence still can. Your own look is the last check.

## Development

```bash
npm test
```
