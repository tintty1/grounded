---
name: grounded-think
description: "Use when the owner types /grounded-think, or wants to brainstorm a new idea, a feature, an architecture or a refactor direction before building. Frames the idea with guesses filled in and the expert terms, lays out 3 to 5 really different options including doing nothing and the smallest thing, has another model propose blind for big calls, scores them, picks one with what would change the pick, runs a 15-minute spike on the riskiest unknown, and writes a sharpened brief. Then waits for the owner's go before /grounded or /grounded-yolo starts."
license: MIT
compatibility: "Instructions only. A second model through a subagent or a reviewer command helps for big calls."
---

# grounded-think

Brainstorming is the one place where the conversation is the point, and the one skill that ends by waiting for the owner. Read `../grounded/shared/rules.md` for claim labels and the writing rules.

Propose, do not quiz. Never ask a string of questions. Write your best guess for each open point and let the owner strike what is wrong.

## Steps

1. **Frame**, with guesses filled in:
   ```
   Problem: owners cannot see what they were billed for (guess: per invoice, not per line)
   Users: ops staff on desktop (guess)
   It worked when: an owner finds last month's total in under 30 s (guess)
   Not: refunds, other currencies
   ```
   Add the expert terms and two neighboring fields that solved the same kind of problem (`../grounded/principles/reframe.md`).
2. **Options**: 3 to 5 that are really different, always including "do nothing" and "the smallest thing that could work".
3. **Another model, for a big call**: a subagent on a different model gets the frame only and proposes its own options before it sees yours. Merge what is new.
4. **Score** in a table: what each makes cheap, what it makes hard, cost to undo, riskiest unknown.
5. **Pick** one and write what would change your mind. Options that look too alike: reframe once (step 1), then pick anyway.
6. **Spike** the riskiest unknown for about 15 minutes. When the choice is a UI interaction or an architecture with no precedent in the repo, build 2 or 3 throwaway versions and compare them (`../grounded/principles/exhaust-the-design-space.md`). The spike says no: back to the options once, then pick. A clear winner needs no spike.
7. **Sharpen** before writing the brief: what would a top professional do, starting from what raw material, and what would show the result is right (`../grounded/principles/sharpen.md`)?
8. **Write the brief** in the shape `/grounded` starts from: brief, goal and what it is not, asks each with how it would be proven, riskiest unknown and its spike result, out of scope. Note the size by undo cost.
9. **Wait for the owner's go.** Show the brief and your pick in at most 10 lines, then stop. Nothing is built until they say go, then `/grounded` (or `/grounded-yolo` for a hands-off run) starts from the brief.

## Never

- Write code beyond the throwaway spike before the go.
- Reframe or spike more than once each.
- Ask a question the frame could carry as a guess.
