---
name: grounded
description: "Use when the owner types /grounded with a feature to build, in any repo (new or old, small or large), or asks to plan a feature as small reviewable PRs with proof. Runs plan, investigation, red-first tests, one proof run at the final commit, screenshot polish for PRs with screens, independent second-model review that ends on its own, and a short gated PR body through the grd CLI. Not for one-line fixes or questions."
license: MIT
compatibility: "Needs the grd CLI on PATH (Node 22+, git). Installed by scripts/install.sh of the grounded repository."
---

# grounded

One feature, a few small PRs, and nothing claimed without evidence. This is the owner's default way to build a feature in any repo: new or old, small or large, theirs or a team's. Plan first, prove every ask, let a different model review, and never guess silently. When a decision depends on something you are not sure of, investigate toward that decision with a stop rule, decide cheaply and reversibly if still unsure, leave a tripwire, and show every guess to the reviewer.

The steps scale with the repo. In a young repo with little history, `grd cochange` and `grd blast` have less to say and investigations are rare; the plan, the proofs, red-first, review and finish stay the same.

`grd` measures, records and refuses. You decide. Never hand-edit files under `.grounded/` that `grd` writes (evidence, redfirst, check, deps, meta.json, state.json); you write `plan.md`, investigation cards, `triage.md`, and a subagent reviewer's reply saved verbatim as `findings.md`.

## Full or light

Two tiers. Pick one at `grd init` and say which in your first message to the owner.

- **Full** (the default): plan with a pre-mortem by another model (one round and one check of its fixes), investigations, red-first, proofs, checks, scans, polish passes for screens, review up to `review.rounds`, finish.
- **Light** (`grd init <slug> --light`): no pre-mortem, no polish passes, one review round. Red-first, proofs, `grd check`, `grd deps`, `grd scan`, final screens for a PR with a `UI:` line, and finish stay. The PR body says the feature ran in light mode.

Choose light when all of these hold: the change fits in one or two PRs, you can name the files it touches before you start, and no decision is costly to reverse (no migration, no new event or public contract, no new dependency on a service). Choose full when any of them fails, when the brief is loose, or when the area is one you do not know: the pre-mortem and the polish passes are where those mistakes get caught. When unsure, full.

## Setup, once per repo

- `grd config set check.unit "<unit test command>"`, and `check.lint`, `check.typecheck` when the repo has them. Only the fast ones: the integration and e2e suites stay in CI. A repo with none: `grd config set check.none "<why>"`, which the PR body shows. `grd finish` refuses without one or the other.
- `grd config set review.command "<cmd>"` for a reviewer on another model (or `review.panel` for several at once), or leave it unset and use a subagent (see `grounded-review`). `grd config set builder.model <your model id>`: grd refuses a reviewer that looks like you. `review.rounds` (default 3, a hard limit except for a high fix) and `review.stopAt` (default `medium`: findings below it never block and become follow-ups) set how long review runs.
- `grd config set prove.jobs 2` (or more) when the proofs and checks can run side by side without sharing a port or a database.

## Stance

- **Claims carry a label.** In every plan, card and message, a claim about how the code behaves is *measured* (you ran something: give the command), *inferred* (you read code: give file:line) or *guess*. *Inferred* is the dangerous one: it sounds certain. Only a claim that changes a decision needs a label.
- **Investigate toward a decision, never "to understand".** Reading code to do the task is normal work. When a decision depends on how something works and you are not sure, open a card (`grounded-investigate` skill) before digging. If no answer would change the choice, do not investigate.
- **Ask back when the owner is here.** One short question with your best guess attached, then wait. When they are away, take the most reasonable reading, pick the cheapest reversible option, and log it with `grd decide`.
- **Cheapest reversible choice.** Additive over editing, a flag over a rewrite, never delete code you do not understand. Reversible in code is not reversible in data: migrations, emitted events and caches count as costly.
- **Seams at boundaries, not everywhere.** Business logic receives I/O, the database, network, external services and SDKs, the clock, randomness, the filesystem and environment variables instead of reaching for them directly; that is what makes red-first and the proofs possible. Use the repo's existing wiring. No interface for in-process code with one implementation unless a test needs the seam. The reviewer checks both directions.
- **No test is better than a bad one.** Write the tests that pin the behavior an ask promises, and stop there. A test that repeats another, asserts what the types already hold, or mocks the unit under test costs every later run and proves nothing; the reviewer rates it low. A PR with no new behavior (a refactor, config, docs) adds no test: `grd redfirst skip --why "..."`.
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
   - **Asks**: each a spec with a `Proof:` command whose exit code decides it (a test file, a script, a curl with a check). Proofs run from the repo root. A proof that would pass while the feature is broken is not a proof. State the outcome, not the mechanism: "an expired credit can never be spent", not "the expiry sweep expires old credits". A proof of the second passes while expired credits stay spendable whenever the sweep is late.
     An ask about a guard the team runs on itself (a lint, a check script, a build gate) says what the guard catches, proven by a fixture the guard must trip ("clippy flags every banned call in the fixture, on both targets"), not that it cannot be bypassed. Against the people who maintain it, no script is tamper-proof, and an ask that promises it turns review into an endless hunt for bypasses. If a guard really must hold against insiders, say so in `## Threat model`.
   - **Riskiest unknown**: one sentence, the 2-3 questions that decide the approach, and what changes when an answer is no.
   - **Must not break**: the one behavior that ruins the feature if it breaks, and the ask whose proof guards it ("guarded by A2"). `grd plan check` refuses it without one.
   - **Background jobs**, under Must not break: for every job, cron, sweep, queue worker or reconcile that a correctness or money rule depends on, answer what if it runs late, is stopped, crashes before its step, or is starved by an earlier step in the same task (an earlier pass throws, the task times out)? Either enforce the rule on the write path too (the spend checks the expiry date itself), or write that the rule depends on the job, with its monitoring and how big the exposure is, and log it with `grd decide add` so the reviewer sees it in the decision table. A sweep that only guards its own steps against exceptions can still be starved by the ones before it.
   - **PRs**: small, each with its asks and expected files. A PR that needs another PR's code gets `After: PR1`; PRs with no `After:` line are independent and can be built at the same time, each on its own branch in its own `git worktree`. PR1 is a thin end-to-end slice through the least understood area, behind a flag if needed, not a horizontal layer. A PR that changes screens gets a `UI:` line with the pages to check (`UI: /billing, /billing/new`, or `UI: steps:<file.json>` for a flow). Backend-only PRs have none. A PR that changes a contract (a public API, an exported function, a CLI flag, an HTTP or event payload, a config key) gets an `API:` line that says what changes; the reviewer compares it with the diff, and without the line every contract change is a finding.
   - **Out of scope.**
   - **Threat model**, optional (`## Threat model`): who the reviewer defends the asks against. Leave it out for the default (hostile users and external callers; an honest but fallible team; maintainers defeating the repo's own checks out of scope). Write it when that is wrong for the feature: an insider-proof ledger, a sandbox that runs untrusted code, a check that is a security control.
5. `grd plan check` until it passes. It is strict on format: items are `- A<n>: ...` and `- PR<n>: ...`, each ask has one indented `Proof:` line, each PR has at most one `Asks:`, `Files:`, `UI:`, `API:` and `After:` line, and the `After:` lines name real PRs and do not go in a circle, and a field starting with `TODO:` is still a placeholder.
6. Pre-mortem (full tier): `grd review prompt --plan`, then run the reviewer and record it (see `grounded-review`). Triage, change the plan, and run the one fix-check round until `grd review status --plan` says done. `grd pr start` refuses before that. Fix the plan you have before growing it: the first plan round fixes the scope, and an ask or PR added after it needs the owner's yes (`grd plan accept-scope --why "<what they said>"`) before `grd pr start` and `grd finish` pass. Other plan edits later are fine: the PR rounds show them to the reviewer.
7. Riskiest unknown first: if it cannot be answered by reading, run the `grounded-investigate` skill on it now. A spike branch answers a question and is thrown away; write the question before you start it.
8. Send the owner the plan in at most 10 lines: tier (full or light), goal, PRs with one line each, riskiest unknown and its answer, open guesses. When they are here, wait for a go on a plan with costly guesses.

## Stage 1. Each PR

1. Branch and `grd pr start PR<n>`. A PR with no `After:` line starts from trunk (main, master or develop); `grd status` lists the PRs that can start now. To build two independent PRs at once, give each its own worktree (`git worktree add ../<slug>-pr2 -b <slug>/pr2 main`, then `grd pr start PR2` there); grd keeps one state per branch, shared across worktrees. A PR with an `After:` line starts on the branch of the PR it names, once that PR has started; with several, pass `--base`.
2. Before changing any code you do not understand, run `grounded-investigate` on the decision it forces. Do not guess inline.
3. Write the tests first, with an assertion message that names the behavior (`LOST_CENTS`, `EXPIRED_TOKEN_ACCEPTED`). Then the code. Commit. Test the behavior, not the implementation: no mocking of the unit under test, no asserting which internal function was called; the reviewer looks for both. Test the outcome with the mechanism off: for "an expired credit can never be spent", the test lets the credit expire, never runs the sweep, and asserts the spend is refused. A test that runs the sweep and then checks the balance proves the sweep, not the rule.
4. `grd redfirst --expect "<that message>" -- <test command>`: the new tests must fail on the base for the stated reason and pass on HEAD. If they pass on the base, they do not test the change: fix the tests. Pick a message only your new assertion prints (like `LOST_CENTS`). A generic message (`Error`, `failed`) is refused: it would match an import error too. Tests you add or edit later must be shown red as well: run it again, it picks up every changed test file. A PR with no new behavior to pin and no new test file: `grd redfirst skip --why "<what kind of change>"` instead; adding a test file later voids the skip.
5. While you build, run a single proof when you need it (`grd evidence A<n>`) or `grd check` for the repo's unit tests, lint and typecheck. Do not re-run them all after every commit or every review round: any commit makes them stale, and step 10 runs them once at the end. A failure in code you did not touch is still yours to explain: fix it, or log a decision and tell the owner.
6. `grd deps` when you added a dependency: every new name in `package.json`, `requirements*.txt`, `pyproject.toml`, `go.mod` or `Cargo.toml` is looked up on its registry. A missing one usually means the name is invented: check the registry page before anything else. Offline, or a private package: `grd deps ack <registry>:<name> --why "<how you know it is real>"`; the PR body shows it as not verified with your reason. `grd scan` for secrets in the diff: remove a real one and rewrite the commit; mark a false positive with `grd scan allow <id> --why "..."`.
7. `grd blast`. A file outside the plan is a finding about your understanding: either the plan was wrong (update it and say why; a new ask or PR needs the owner's yes) or the change leaked (revert it). Untouched frequent partners: check each one, and say in a decision why it needs no change.
8. If the PR has a `UI:` line: run the `grounded-polish` skill (polish passes judged by a different model on the screenshots, then `grd shots --final`; light tier: only the final screens).
9. Review with the `grounded-review` skill until it says done (light tier: one round). Round 1 reviews the whole change; later rounds only check the fixes. Fix highs and mediums; lows never block. Start `grd prove` while the reviewer runs.
10. `grd prove` at the final commit, on a clean tree: every proof of this PR and every check, once each (a proof that is also a check runs once; one that passed at this commit before is not run again).
11. `grd finish`. It refuses with a list: fix each, never work around one. When it passes it prints the PR body (at most 40 lines) and saves it, with the full evidence file to post as a PR comment, under `.grounded/features/<slug>/`.
12. Report to the owner: the PR body and evidence paths, the guesses that need their eye, the dependencies and scan hits you acknowledged, what was not re-reviewed, what is left. Then the next PR.

## Stage 2. After the feature

When a guess's tripwire fires or production data answers it, grade it: `grd decide result D<n> right|wrong "<note>"`, then the tripwire can go. `grd decide list --due` lists guesses older than 14 days with no grade, and `grd decide list` shows calibration per label. If *inferred* claims are often wrong, investigate more before deciding.

## When grd refuses

Read the message, fix the cause, run the command again. Three failed attempts at the same thing: simplify it, log the decision and tell the owner. A proof that cannot pass yet is a legitimate result: say so in the report instead of weakening the proof.
