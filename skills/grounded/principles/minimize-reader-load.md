Loaded by: grounded-refactor, "Simpler?" step.
Adapted from pstack (MIT, Lauren Tan): skills/principle-minimize-reader-load

# Minimize reader load

Reader load is the work a reader does to understand code. It has two parts: the layers to trace between the question and the answer, and the hidden or changing state to hold in mind.

- Collapse layers that only forward: a wrapper with one caller, an adapter with no second implementation, a pass-through method. Inline them.
- Shrink the scope of state: a return value over a mutation, a local over a field, a field over module state. Derive a value instead of keeping two in sync.
- Name an invariant once, at the boundary, not in every consumer.

The test, which replaces counting lines: can a new reader answer "where does X come from?" and "what can change X?" in under 30 seconds? If the refactor does not pass it, it is not simpler. Revert it.
