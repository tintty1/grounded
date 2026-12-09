Loaded by: grounded-fix, Root cause step.
Adapted from pstack (MIT, Lauren Tan): skills/principle-fix-root-causes

# Fix root causes

Fix the fault, not the place where it showed up. The root cause is the first place the system did something it should not, or failed to handle a state it should handle.

- Reproduce first. Ask "why" until the answer is a wrong decision in the code. When stuck, add logging and read the actual state.
- Ask whether the state that triggered the symptom is legitimate. If it is, handle it where the code broke. If it should never exist, a check there hides the bug: find what produced the state. Guards, retries, swallowed errors and clamped values usually hide one.
- Fix the pattern, not the instance. Search for every place with the same fault and fix those too, or list them.
- If finding the deciding fact took a deep dig, propose the cheap always-on signal (a log line, a metric, an assert) that would have shown it at first look.
