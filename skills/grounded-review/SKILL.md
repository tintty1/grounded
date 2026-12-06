---
name: grounded-review
description: "Use when a PR (or a plan) of the grounded workflow is ready for review, or when the owner types /grounded-review. Runs an independent reviewer on a different model in rounds: it sees only the diff, the asks and the decision table. Every finding is accepted, rejected with evidence, or deferred; fixes are re-proven; rounds stop at NO FINDINGS or the round limit."
license: MIT
compatibility: "Needs the gd CLI on PATH (Node 22+, git), and either a reviewer command (gd config review.command) or a subagent tool that can run another model."
---

# grounded-review

A model reviewing its own work misses its own mistakes, and a reviewer who has read the author's reasoning inherits it. The reviewer here is a different model and gets one file: the prompt `gd` writes.

Add `--plan` to every command below to review the plan (a pre-mortem) instead of the current PR.

## One round

1. Commit everything. `gd review prompt` writes `round-<n>/ask.md`: the review role, the PR's asks with proofs, the author's decision table, the diff against the base, and from round 2 the previous findings with your answers.
2. Run the reviewer on that file and nothing else:
   - With `review.command` set (`gd config get`): `gd review run`. It pipes `ask.md` to the command from the repo root and saves `findings.md`.
   - Without it: start a subagent on a **different model** from yours (in Claude Code, the Agent tool with a `model` other than the one you run on). Its prompt is the full text of `ask.md` plus: "Answer in the format the prompt asks for." Do not add your own summary or reasons. Save its reply verbatim as `round-<n>/findings.md`.
   - If no other model is available, say so to the owner; do not review yourself and call it independent.
3. Triage every finding in `round-<n>/triage.md`, one line each:
   - `F1 accept: <what you will change>`
   - `F2 reject: <why the reviewer is wrong> evidence: <file:line, command output or test>`
   - `F3 defer: <why it can wait, and where it is tracked>`
   A reject without evidence is refused. Disagreeing is allowed; disagreeing without proof is not.
4. Fix the accepted ones, commit, then run again `gd evidence` for affected asks and `gd redfirst` if tests changed.
5. `gd review status`. It says what is untriaged and whether review is done.

## When to stop

Done when the last round says NO FINDINGS, or the round limit (`review.rounds`, default 3) is reached with every finding triaged. A finding the reviewer raises again after your reject means your evidence did not convince: look again before rejecting twice. When you stop at the limit with findings left open, the PR body says so; do not hide it.

## Setting up a reviewer command

Any command that reads a prompt on stdin and prints the review works, as long as it runs a different model from the builder. Examples (check the flags of your installed version):

- `gd config set review.command "codex exec -"`
- `gd config set review.command "claude -p --model <other-model>"`

The setting lives in `.grounded/config.json` of the repo and stays out of git.
