Loaded by: grounded-refactor (repeated edits), and grounded-yolo.
Adapted from pstack (MIT, Lauren Tan): skills/principle-build-the-lever

# Build the lever

When an edit is not trivial and repeats, write the tool that does it (a codemod, a script, a generator, a check you can rerun) instead of editing by hand. The bar is triviality, not the number of repeats.

- Do the first unit by hand. Then write the tool and prove it by rerunning it on that unit.
- Make it safe to rerun.
- Build the smallest script that does the job, never a framework.
- Commit it when the work outlives the session, so the next person can run it on code that lands later.

Skip it only for a couple of obvious edits. If the diff has no script and the edit touched 30 call sites by hand, the lever was skipped.
