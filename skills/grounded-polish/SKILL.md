---
name: grounded-polish
description: "Use when a PR of the grounded workflow changes screens (its plan entry has a UI: line), or when the owner types /grounded-polish or asks to screenshot, check or polish a page. Part of the Verify step for a PR with screens. Takes screenshots at several sizes with measured checks (horizontal scroll, clipped text, small tap targets, broken images, console and HTTP errors), then at most two polish passes judged by a different model looking at the screenshots, then final screens. Only runs when needed: backend-only PRs skip it."
license: MIT
compatibility: "Needs the grd CLI (Node 22+, git) and Playwright, which `grd browsers` installs once. Needs the app's dev server running."
---

# grounded-polish

A screen is checked twice: by the tool for what can be measured, and by a judge on a different model for what has to be seen. The builder never judges its own screens. For a PR with a `UI:` line this is part of Verify (`../grounded/shared/verify.md`).

## When it runs

- The PR's entry in the plan has a `UI:` line: `UI: /billing, /billing/new`, or `UI: steps:e2e/export-steps.json` for a flow. `grd finish` then requires the polish passes and clean final screens.
- In light mode (`grd init --light`) the polish passes are skipped, but a PR with a `UI:` line still needs clean final screens: go straight to `grd shots --final`.
- The owner asks for screenshots or polish of a page: run `grd shots <paths>` and report; no gate.
- A backend-only PR has no `UI:` line and skips all of this.

## Setup, once per repo

1. `grd browsers` if Playwright is missing (grd says so).
2. `grd config set ui.baseUrl http://localhost:<port>`.
3. Logged-in pages: save a session with `npx playwright codegen --save-storage=.grounded/auth.json <url>` (the owner logs in), then `grd config set ui.storageState .grounded/auth.json`. Never put credentials in a steps file.
4. Optional: `grd config set ui.sizes 375x812,768x1024,1440x900` (default phone, tablet, laptop, desktop) and `grd config set polish.passes 3` (default 2).

## Dev server

Start the project's own dev command as a background job of your shell tool, never with a trailing `&` in a foreground call. Poll until `ui.baseUrl` answers. Stop it when the PR is finished. Mute audio: grd already launches the browser muted.

## Flows

For a screen that needs clicks to reach (a modal, a filled form, a wizard step), write a steps file in the repo or under `.grounded/`:

```json
[{"goto": "/billing"}, {"shot": "billing"}, {"click": "text=Export"}, {"wait": "[role=dialog]"}, {"shot": "export-dialog"},
 {"fill": ["#from", "2026-01-01"]}, {"press": "Enter"}, {"wait": 500}, {"shot": "export-filled"}]
```

Shoot empty, loading and error states too when the feature has them: seed or mock the data the way the repo's own tests do.

## One pass

1. Fix what you know first, commit or not (the screens record whether the tree was dirty).
2. `grd polish prompt`: shoots every `UI:` page at every size into `polish/<PR>/pass-<n>/`, prints the measured errors and warnings, and writes `ask.md` for the judge. The pass focus is set by its number: structure first, then craft and the moment.
3. Open `contact-sheet.png` yourself to see what the judge will see, but do not send the judge your opinion.
4. Run the judge on `ask.md` and nothing else, and record who it was:
   - With `polish.command` set: `grd polish run`. The command must run a different model that can open image files. It saves `findings.md` and records the command.
   - Without it: start a subagent on a **different model** from yours that can read images (in Claude Code, the Agent tool with another `model`). Its prompt is the full text of `ask.md`. Save its reply verbatim as `pass-<n>/findings.md`, then `grd polish record --model <the model id you gave the subagent>`. A pass with no recorded judge does not count.
5. Triage every finding in `pass-<n>/triage.md`: `F1 accept: ...`, `F2 reject: ... evidence: ...`, `F3 defer: ...`.
6. Fix the accepted ones and measured errors. Then the next pass, until `polish.passes` are done (default 2). grd refuses a pass beyond that. The fixes accepted in the last pass go out without another look from the judge. The final screens still measure them.

Measure, do not nudge. When a finding is about one value (an offset, a gap, a width), measure what it must clear (the height of the bar it overlaps, the space on the smallest size) and set it once. A real run moved one offset across three passes (28, 36, 44, 48) by nudging.

## Final screens

After the last pass, commit, then `grd shots --final`. It always shoots every entry of the PR's `UI:` line at `ui.sizes` (it refuses paths, `--sizes` or `--steps`), and must have zero errors and at least one screenshot. Any later commit, or a change to the `UI:` line or `ui.sizes`, means running it again. `grd polish status` shows the counts per pass. Then continue with review and `grd finish`.

If the owner wants the screenshots in the PR, upload the contact sheet with their image upload tool when they ask. grd only links the local file.

## What the checks mean

- **error**: horizontal scroll, broken image, blank page, console error, uncaught exception, the page itself answering 4xx/5xx, or a redirect away from the requested path (usually a logged-out session: set `ui.storageState`). Finish refuses final screens with any.
- **warning**: a failed API call or asset (a 401 from `/api/me` on a login page can be expected), clipped text (overflow hidden without an ellipsis), text overflowing its box, and controls smaller than 24x24 px in both directions (a checkbox inside or tied to a label is fine). Worth reading; not a gate.

Screen-reader-only text (clipped or 1px boxes) is not reported. Each shot needs a distinct name.

Measured checks find breakage, not ugliness. A screen with zero errors can still be weak: that is what the judge is for.
