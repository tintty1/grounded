Loaded by: /here, every checkpoint, and the grounded-yolo report.
Adapted from pstack (MIT, Lauren Tan): skills/ketchup

# The catch-up layout

Catch the owner up on what changed since they last spoke, then lay out every call waiting on them so they can make it from your reply alone. Assume they remember their last message and nothing after it.

Keep it read-only: no code changes, no jobs started, nothing posted.

1. **One opening sentence** that names what waits on them, or says nothing does.
2. **What happened**, pictures first: screenshots the work produced, then a diagram if it explains a change (at most 6 boxes, 8 words each). Then one line per thing they asked for: what came of it, and whether it is done, running, failed or not checked. Under 100 words of text. Plain words: "the tests pass", not "CI green". No hashes or paths unless they need one to act.
3. **Open for you** (`grd open`). For each item, about 30 words: the call they own (approve, pick, merge), your pick, what it changes for users, the evidence behind your pick, and the risk, even when low. Riskiest first. For a choice between options, give each option's gain and cost.

Never mark something done that still waits on them. Never cut an item to stay short. A link can add depth, but the reply alone must be enough to decide. If nothing happened and nothing waits, say so and stop.
