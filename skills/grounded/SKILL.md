---
name: grounded
description: "Use when the owner types /grounded with a feature to build, in any repo (new or old, small or large), or asks to plan a feature as small reviewable PRs with proof. Sizes the work by undo cost (S, M, L), then runs plan, investigation, red-first tests, Verify on the real surface, independent review by another model that ends on its own, one proof run at the final commit, and a short gated PR body through the grd CLI. Never stalls on a question it can decide. For a bug use grounded-fix, for a hands-off build grounded-yolo."
license: MIT
compatibility: "Needs the grd CLI on PATH (Node 22+, git). Installed by scripts/install.sh of the grounded repository."
---

# grounded

One feature, a few small PRs, and nothing claimed without evidence. Plan first, prove every ask, verify it on the real surface, let a different model review, and never guess silently.

Read `shared/rules.md` first. It holds the sizes, claim labels, the ask test, "Open for you" and the writing rules every step below follows. `grd` measures, records and refuses. You decide. Never hand-edit files under `.grounded/` that grd writes (evidence, redfirst, check, verify, deps, meta.json, state.json). You write `plan.md`, investigation cards, `triage.md`, and a subagent reviewer's reply saved verbatim as `findings.md`.

Other skills: a bug, slow path or security hole is `grounded-fix`. A change of shape with no new behavior is `grounded-refactor`. A whole feature or app built without the owner after one "go" is `grounded-yolo`.

## Size first

Say the size and the reason in your first message, like `size: M, adds an export endpoint, nothing to migrate` (rules in `shared/rules.md`).

- **S**: no grd. Make the change, run the repo's checks, verify once on the real surface if users see it (`shared/verify.md`), reread the diff, commit. A test that fails before and passes after is for fixes, not for new features.
- **M**: `grd init <slug> --light`. No pre-mortem, no polish passes, one review round. Red-first, proofs, Verify, checks, deps, scan and finish stay.
- **L**: `grd init <slug>`. Everything below, including the investigation of the riskiest unknown and the pre-mortem.

Sizes only move up. Meeting a migration or a contract halfway moves an M to L: log it with `grd decide`.

## Setup, once per repo

- `grd config set check.unit "<unit test command>"`, plus `check.lint` and `check.typecheck` when the repo has them. Only the fast ones. A repo with none: `grd config set check.none "<why>"`.
- `grd config set review.command "<cmd>"` for a reviewer on another model (or `review.panel`, only for money and auth), or leave it unset and use a subagent (see `grounded-review`). `grd config set builder.model <your model id>`. `review.rounds` defaults to 2.
- `grd verify init` writes `grounded-verify.json` (how to launch, check and drive the app). Fill it and commit it (`shared/verify.md`). A library or engine with no server: `grd verify init --kind library` (launch builds the artifact, doctor checks it exists).
- `grd config set prove.jobs 2` when proofs and checks can run side by side without sharing a port or a database.

## Stage 0. Plan

1. `grd init <slug> --title "<title>"` (add `--light` for M).
2. Write the `## In my words` section first: the goal and the problem underneath it, in your words (`principles/in-your-own-words.md`). Do not wait for the owner to confirm it. They strike what is wrong at the checkpoint.
3. Read what the brief names. For each file you expect to touch in an area you do not know, run `grd cochange <file>`.
4. Write `grd plan path`:
   - **Brief** word for word. **Goal**: one sentence with a verb, plus what it is not.
   - **Asks**: each a spec with a `Proof:` command whose exit code decides it. State the outcome, not the mechanism: "an expired credit can never be spent", not "the sweep expires old credits". An ask a user can reach gets a `Verify:` line too (`shared/verify.md`): a check on the running surface, or `Verify: manual: <steps>` for what cannot be automated. An ask about a guard the team runs on itself says what the guard catches, proven by a fixture, never that it cannot be bypassed.
   - **Two designs** (M and L): name two, and pick the one where each piece of state has one owner (`principles/model-the-domain.md`). One line in the Goal or a decision row is enough.
   - **Riskiest unknown**: one sentence, the 2-3 questions that decide the approach, and what changes when an answer is no.
   - **Must not break**: the one behavior that ruins the feature, and the ask whose proof guards it ("guarded by A2"). For every background job a correctness or money rule depends on: what if it runs late, is stopped, crashes before its step, or is starved? Enforce the rule on the write path too, or log the dependency with `grd decide`. For every job, migration and script: a `Runs twice:` line saying what happens when it runs twice or crashed halfway (`principles/make-operations-idempotent.md`). grd refuses a plan with such files and no answer.
   - **PRs**: small, each with its asks and expected files. `After: PR1` for one that needs another PR's code. PR1 is a thin end-to-end slice through the least understood area. `UI:` for a PR with screens, `API:` for one that changes a contract. `Proof A3: <command>` when an ask's proof cannot run on this PR's branch (a script only the stack has): it replaces that ask's proof for this PR only. `Note: <text>` for the PR body. Never add text to the `- PR<n>: title` line: it becomes the PR title.
   - **Out of scope.** Optional **Threat model** when the default (hostile users and callers, an honest but fallible team) is wrong.
   - A UI interaction or architecture with no precedent in the repo: build 2 or 3 throwaway versions before choosing (`principles/exhaust-the-design-space.md`).
5. `grd plan check` until it passes.
6. **L only**: investigate the riskiest unknown with a card (`grounded-investigate`) before the pre-mortem, so the reviewer is not arguing over an open question.
7. **L only**, pre-mortem: `grd review prompt --plan`, run a reviewer on another model, triage, change the plan, then one fix-check round. Then the plan review is frozen: once a PR has started, grd refuses more plan rounds, and later plan edits reach the reviewer through the PR rounds. An ask or PR added after the first plan round needs the owner's yes (`grd plan accept-scope --why`).
8. Send the owner the plan in at most 10 lines: size, goal, PRs, riskiest unknown and its answer, open guesses. Then start PR1. Do not wait for a go unless a costly guess hits one of the three blockers in `shared/rules.md`, recorded with `grd block`.

## Stage 1. Each PR

1. Branch and `grd pr start PR<n>`. The base is the branch grd recorded for the PR in its `After:` line (trunk once that PR is merged and its branch deleted), else trunk, and grd prints which. It refuses when that PR has not started, or its branch is gone and not merged: pass `--base`. Independent PRs (no `After:` line) can run at once, each in its own worktree with its own port and database (`principles/separate-before-serializing-shared-state.md`). `grd status` lists what can start. Several features can run at once in one repo: a branch grd started as a PR stays with its feature, and `grd init <slug>` picks the feature for branches no feature has started yet (run it before `grd pr start` of another feature).
2. Before changing code you do not understand, run `grounded-investigate` on the decision it forces.
3. Write the tests first, with an assertion message that names the behavior (`LOST_CENTS`). Test the behavior, not the implementation (`principles/test-behavior-not-implementation.md`). When the tests use new code the base cannot compile (a new module, crate or API), commit them with a skeleton first: the new API with naive bodies (identity, a plain count, no checks). Then the code. Commit.
4. `grd redfirst --expect "<that message>" -- <test command>`, with `--stub <skeleton commit>` when there is a skeleton: grd runs the base once as it is, then applies the skeleton's changes as a patch on a fresh copy of the base, under the PR's final tests. When the tests pass on the plain base, grd refuses: the skeleton made the red, not the change. A skeleton that changes a file the PR's final diff leaves as it was is refused too: it only breaks what the base already does. `grd evidence <An> --red` takes `--stub` too, and refuses a base run that exits 126 or 127 (the command was not found or could not run). A red caused only by a missing file, a compile error, or a script or target the base lacks (`npm run x`, `make x`, `cd tools && ./x`) is not a red: the test must fail on behavior. Code that lives in a tests folder but is the thing tested (a repo's own check scripts in `core/tests/`) goes in `grd config set redfirst.code "<path or glob>,..."`, so red-first keeps it at the base's version. A PR with no new behavior and no new test file: `grd redfirst skip --why "..."`. No test is better than a bad one.
5. While you build: a single proof with `grd evidence A<n>`, or `grd check`. Do not rerun everything after each commit.
6. `grd deps` after adding a dependency. `grd scan` for secrets. `grd blast`: a file outside the plan means the plan was wrong (update it) or the change leaked (revert it).
7. **Verify** on the real surface (`shared/verify.md`): `grd verify doctor`, then `grd verify`. Seen red once with `grd verify red <An> --why`. For a PR with a `UI:` line the polish passes are part of this step (`grounded-polish`, at most 2 passes).
8. **Review** with `grounded-review` until it says done. A fix from review goes back to review, not to Verify. Start `grd prove` while the reviewer runs.
9. `grd prove` at the final commit on a clean tree: every proof, check and Verify once.
10. `grd finish`. It refuses with a list: fix each, never work around one. It also lints the PR body (`principles/unslop.md`).
11. Report: the PR body path, then "Open for you" (`grd open`) in the layout of `principles/ketchup.md`: guesses, manual Verify steps, acknowledged dependencies and scan hits, what was not re-reviewed. Then the next PR.

## Stage 2. After the feature

When a guess's tripwire fires or production data answers it: `grd decide result D<n> right|wrong "<note>"`. `grd decide list --due` lists guesses older than 14 days with no grade.

## When grd refuses

Read the message, fix the cause, run the command again. Three failed attempts at the same thing: simplify it, log the decision, and say so at the next checkpoint. A proof that cannot pass yet is a legitimate result: report it instead of weakening the proof.
