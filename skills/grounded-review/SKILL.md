---
name: grounded-review
description: "Use when a PR (or a plan) of the grounded workflow is ready for review, or when the owner types /grounded-review. Runs an independent reviewer on a different model (or a panel of them): round 1 reviews the whole change, later rounds only check the fixes. Findings need a Run: line to count above low; every finding at or above the bar is accepted, rejected with evidence, or deferred. Rounds end on their own: at a round with nothing open at the bar, or at the round limit."
license: MIT
compatibility: "Needs the grd CLI on PATH (Node 22+, git), and either a reviewer command (grd config review.command or review.panel) or a subagent tool that can run another model."
---

# grounded-review

A model reviewing its own work misses its own mistakes, and a reviewer who has read the author's reasoning inherits it. The reviewer here is a different model and gets one file: the prompt `grd` writes. Every round records who reviewed; a round without that does not count, and a round reviewed only by the builder's model is refused.

A round costs real time (often 10-20 minutes for a large diff), and an adversarial reviewer never runs out of things to say. The first round finds the bugs; later ones drift toward hardening what was already fine. So review here ends on its own: later rounds only check the fixes, lows never block, and `review.rounds` is a hard limit.

Add `--plan` to every command below to review the plan (a pre-mortem) instead of the current PR. The plan review is one round and one check of its fixes (`review.planRounds`, default 2). It is required before `grd pr start` (not in light mode). Once it is done, later plan edits do not reopen it, but the scope is locked: an ask or PR added after the first plan round needs the owner's yes (`grd plan accept-scope --why "<what they said>"`) before `grd pr start` and `grd finish` pass.

## One round

1. Commit everything. `grd review prompt` writes `round-<n>/ask.md`. Its first line says which kind of round it is:
   - **Round 1, a full review**: the review role, the threat model (the plan's `## Threat model`, or the default: hostile users and external callers, an honest but fallible team, maintainers defeating the repo's own checks out of scope) with a severity rubric judged against it, the PR's asks with proofs, the contract changes the plan declares (`API:` line), your decisions under uncertainty (guesses and inferences, not measured facts), and the diff against the base. A "Try to break these" section turns each ask into an attack, and the role asks what happens when a background job a rule depends on is late, stopped, crashing or starved.
   - **Later rounds, a fix check**: the previous findings with your answers and only the changes since the last round. The reviewer checks that each accepted fix works and opened nothing new; a new finding there must be high. Pass `--full` when the fixes were broad enough that the whole change needs a fresh read; a rebase falls back to a full round by itself.
   A fix check with nothing to check is refused: commit the fixes first.
2. Run the reviewer on that file and nothing else, and record who it was:
   - With `review.command` set (`grd config get`): `grd review run`. It pipes `ask.md` to the command from the repo root, saves `findings.md` and records the command.
   - With `review.panel` set (a JSON list of commands): `grd review run` runs every command of the panel at once for a full round and merges their replies into one `findings.md`, numbered across reviewers. Fix checks use one reviewer (`review.command`, or the first of the panel).
   - Without either: start a subagent on a **different model** from yours (in Claude Code, the Agent tool with a `model` other than the one you run on). Its prompt is the full text of `ask.md` plus: "Answer in the format the prompt asks for." Do not add your own summary or reasons. Save its reply verbatim as `round-<n>/findings.md`, then `grd review record --model <the model id you gave the subagent>`. For a panel of subagents, start them at once, save each reply verbatim as `round-<n>/findings-<model>.md`, and record them together: `grd review record --model <a>,<b>`. Give the real ids; this line is what the owner reads to know who reviewed.
   - Set `grd config set builder.model <your model id>` once, or pass `--builder <id>`: grd refuses a reviewer whose name matches it, before it runs. If no other model is available, say so to the owner. Only on their word: `grd config set review.sameModelOk "<why>"`, which the PR body shows. Never record a model that did not review.
   - Start `grd prove` while the reviewer works: it runs every proof and check at HEAD once (see `grounded`).
3. Read the findings. Each is `### F<n> [high|medium|low] (A<k>) <title>`, and a medium or high must carry a `Run:` line: the command, input or test that shows the problem. A medium or high without one is counted as low; `grd review run` and `grd review record` show it as "counted as low: no Run: line".
4. Triage in `round-<n>/triage.md`, one line per finding at or above the bar (`review.stopAt`, default `medium`):
   - `F1 accept: <what you will change>`
   - `F2 reject: <why the reviewer is wrong> evidence: <file:line, command output or test>`
   - `F3 defer: <why it can wait, and where it is tracked>`
   A reject without evidence is refused. Disagreeing is allowed; disagreeing without proof is not. Findings below the bar need no line: they become follow-ups listed in the evidence file. Triage a low only to accept it when the fix is a few lines that open nothing new (a wrong comment, a missing row in the table).
   Check the severity before you act on it: a finding rated above the rubric (a bypass that needs a maintainer to defeat their own check, called medium) is answered as what it is.
5. Fix the accepted ones and commit. Do not re-run the proofs after each round: `grd prove` runs them once at the final commit. For a plan round, change the plan instead.
6. `grd review status`. It says what blocks the review, or that it is done.

## When it ends

Review is done when every finding at or above the bar is triaged, every round has a recorded reviewer on another model, and one of these holds:

- the last round found nothing at or above the bar, or accepted none of it (only rejects with evidence and defers), and no code moved since; or
- the round limit is reached (`review.rounds`, default 3; 1 in light mode; `review.planRounds` for the plan). The fixes of the last round then go out without another look, and the PR body says so ("Not re-reviewed: ..."). One exception: an accepted **high** gets a fix-check round even past the limit.

Commits that touch only docs (`.md`, `docs/`) do not need another round. A finding the reviewer raises again after your reject means your evidence did not convince: look again before rejecting twice. Deferred findings and follow-ups are in the evidence file; do not hide them.

## The premise gate

When the same ask draws accepted findings in two rounds in a row, another patch will likely draw a third: the ask or the mechanism behind it is wrong, not the last fix. `grd review prompt` and `grd review status` refuse until you either narrow the ask in the plan to what it can promise (or replace the mechanism), or log why it stands with `grd decide add "... A<k> ..." --why "..."`. Tell the owner either way.

## Tests in review

No test is better than a bad one. The reviewer rates a test that adds nothing (it repeats another, asserts what the type system already holds, mocks the unit under test, or cannot fail) as low, so it does not block. A missing test is a finding only with a `Run:` line that shows the untested behavior breaking.

## Signs the review is off track

- The findings are about the repo's own checks, lints or build scripts, and each needs a maintainer to defeat them on purpose. That is outside the default threat model: defer them together to one tracked ask, and if the plan really needs a guard that holds against insiders, say so in `## Threat model` instead.
- Each fix of a guard brings a subtler bypass of the same guard. The premise gate will stop you; narrow the ask to what the guard catches, proven by a fixture.
- Your own fix from the last round is the subject of this round's finding. Slow down: run the fix's tests against the previous commit to see it fail before committing.

## Setting up reviewers

Any command that reads a prompt on stdin and prints the review works, as long as it runs a different model from the builder. Examples (check the flags of your installed version):

- `grd config set review.command "codex exec -"`
- `grd config set review.command "claude -p --model <other-model>"`
- `grd config set review.panel '["codex exec -","claude -p --model <other-model>"]'`: two different models catch different things; they run at the same time, so a panel costs tokens, not wall time.

The settings live in `.grounded/config.json` of the repo and stay out of git.
