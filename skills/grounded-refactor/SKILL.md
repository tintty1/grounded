---
name: grounded-refactor
description: "Use when the owner types /grounded-refactor, or asks to restructure, simplify, rename across files, split or merge modules, or delete an old API without changing behavior, in any repo. Runs grounded light with one fixed ask, behavior unchanged, proven by the existing tests plus a differential check of old and new code on the same inputs. Subtracts first, moves in small green steps, migrates callers and deletes the old API in the same PR, and reverts when the result fails a 30-second reader test."
license: MIT
compatibility: "Needs the grd CLI on PATH (Node 22+, git)."
---

# grounded-refactor

Change the shape, keep the behavior. Read `../grounded/shared/rules.md` first.

A refactor is `grounded` light with one fixed ask. If the change adds behavior, it is not a refactor: use `grounded` for that part.

## Steps

1. **State the goal in one sentence**: what gets simpler, and for whom. "A new reader can find where invoice totals come from without opening four files."
2. `grd init <slug> --light`. Write the plan with one ask: behavior unchanged. Its Proof is the existing tests plus a differential check:
   ```
   - A1: behavior is unchanged for every input the old code accepted
     Proof: `npm test && node scripts/diff-old-new.mjs fixtures/`
   ```
   The differential check runs the old code and the new code on the same inputs (recorded fixtures, production-like samples or generated ones) and diffs the outputs. The old code is the oracle. Weak tests: write that check before touching the code.
3. **Subtract first.** Delete dead code and layers that only forward before adding anything.
4. **Small green steps.** Each step ends with the checks passing and a commit. When an edit repeats across many call sites, write the codemod or script instead of editing by hand, prove it on the first unit, and commit it (`../grounded/principles/build-the-lever.md`).
5. **Move callers, then delete the old API, in the same PR.** Update tests that only protected the old internals, and delete tests that only pinned them.
6. **Equivalence**: run the differential check and the existing tests. Outputs differ: go back one step. Users can reach the changed code: run the main flow once on the real surface (`../grounded/shared/verify.md`).
7. **Simpler?** Can a new reader answer "where does X come from?" and "what can change X?" in under 30 seconds (`../grounded/principles/minimize-reader-load.md`)? If not, revert it and say so. That is a valid result.
8. `grd redfirst skip --why "refactor: behavior unchanged, covered by <tests> and the differential check"`. Adding a test file later voids the skip.
9. Review with `grounded-review`. In the triage, hold the reviewer to one question: did behavior change? A finding about style or a different design is low.
10. `grd prove`, `grd finish`, then "Open for you" (`grd open`).

## Never

- Mix a behavior change into the refactor PR. Split it out.
- Keep the old API "for compatibility" when no outside user depends on it.
