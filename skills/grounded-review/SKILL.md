---
name: grounded-review
description: "Use when a PR (or a plan) of the grounded workflow is ready for review, or when the owner types /grounded-review. Runs an independent reviewer on a different model in rounds: it sees only the diff, the asks and the decision table. Every finding is accepted, rejected with evidence, or deferred; fixes are re-proven; rounds stop at NO FINDINGS, at a round whose findings are all below the severity bar, or at the round limit."
license: MIT
compatibility: "Needs the grd CLI on PATH (Node 22+, git), and either a reviewer command (grd config review.command) or a subagent tool that can run another model."
---

# grounded-review

A model reviewing its own work misses its own mistakes, and a reviewer who has read the author's reasoning inherits it. The reviewer here is a different model and gets one file: the prompt `grd` writes. Every round records who reviewed; a round without that does not count.

A round costs real time and tokens (often 10-20 minutes for a large diff), and an adversarial reviewer never runs out of things to say. The first rounds find the bugs; later ones drift toward hardening the repo's own tooling against people who would never attack it. The threat model, the severity bar and delta rounds below exist to stop there.

Add `--plan` to every command below to review the plan (a pre-mortem) instead of the current PR. The plan review is required before `grd pr start` (not in light mode), and it pins the plan: an edit to `plan.md` after the round (anything but comments and blank lines) needs one more round before `grd finish` passes.

## One round

1. Commit everything. `grd review prompt` writes `round-<n>/ask.md`: the review role, the threat model (the plan's `## Threat model` section, or the default: hostile users and external callers, an honest but fallible team, and maintainers defeating the repo's own checks out of scope) with a severity rubric judged against it, the PR's asks with proofs, the contract changes the plan declares (`API:` line), the decision table of the whole feature (rows from earlier PRs too), the diff against the base, and from round 2 the previous findings with your answers. From round 2 the diff is only the changes since the last round, with the whole diff's stat for orientation; earlier rounds read the rest, and the reviewer can still open any file. Pass `--full` when the fixes were broad enough that the whole diff needs a fresh read. The role asks for permission checks and injection, secrets in code or logs, N+1 and unbounded loads, undeclared contract changes, and tests that mock the unit under test or cannot fail. A "Try to break these" section turns each ask into an attack ("make A2 false": try to spend an expired credit while the expiry job has not run), and the role asks what happens when a background job the rule depends on is late, stopped, crashing or starved. The reviewer can only find a gap in the plan, not just a mismatch with it, if the asks are outcomes and the job dependencies are in the decision table: fix those before the round, never by adding your own summary to the prompt.
2. Run the reviewer on that file and nothing else, and record who it was:
   - With `review.command` set (`grd config get`): `grd review run`. It pipes `ask.md` to the command from the repo root, saves `findings.md` and records the command.
   - Without it: start a subagent on a **different model** from yours (in Claude Code, the Agent tool with a `model` other than the one you run on). Its prompt is the full text of `ask.md` plus: "Answer in the format the prompt asks for." Do not add your own summary or reasons. Save its reply verbatim as `round-<n>/findings.md`, then `grd review record --model <the model id you gave the subagent>`. Give the real id; this line is what the owner reads to know who reviewed. Set `grd config set builder.model <your model id>` once, or pass `--builder <id>`: grd warns when the two look the same.
   - If no other model is available, say so to the owner; do not review yourself and call it independent, and do not record a model that did not review.
3. Triage every finding in `round-<n>/triage.md`, one line each:
   - `F1 accept: <what you will change>`
   - `F2 reject: <why the reviewer is wrong> evidence: <file:line, command output or test>`
   - `F3 defer: <why it can wait, and where it is tracked>`
   A reject without evidence is refused. Disagreeing is allowed; disagreeing without proof is not.
   Check the severity before you act on it: a finding rated above the rubric (a bypass that needs a maintainer to defeat their own check, called medium) is answered as what it is. Every accepted finding costs one more round, and its fix is new surface the next round will probe, so:
   - high and medium: accept and fix, or reject with evidence.
   - low: defer by default, to a named place (an ask of a later PR, an issue), and keep a decision row when the code's guarantee is narrower than an ask reads. Accept a low only when the fix is a few lines that open nothing new, like a wrong comment or a missing row in the table.
4. Fix the accepted ones and commit. The proofs are now stale: run `grd evidence` again for every ask, `grd check` again, `grd redfirst` again if you changed its tests, and for a PR with a `UI:` line `grd shots --final` again. For a plan round, change the plan instead.
5. `grd review status`. It says what blocks the review, or that it is done.

## When to stop

Review is done when every finding is triaged, every round has a recorded reviewer, the last round saw the code (or the plan) as it is now, the last round accepted nothing (only rejects with evidence and defers), and either:

- the last round said NO FINDINGS, or
- every finding in the last round is below the bar (`review.stopAt`, default `medium`: a round of lows only; a finding with no rating counts as medium), or
- the round limit (`review.rounds`, default 3; 1 in light mode) is reached.

Any commit after a round, a fix or anything else, means the reviewer has not seen the code: run another round. An accepted finding means a code change, so it always needs one more round, even past the limit. Past the limit, `grd review status` says so: before the next round, tell the owner what keeps coming back (the same area, a fix that breaks again, a reviewer escalating variants) and ask whether to go on, narrow the asks or stop. A finding the reviewer raises again after your reject means your evidence did not convince: look again before rejecting twice. Deferred findings are listed in the PR body; do not hide them. The same rules apply to the plan review, with `plan.md` in place of the code.

## Signs the rounds stopped paying

- The findings are about the repo's own checks, lints or build scripts, and each needs a maintainer to defeat them on purpose. That is outside the default threat model: defer them together to one tracked ask, and if the plan really needs a guard that holds against insiders, say so in `## Threat model` instead.
- Each fix of a guard brings a subtler bypass of the same guard. Stop fixing; narrow the ask to what the guard catches, proven by a fixture.
- Your own fix from the last round is the subject of this round's finding. Slow down: run the fix's tests against the previous commit to see it fail before committing.

## Setting up a reviewer command

Any command that reads a prompt on stdin and prints the review works, as long as it runs a different model from the builder. Examples (check the flags of your installed version):

- `grd config set review.command "codex exec -"`
- `grd config set review.command "claude -p --model <other-model>"`

The setting lives in `.grounded/config.json` of the repo and stays out of git.
