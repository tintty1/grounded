---
name: grounded-polish
description: "Use when a PR of the grounded workflow changes screens (its plan entry has a UI: line), or when the owner types /grounded-polish or asks to screenshot, check or polish a page. Takes screenshots at several sizes with measured checks (horizontal scroll, clipped text, small tap targets, broken images, console and HTTP errors), then runs polish passes judged by a different model looking at the screenshots, then final screens. Only runs when needed: backend-only PRs skip it."
license: MIT
compatibility: "Needs the gd CLI (Node 22+, git) and Playwright, which `gd browsers` installs once. Needs the app's dev server running."
---

# grounded-polish

A screen is checked twice: by the tool for what can be measured, and by a judge on a different model for what has to be seen. The builder never judges its own screens.

## When it runs

- The PR's entry in the plan has a `UI:` line: `UI: /billing, /billing/new`, or `UI: steps:e2e/export-steps.json` for a flow. `gd finish` then requires the polish passes and clean final screens.
- The owner asks for screenshots or polish of a page: run `gd shots <paths>` and report; no gate.
- A backend-only PR has no `UI:` line and skips all of this.

## Setup, once per repo

1. `gd browsers` if Playwright is missing (gd says so).
2. `gd config set ui.baseUrl http://localhost:<port>`.
3. Logged-in pages: save a session with `npx playwright codegen --save-storage=.grounded/auth.json <url>` (the owner logs in), then `gd config set ui.storageState .grounded/auth.json`. Never put credentials in a steps file.
4. Optional: `gd config set ui.sizes 375x812,768x1024,1440x900` (default phone, tablet, laptop, desktop) and `gd config set polish.passes 3` (default 2).

## Dev server

Start the project's own dev command as a background job of your shell tool, never with a trailing `&` in a foreground call. Poll until `ui.baseUrl` answers. Stop it when the PR is finished. Mute audio: gd already launches the browser muted.

## Flows

For a screen that needs clicks to reach (a modal, a filled form, a wizard step), write a steps file in the repo or under `.grounded/`:

```json
[{"goto": "/billing"}, {"shot": "billing"}, {"click": "text=Export"}, {"wait": "[role=dialog]"}, {"shot": "export-dialog"},
 {"fill": ["#from", "2026-01-01"]}, {"press": "Enter"}, {"wait": 500}, {"shot": "export-filled"}]
```

Shoot empty, loading and error states too when the feature has them: seed or mock the data the way the repo's own tests do.

## One pass

1. Fix what you know first, commit or not (the screens record whether the tree was dirty).
2. `gd polish prompt`: shoots every `UI:` page at every size into `polish/<PR>/pass-<n>/`, prints the measured errors and warnings, and writes `ask.md` for the judge. The pass focus is set by its number: structure first, then craft and the moment.
3. Open `contact-sheet.png` yourself to see what the judge will see, but do not send the judge your opinion.
4. Run the judge on `ask.md` and nothing else:
   - With `polish.command` set: `gd polish run`. The command must run a different model that can open image files.
   - Without it: start a subagent on a **different model** from yours that can read images (in Claude Code, the Agent tool with another `model`). Its prompt is the full text of `ask.md`. Save its reply verbatim as `pass-<n>/findings.md`.
5. Triage every finding in `pass-<n>/triage.md`: `F1 accept: ...`, `F2 reject: ... evidence: ...`, `F3 defer: ...`.
6. Fix the accepted ones and measured errors. Then the next pass, until `polish.passes` are done.

## Final screens

After the last pass, commit, then `gd shots --final`. It must have zero errors; warnings are listed in the PR body. `gd polish status` shows the counts per pass. Then continue with review and `gd finish`.

If the owner wants the screenshots in the PR, upload the contact sheet with their image upload tool when they ask; gd only links the local file.

## What the checks mean

- **error**: horizontal scroll, broken image, blank page, console error, uncaught exception, HTTP 4xx/5xx. Finish refuses final screens with any.
- **warning**: clipped text (overflow hidden without an ellipsis), tap targets under 24x24 px. Worth fixing; not a gate.

Measured checks find breakage, not ugliness. A screen with zero errors can still be weak: that is what the judge is for.
