Loaded by: grounded-yolo (parallel PRs), and grounded Stage 1 when PRs are built side by side.
Adapted from pstack (MIT, Lauren Tan): skills/principle-separate-before-serializing-shared-state

# Separate before serializing shared state

When several agents or processes might write the same file, branch, key, port or database, first ask: do they need one shared thing, or are they each publishing their own facts?

- By default give each one its own: its own worktree, branch, port, database and state folder. Merge only where the result needs it.
- Only when one shared target is a real rule of the system, serialize it with structure: a lock file, a single writer, phases one after another, compare-and-swap.
- An instruction like "be careful not to clash" is not concurrency control.

For PRs built in parallel: each worktree gets its own dev server port and database (the verify recipe says how), so one PR's migration or flaky run never touches another's.
