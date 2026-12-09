---
name: grounded-investigate
description: "Use when a decision depends on something you are not sure of, in any repo: before changing code you do not fully understand (yours, a teammate's or a library's), when two approaches seem possible, when a correctness or money rule depends on a background job and you do not know what happens if it is late or never runs, or when the owner types /grounded-investigate with a question. Opens an investigation card with a stop rule and a timebox, runs the cheapest experiments (predict-then-run, knockout, co-change, git archaeology, differential check), and ends in an answer or a logged, reversible guess."
license: MIT
compatibility: "Needs the grd CLI on PATH (Node 22+, git)."
---

# grounded-investigate

Reading code until it makes sense has no end. An investigation here serves one decision, has a timebox, and ends when the answer would no longer change the choice.

A common one: a rule rests on a background job (a cron, sweep, queue worker or reconcile) and you cannot say what happens when the job is late, stopped, crashes before its step, or is starved by an earlier step in the same task. Open a card. The cheapest experiment is usually predict-then-run with the job not running: can an expired credit still be spent? The decision is whether to enforce the rule on the write path too or to log the dependency with its monitoring and exposure.

## 1. Open the card before reading code

`grd investigate open "<question>" [--timebox 30]` and fill the card it prints:

- **Decision**: the choice this serves. If no answer would change it, stop now: `grd investigate drop I<n> --why "<why>"`.
- **Options**: 2-3, each with "wrong if ...".
- **Cheapest experiment**: the one that tells the options apart, from the list below.
- **Prediction**: what you expect, written before running. A vague prediction ("it will probably work") does not count: name values, files, exit codes.

`grd investigate check I<n>` confirms the card is filled.

## 2. Experiments, cheapest first

1. **Predict, then run.** Run the flow (a test, a script, a REPL call, a debugger breakpoint) and compare with the prediction. A wrong prediction is the clearest sign you did not understand. Record both in the card's Notes.
2. **Knockout.** Do not know what a line or branch is for? `grd knockout <file>:<from>-<to> [--replace "..."] -- <test command>` deletes or replaces it in a throwaway worktree and runs the checks. Red names what depends on it. Nothing red means dead code *or* no coverage: check other entry points (cron, feature flags, other services, other tenants) before calling it dead.
3. **Co-change.** `grd cochange <file>` lists files that change in the same commits. They often share an invariant nobody wrote down.
4. **Git archaeology** for the why: `git log -L :<function>:<file>`, `git blame -w -C -C -C <file>` (add `--ignore-revs-file` if the repo has one), `git log -S "<identifier>"`, then `gh pr view <n>` and its review comments. Quote the commit or PR you rely on; a thin commit message is not a reason, say so instead of inventing one.
5. **Differential check instead of understanding.** When you need to change code whose internals you cannot follow, write the intended behavior change as one sentence. Everything else must stay identical: run the old and new code on the same inputs (recorded fixtures, production-like samples or generated ones) and diff the outputs. The old code is the oracle.
6. **Characterization tests**, only for money, permissions and state machines: write the invariants you believe hold as tests, they must pass on current code, and a planted bug must break them. They pin current behavior, bugs included, so do not use them as proof the behavior is right.
7. **Write your guess down for the owner or code owner.** One short line with your guess attached ("I think X exists for Y"), added to "Open for you", not a question that stops the work. For a whole area, write a one-page summary of how you think it works for them to strike what is wrong at the next checkpoint. Messaging a teammate leaves the machine: only on the owner's word.
8. **Build both**, only for a fork that is costly to reverse: two worktrees, each option until its tests run, then compare files touched, tests broken and surprises met. With agents, building is often cheaper than understanding.

Label what you learn: measured (command), inferred (file:line), guess. For a performance number, follow `../grounded/principles/explain-the-number.md`.

## 3. Stop

Stop when the answer is in, when the answer can no longer change the choice, or when the timebox runs out. Then:

- `grd investigate close I<n> --answer "<what the experiment showed>" --changed yes|no [--decision "<choice>"]`.
- Still unsure: apply the ask test (`../grounded/shared/rules.md`). Choose the cheapest reversible option and `grd decide add "<choice>" --why "<reason>" --confidence guess --reverse cheap|costly [--tripwire "<what fires when the guess is wrong>"]`. It shows up in "Open for you" (`grd open`). A costly guess needs the tripwire: grd prints a marker (`ASSUMPTION <slug>-D<n>`). Put it in the log line, metric or assert and commit it with the change.
- Block only for the three blockers in the rules (an irreversible or outward action, product direction with no default, a real contradiction): finish the independent work first, then `grd block "<question>" --why irreversible|direction|contradiction`.
- Worth keeping: when the area will be touched again, add a short note to the repo's own docs (or a per-directory CLAUDE.md) only if the owner's repo already keeps such notes. Each note names the files it covers and the commit it was checked at, so a reader can tell it is stale.
