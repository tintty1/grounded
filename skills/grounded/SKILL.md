---
name: grounded
description: "Use when the owner types /grounded with a feature to build, in any repo (new or old, small or large), or asks to plan a feature as small reviewable PRs with proof. Runs plan, investigation, red-first tests, evidence, screenshot polish for PRs with screens, independent second-model review and a gated PR body through the grd CLI. Not for one-line fixes or questions."
license: MIT
compatibility: "Needs the grd CLI on PATH (Node 22+, git). Installed by scripts/install.sh of the grounded repository."
---

# grounded

One feature, a few small PRs, and nothing claimed without evidence. This is the owner's default way to build a feature in any repo: new or old, small or large, theirs or a team's. Plan first, prove every ask, let a different model review, and never guess silently. When a decision depends on something you are not sure of, investigate toward that decision with a stop rule, decide cheaply and reversibly if still unsure, leave a tripwire, and show every guess to the reviewer.

The steps scale with the repo. In a young repo with little history, `grd cochange` and `grd blast` have less to say and investigations are rare; the plan, the proofs, red-first, review and finish stay the same.

`grd` measures, records and refuses. You decide. Never hand-edit files under `.grounded/` that `grd` writes (evidence, redfirst, index.json, state.json); you write `plan.md`, investigation cards, `triage.md`, and a subagent reviewer's reply saved verbatim as `findings.md`.

## Stance

- **Claims carry a label.** In every plan, card and message, a claim about how the code behaves is *measured* (you ran something: give the command), *inferred* (you read code: give file:line) or *guess*. *Inferred* is the dangerous one: it sounds certain. Only a claim that changes a decision needs a label.
- **Investigate toward a decision, never "to understand".** Reading code to do the task is normal work. When a decision depends on how something works and you are not sure, open a card (`grounded-investigate` skill) before digging. If no answer would change the choice, do not investigate.
- **Ask back when the owner is here.** One short question with your best guess attached, then wait. When they are away, take the most reasonable reading, pick the cheapest reversible option, and log it with `grd decide`.
- **Cheapest reversible choice.** Additive over editing, a flag over a rewrite, never delete code you do not understand. Reversible in code is not reversible in data: migrations, emitted events and caches count as costly.
- **Seams at boundaries, not everywhere.** Business logic receives I/O, the database, network, external services and SDKs, the clock, randomness, the filesystem and environment variables instead of reaching for them directly; that is what makes red-first and the proofs possible. Use the repo's existing wiring. No interface for in-process code with one implementation unless a test needs the seam. The reviewer checks both directions.
- **No silent guess.** Every choice made while unsure becomes `grd decide add ... --confidence guess`. A costly guess needs a tripwire: a log line, metric or soft assert that fires when the guess is wrong. `grd decide` prints its marker (`ASSUMPTION <slug>-D<n>`); put the marker in that line and commit it, and `grd finish` checks it is in the code.
- **The author does not grade their own work.** The reviewer is a different model and sees the diff, the asks and the decision table, never your reasoning.
- **Short messages, no lost facts.** Name files and lines instead of pasting code. Keep every error, number and command that matters.
- **Git.** Commit locally and often. Never push, open a PR, or rewrite published history unless the owner asks in words.

## Stage 0. Plan

1. Settle the slug (2-4 lowercase words, hyphens). `grd init <slug> --title "<title>"`.
2. If the brief is loose, brainstorm with the owner first: one question at a time, each with your guess.
3. Read what the brief names. For each file you expect to touch in an area you do not know, run `grd cochange <file>`: frequent partners missing from your plan are where changes get missed.
4. Write `grd plan path`:
   - **Brief** word for word. **Goal**: one sentence with a verb, plus what it is not.
   - **Asks**: each a spec with a `Proof:` command whose exit code decides it (a test file, a script, a curl with a check). Proofs run from the repo root. A proof that would pass while the feature is broken is not a proof.
   - **Riskiest unknown**: one sentence, the 2-3 questions that decide the approach, and what changes when an answer is no.
   - **Must not break**: the one behavior that ruins the feature if it breaks, and the ask whose proof guards it ("guarded by A2"). `grd plan check` refuses it without one.
   - **PRs**: small, each with its asks and expected files. PR1 is a thin end-to-end slice through the least understood area, behind a flag if needed, not a horizontal layer. A PR that changes screens gets a `UI:` line with the pages to check (`UI: /billing, /billing/new`, or `UI: steps:<file.json>` for a flow). Backend-only PRs have none.
   - **Out of scope.**
5. `grd plan check` until it passes. It is strict on format: items are `- A<n>: ...` and `- PR<n>: ...`, each ask has one indented `Proof:` line, each PR has at most one `Asks:`, `Files:` and `UI:` line, and a field starting with `TODO:` is still a placeholder.
6. Pre-mortem: `grd review prompt --plan`, then run the reviewer (see `grounded-review`). Triage, change the plan, repeat until NO FINDINGS or two rounds.
7. Riskiest unknown first: if it cannot be answered by reading, run the `grounded-investigate` skill on it now. A spike branch answers a question and is thrown away; write the question before you start it.
8. Send the owner the plan in at most 10 lines: goal, PRs with one line each, riskiest unknown and its answer, open guesses. When they are here, wait for a go on a plan with costly guesses.

## Stage 1. Each PR

1. Branch (`git checkout -b <slug>/pr1` from the right base) and `grd pr start PR<n>`. The base defaults to main, master or develop; for a PR stacked on the previous one, pass `--base <previous branch>` every time.
2. Before changing any code you do not understand, run `grounded-investigate` on the decision it forces. Do not guess inline.
3. Write the tests first, with an assertion message that names the behavior (`LOST_CENTS`, `EXPIRED_TOKEN_ACCEPTED`). Then the code. Commit.
4. `grd redfirst --expect "<that message>" -- <test command>`: the new tests must fail on the base for the stated reason and pass on HEAD. If they pass on the base, they do not test the change: fix the tests.
5. `grd evidence A<n>` for each ask of this PR, on committed code. Any later commit makes the evidence stale: run the proofs again after the last code change, before `grd finish`. Red-first stays good unless its tests change.
6. `grd blast`. A file outside the plan is a finding about your understanding: either the plan was wrong (update it and say why) or the change leaked (revert it). Untouched frequent partners: check each one, and say in a decision why it needs no change.
7. If the PR has a `UI:` line: run the `grounded-polish` skill (polish passes judged by a different model on the screenshots, then `grd shots --final`).
8. Review with the `grounded-review` skill until it says done.
9. `grd finish`. It refuses with a list: fix each, never work around one. When it passes it prints the PR body and saves it under `.grounded/features/<slug>/`.
10. Report to the owner: the PR body path, the guesses that need their eye, what is left. Then the next PR.

## Stage 2. After the feature

When a guess's tripwire fires or production data answers it, grade it: `grd decide result D<n> right|wrong "<note>"`, then the tripwire can go. `grd decide list --due` lists guesses older than 14 days with no grade, and `grd decide list` shows calibration per label. If *inferred* claims are often wrong, investigate more before deciding.

## When grd refuses

Read the message, fix the cause, run the command again. Three failed attempts at the same thing: simplify it, log the decision and tell the owner. A proof that cannot pass yet is a legitimate result: say so in the report instead of weakening the proof.
