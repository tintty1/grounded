# Rules every grounded skill follows

Every grounded skill reads this file. When a skill and this file disagree, the skill wins for its own steps.

## Size by undo cost

Decide the size before you start, and say it in one line with the reason, like `size: M, adds an export endpoint, nothing to migrate`.

- **L**: the change touches data (a migration, a backfill), a contract (a public API, an event payload, a config key), money or auth.
- **S**: `git revert` alone undoes it, with nothing outside the code to clean up.
- **M**: everything else.

Sizes only move up. When you meet a migration or a contract halfway, move up and log it with `grd decide`. Never move down.

## Claims

Label a claim that changes a decision: *measured* (you ran something: give the command), *inferred* (you read code: give file:line) or *guess*. *Inferred* sounds certain and often is not.

## Findings need a run

A medium or high finding needs a `Run:` line: the command, input or test that shows the problem. Without one it counts as low. A low is a follow-up, never a blocker.

## Loops end

Every loop has a hard cap. Review rounds stop when a round has nothing at medium or above with a `Run:` line, or at the round limit. After 2 failed fixes for the same thing, stop and test the premise: write down the one sentence both fixes assumed, and find an observation that would differ if it were false.

## Who checks

The different model does every review round. Never record a model that did not review. A panel of several models is only for money and auth.

## Verify on the real surface

Each ask that a user can reach gets one check that runs the path a user takes and would fail if the ask broke. Pick the cheapest one. Details: `verify.md` next to this file.

A check counts only after it has been seen failing once. For a test that is red-first. For a Verify it is `grd verify red`. For a proof that is not a new test it is `grd evidence <An> --red`.

## Do not stall: the ask test

Before asking the owner anything, answer it yourself:

- Would a senior engineer on this team pick the same answer 9 times out of 10, given UX norms, the repo's conventions and similar existing code? Decide.
- Does your question have a Recommended option, and is the work reversible? That is a decision. Apply it, log it, list it.

Only three things may stop the flow:

1. An action that cannot be undone or that leaves the machine: push, deploy, deleting data, a migration on a shared database, sending a message, spending money.
2. Product direction with no sensible default, where both readings are reasonable and switching later is costly.
3. A real contradiction between the brief, the code and the owner's rules.

Even then, finish all the work that does not depend on the answer first, and ask as late as possible. Record the blocker with `grd block "<question>" --why irreversible|direction|contradiction`. In away mode, a turn may end on a question only when that row exists.

For everything else: pick the option that is cheapest to switch later, keep it in one place (a constant, a flag, one function), log it with `grd decide ... --confidence guess`, and keep going. It shows up in "Open for you".

Each repo can keep a short "Defaults" list in its CLAUDE.md (for example "both languages for EN and VI", "destructive buttons top right"). Read it before asking.

## Open for you, and the catch-up

`grd open` lists what waits on the owner: open blocks, guesses (costly first), manual Verify steps still pending, parked PRs, and asks cut since a yolo go. Show it at checkpoints only: the end of the plan, the end of each PR, the final report. Never mid-flow.

When you catch the owner up (`/here`, a checkpoint, a yolo report), use the layout in `../principles/ketchup.md`: under 100 words of what changed, pictures first, then each call waiting on them with your pick, the evidence and the risk.

## Replies and writing

- The answer first, at most 3 points, one question at the end if any, with your guess attached.
- Name files and lines instead of pasting code. Keep every error, number and command that matters.
- Write plainly by `../principles/unslop.md`. `grd finish` checks the mechanical rules in the PR body and refuses until they pass.
- Never push, open a PR, or rewrite published history unless the owner asks in words or the plan grants it.
