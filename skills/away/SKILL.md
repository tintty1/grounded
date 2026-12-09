---
name: away
description: "Use when the owner types /away, or says they are stepping away, going to bed, or will not answer for a while and the agent should keep working. Turns on away mode with grd away: no question popups, the ask test applied strictly, and a turn may end on a question only for a real blocker recorded with grd block."
license: MIT
compatibility: "Needs the grd CLI on PATH. The hooks that enforce away mode are installed by scripts/install.sh --hooks of the grounded repository."
---

# away

1. Run `grd away`, or `grd away --until <HH:MM | ISO | +4h>` when the owner said when they are back.
2. Confirm in one line: away until when, and what you are working on.
3. Keep working. Until the owner runs `/here`:
   - No question popups. The hooks turn one into "decide, log, list".
   - Apply the ask test in `../grounded/shared/rules.md` strictly. Pick the option that is cheapest to switch, keep it in one place, log it with `grd decide`, and keep going. It shows up in "Open for you".
   - A turn may end on a question only for one of the three blockers (an irreversible or outward action, product direction with no default, a real contradiction), after all independent work is done, recorded with `grd block "<question>" --why irreversible|direction|contradiction`.
   - Work that is done can end the turn normally, with a short summary.
