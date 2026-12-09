Loaded by: grounded-fix (performance), and any Verify that produces a number.
Adapted from pstack (MIT, Lauren Tan): skills/principle-explain-the-number

# Explain the number

A number with no explanation proves nothing.

- **Write the decision before you run.** Name the result that would change it, and the noise floor. Stop when the spread between runs is larger than the effect.
- **Ask "why not double?"** Name the resource or code path that bounds the result, from a profile or counters taken during the run. A guess from reading code is not a limit.
- **List what else the number could be measuring**: errors, skipped or cached work, code that never ran, an untuned side, noise. Rule out each one with evidence.
- **Keep the run count, the spread and the limit with the number** wherever you report it.

The verdict of a performance comparison is one of: faster, slower, no difference, inconclusive.
