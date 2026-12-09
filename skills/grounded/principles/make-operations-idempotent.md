Loaded by: grounded Stage 0 (the "Runs twice:" line in Must not break), grounded-yolo policy P2, and the reviewer's checks.
Adapted from pstack (MIT, Lauren Tan): skills/principle-make-operations-idempotent

# Make operations idempotent

Every step that changes state must end in the right state however many times it runs, and wherever the last run stopped.

- Read the state that exists, compare it to the goal, apply only the difference. Never rely on what the last run meant to do.
- Anything a run leaves behind (a lock, a temp file, a half-written row, a claimed job) must be recognizable as stale by the next run.
- Write to a temporary path, then rename it into place.

The test, for every job, migration and script in the plan: what happens if it runs twice? What if it crashed halfway, at each step? Write the answer on a `Runs twice:` line under `## Must not break`. `grd plan check` refuses a plan whose files include a migration, job, worker, cron, queue or `.sql` file without it. If the answer depends on what was left behind, add a step that reconciles.
