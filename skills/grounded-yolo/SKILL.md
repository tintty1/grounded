---
name: grounded-yolo
description: "Use when the owner types /grounded-yolo, or asks to build a feature or a whole app hands-off, overnight or without them. One input from the owner: the go on the plan. After the go, agents build to the end without asking: every choice follows a written decision policy (security, correctness, UX, performance, maintainability, reversibility) and is logged, hard stops park work behind a flag instead of waiting, independent PRs run in parallel, another model audits drift at each wave, the run wraps up at 80% of the budget, and it ends with a report of what works, what was cut and what waits on the owner."
license: MIT
compatibility: "Needs the grd CLI on PATH (Node 22+, git), a reviewer on another model, and the away-mode hooks (scripts/install.sh --hooks) for unattended runs."
---

# grounded-yolo

A feature or a whole app, built to the end without the owner. Their one input is the go on the plan. It runs `grounded` at size L, with the rules in `../grounded/shared/rules.md` applied strictly. Read both first.

## Before the go, with the owner

1. **Frame** the idea with guesses filled in, the owner strikes what is wrong (as in `grounded-think`).
2. `grd init <slug> --yolo`. Write an L plan (`grounded` Stage 0): In my words, asks with `Proof:` and `Verify:` lines, PRs with `After:` lines. For a new app, PR1 is a thin end-to-end slice that also sets up tests, lint, the e2e harness and `grounded-verify.json`.
3. Fill the three yolo sections: **Decision policy** (the defaults below, edited for this project), **Hard stops** (the list below), **Grants** (what the owner allows up front, like "may push the branch" or "may add MIT dependencies", or "none").
4. `grd budget --until <HH:MM | ISO | +4h>`. The agent cannot see a token cap, but it can read a clock.
5. Investigate the riskiest unknown, then the pre-mortem by another model (one round and one fix check).
6. Show the plan in at most 10 lines and wait for the owner's go. On their go: `grd go`. It records the plan and its hash, and turns away mode on until the budget ends.

## After the go, without the owner

1. **Never ask.** No question popups, and no ending a turn on a question. Each choice applies the policy, then `grd decide` names the rule it followed (for example "P3: UX"). A guess that is costly to undo sits behind a flag.
2. **Waves of parallel PRs.** `grd status` lists the PRs that can start. Each gets its own worktree, port and database (`../grounded/principles/separate-before-serializing-shared-state.md`). Per PR: red-first, build, Verify, review by another model (round limit and stop rule as in `grounded-review`), `grd prove`, `grd finish`. Commits stay local unless the plan grants a push.
3. **Seen red once.** Every Proof and every Verify must fail once before it counts: `grd evidence <An> --red` (the proof at the base with the new tests), `grd verify red <An> --why "<how the feature was off>"`. One that passes there proves nothing.
4. **Hard stop: park, do not wait.** `grd park <PRn> --why "<hard stop>" --question "<what the owner must decide>"`. The PR keeps a stub or an off flag, and the stub gets its own Verify: it must not crash. After 3 parks, or a fifth of the asks, wrap up early. Parking the must-not-break path or PR1's end-to-end slice ends the run: the plan was wrong, so report.
5. **3 failures on the same thing**: simplify, or cut the scope, and log it with `grd decide`. Cutting shows in the audit and the report as "cut since go".
6. **Audit at each wave end**: `grd audit` diffs the plan against the plan at the go and writes a prompt for another model. Run it on a subagent on another model, fix real drift, log the rest.
7. **Budget.** At 80% of the budget `grd pr start` refuses new PRs. Wrap up: no new work, finish or switch off what is half done, verify from a clean checkout.
8. **Limits.** After a context or usage limit, resume from `grd status`. Never re-init.
9. **Report**: `grd report`, then catch the owner up in `../grounded/principles/ketchup.md`: what works with evidence, every ask cut or weakened since the go, what is off behind flags, guesses (costly first) to approve or flip, parked PRs with their exact question, and a 5-minute "try it" script.

## Decision policy (default, the earlier rule wins a tie)

- **P1 Security and data.** Check permissions on every entry point. Validate input at the boundaries. No secrets in code. Never weaken auth to make something work.
- **P2 Correctness.** Money and state rules are enforced when data is written, not left to a background job. Every job, migration and script is safe to run twice or after a crash at any point (`../grounded/principles/make-operations-idempotent.md`).
- **P3 UX.** Follow the platform and the repo's design system. Every screen has empty, loading and error states. Keyboard access and labels work. Fewer steps wins.
- **P4 Performance.** No query per row in a loop. Paginate lists that can grow without limit. Measure before optimizing.
- **P5 Maintainability.** Match the repo's existing patterns. Boring, proven libraries. No new dependency when the standard library does it.
- **P6 Reversibility.** Still tied: the option cheapest to undo, behind a flag.

Most questions are "A or B, both fine". Settle them in this order: the nearest existing screen or endpoint wins, then the repo's Defaults list in CLAUDE.md, then the Recommended option, then P6. For scope: the smallest behavior that meets the ask, and list what was left out.

## Hard stops (unless the plan grants it)

Pushing or opening a PR on a shared remote. Deploying, or touching production data. Spending money or creating accounts. Using real credentials. Sending email or messages. Deleting user data. Adding a dependency with an unclear license.
