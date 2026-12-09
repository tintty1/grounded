---
name: grounded-fix
description: "Use when the owner types /grounded-fix, or reports a bug, a slow path or a security hole to fix or diagnose, in any repo. One loop with three kinds of proof: a failing test with a named message, a baseline number, or a proof of concept. Reproduces on the real surface, finds the root cause, fixes it and sees the proof flip on the same surface, then proves the one fact the fix is safe because of. 'Diagnose only' stops before the fix, and with a threat model and a list of entry points it audits an area for security holes."
license: MIT
compatibility: "M and L fixes need the grd CLI on PATH (Node 22+, git). An S fix needs nothing."
---

# grounded-fix

Fix the cause, prove it on the surface where it broke, and never stall on a question you can decide. Read `../grounded/shared/rules.md` first.

## Size

Say the size and the reason in one line (rules in `shared/rules.md`). A fix touching money, auth, data or a contract is L.

- **S**: no grd. Reproduce, fix, and paste the failing output before and the passing output after. Run the repo's checks, commit.
- **M**: `grd fix <slug> --repro "<the repro command>" --light`. One review round.
- **L**: `grd fix <slug> --repro "<the repro command>"`. Review up to `review.rounds` (default 2). No pre-mortem.

`grd fix` writes a one-PR plan whose A1 Proof is the repro. Fill its In my words, Brief, Goal and Files, then `grd plan check` and `grd pr start PR1` on a branch.

## Steps

1. **Reproduce on the real surface**: the app, the API or the CLI where it was seen. Then pin it with one of three proofs:
   - **Bug**: a failing test whose assertion message names the behavior, like `REFUND_DOUBLE_COUNTED`.
   - **Performance**: a baseline number. Write which result would change the decision before you run, run it several times, and keep the spread with the number (`../grounded/principles/explain-the-number.md`).
   - **Security**: a proof of concept, a request or test that shows the hole.
2. **Find the cause.** List your guesses. Narrow them with `git bisect`, logging, or predict-then-run. Code you do not understand: open a card with `grounded-investigate`.
3. **Root cause in one sentence**: "X happens because Y at file:line". Ask whether the state that triggered it is legitimate. If not, a guard where it broke hides the bug. Fix every instance of the pattern (`../grounded/principles/fix-root-causes.md`).
4. **Fix it, and see the proof flip on the same surface.** `grd redfirst --expect "<message>" -- <test command>` for a test. For performance, try one idea at a time and keep or revert each: don't do it, do it less, do it later, do it at the same time as other work, do it cheaper. The verdict is faster, slower, no difference, or inconclusive.
5. **The one fact the fix is safe because of.** Prove it with a run and say how far you got: 1 said so, 2 pointed at the line, 3 walked it, 4 ran it, 5 reproduced it in the app.
6. **After 2 failed fixes, stop** and test the premise: write the sentence both fixes assumed, and find an observation that would differ if it were false.
7. M and L: `grd verify` if users reach the fix (`../grounded/shared/verify.md`), `grounded-review`, `grd prove`, `grd finish`. Then "Open for you" (`grd open`).

## Diagnose only

When the owner says "diagnose only", or asks why something is slow or broken without asking for a fix: run steps 1 to 3, then report the root cause, the proof, the fix you would make and its risk. Change no code.

**Security audit of an area** ("find holes in X", not "fix this hole"): diagnose only, plus:

1. Write the threat model: who attacks, what they control, what they want. Start from the default threat model grounded-review uses (hostile users and callers, an honest but fallible team).
2. List the entry points: routes, handlers, commands, jobs, message consumers, uploads, webhooks.
3. Trace each untrusted input to where it is used. Check: permission on every entry point the way the repo does it, injection (SQL, shell, path, template), reaching another user's records by changing an ID, server-side requests to user-given URLs, mass assignment, secrets in code or logs, unsafe deserialization, dependencies.
4. Each finding needs a proof of concept, rated by what can happen under the threat model. End in findings, not fixes. Each fix is its own `/grounded-fix`.

## Never

- Weaken a proof to make it pass. A proof that cannot pass yet is a result: report it.
- Ask the owner what the ask test can settle. Log it with `grd decide` and keep going.
