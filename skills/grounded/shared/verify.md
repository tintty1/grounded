# Verify: prove it on the real surface

Passing tests do not prove the feature works. Verify runs the path a user takes, on the running app, API or CLI, and would go red if the ask broke. Pick the cheapest check that does that, and stop there.

## What to run

| What changed | Verify with | Example |
|---|---|---|
| Logic only, nothing a user touches | Nothing more: the proof and the checks are enough | `pytest tests/test_totals.py` |
| API or webhook | A request to the running server with the check in the command | `curl -s :3011/api/export \| jq -e '.rows\|length > 0'` |
| CLI or script | Run it on a real input and compare the output | the CLI on a fixture folder, `diff` against the expected output |
| Library or engine, no server | A script that loads the built artifact through the host users load it with | `node verify/export.mjs`, loading `dist/runtime.wasm` through the Node loader |
| Background job | Trigger it once, then read the row it should change | run the sweep, then `psql -c "select status ..."` with a check |
| A screen or user flow | A Playwright steps file of the flow, screenshots at 3 sizes | `grd shots --steps e2e/export.json` |
| Already covered by the e2e suite | Only the matching spec, never the whole suite | `npx playwright test export.spec.ts` |
| Cannot be automated | Steps for the owner, listed in "Open for you". The flow does not wait | a real card payment, a phone, a real email |

## How much, by size

- **S**: if users see the change, run the flow it touches once and paste the output. Otherwise the tests are enough. No `grd`.
- **M**: one real-surface check per `UI:` or `API:` line of the PR, plus the must-not-break path. Not one per ask.
- **L**: also the matching e2e specs, and screenshots at phone, tablet and desktop sizes.

For a PR with a `UI:` line, the polish passes (`grounded-polish`) are part of Verify.

## In the plan

Put a `Verify:` line under the ask it proves, after its `Proof:` line:

```
- A2: an owner can export this month's invoices as CSV
  Proof: `npm test -- export`
  Verify: `curl -sf "$BASE/api/invoices/export?month=2026-12" | head -1 | grep -q '^id,date,total'`
- A3: a payment with a real card lands in the dashboard
  Proof: `npm test -- payments`
  Verify: manual: pay 1 EUR with a real card on /billing, check the row on /dashboard
```

A Verify command must reach the surface: the base URL, the CLI binary, or `grd shots --steps`. grd refuses a plain test runner (pytest, jest, vitest, go test, cargo test, npm test, node --test) as a Verify. That is what `Proof:` is for.

`grd finish` refuses a PR that has a `UI:` or `API:` line but no `Verify:` line on any of its asks.

## The verify recipe, once per repo

`grd verify init` writes `grounded-verify.json` at the repo root. Commit it: it is how any agent starts the app, so it belongs to the repo, not to `.grounded/`. It holds:

- `launch`: the command that starts the app (run it as a background job of your shell tool, never with a trailing `&`)
- `doctor`: a command that exits 0 only when the app is up and answering
- `baseUrl`: where it answers
- `seed`, `login`, `logs`, `stop`: how to load data, get a session, read the logs, and shut it down

Give each worktree its own port and database, so PRs built side by side do not share a server.

## A library or engine

A library or engine has no server. Its real surface is the built artifact (a wasm module, a native library, a package) loaded through the host its users load it with (a Node or Python loader, a browser page). `grd verify init --kind library` writes a recipe without `baseUrl`, `login` or `seed`: `launch` is the build command, `doctor` checks that the artifact exists, `host` names the loader. `grd verify` runs `launch` at HEAD before the doctor, and `grd prove` runs it before any proof or check, so nothing is checked against an artifact built from an older commit. grd records the commit each build ran at, per branch (each worktree builds its own artifact), and `grd finish` refuses a proof or Verify that ran on an artifact not built at its commit. Keep the build safe to run again, and gitignore what it writes.

A Verify is a script that loads the built artifact through that host and checks the ask on a real input. It is never the unit-test runner: the unit tests run the source, not what users load. For its red run, build the artifact from the base yourself and run `grd verify red`: it does not rebuild. The next `grd verify` builds from HEAD again.

Without a recipe the agent works out how to launch the app again on every task, or quietly falls back to unit tests.

## Commands

- `grd verify doctor`: is the surface up.
- `grd verify`: the doctor first, then every Verify of this PR's asks at HEAD. It records "surface up at <commit>". A run without the doctor counts as not verified, and the PR body says so.
- `grd verify red <An> --why "<how the feature was switched off>"`: seen red once. Switch the feature off (its flag off, or the base build on its own port) and run it: the Verify must fail.
- `grd verify manual <An>`: records a manual step as pending. The owner closes it with `grd verify manual <An> --done "<what you saw>"`. Until then the ask shows as unverified.
- `grd prove`: every proof, check and Verify once at the final commit.

A number that comes out of a Verify (a timing, a count) follows `../principles/explain-the-number.md`.
