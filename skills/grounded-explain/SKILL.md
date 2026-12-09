---
name: grounded-explain
description: "Use when the owner types /grounded-explain, or asks how some code works, why it is shaped the way it is, what a module or flow does, or how to do something in a repo. Reads the code first, answers in 3 lines, then walks through it with file:line references, defining terms as they come up, with diagrams that add one part at a time. Reads git history only for a why question, cites commits and PRs, and labels each claim. Never stops to ask."
license: MIT
compatibility: "Instructions only. Uses git and, for PR threads, the gh CLI when available."
---

# grounded-explain

Explain code so the owner understands it on the first read. Read `../grounded/shared/rules.md` for claim labels and the writing rules. Never stop to ask what they meant: take the most likely reading, say which one you took in one clause, and answer.

## Pick the mode

From `../grounded/principles/technical-writing.md`:

- "How does X work?" or "what is X?": an **explanation**. Context, the mechanism, the decisions behind it.
- "How do I do X?": a **how-to**. Numbered steps with the real commands, the condition before the step, the common case first.

Do not mix them. When a question asks both, answer the one they asked first and link the other in one line.

## Steps

1. **Read the code.** Follow the path from the entry point to the answer. Run it when reading is not enough (a test, a REPL call, a script).
2. **Answer in 3 lines.** The smallest complete answer, before any detail. If that is enough, stop there.
3. **Walk through it** with file:line references, in the order the code runs. Define each project term the first time it comes up, in plain words. Do not paste code: point at it.
4. **Diagrams that add one part at a time.** A flow or a state change is easier as a picture. Draw a series, each adding one piece, never one diagram with everything. Mermaid, and never a `;` anywhere in the source (it breaks the owner's editor): use line breaks.
5. **Why, only for a why question.** Read the history: `git log -L :<function>:<file>`, `git blame -w -C -C -C`, `git log -S "<identifier>"`, then `gh pr view <n>` and its review comments. Cite the commit or PR you rely on. A thin commit message is not a reason: say "the record does not say why" instead of inventing one.
6. **Gaps and labels.** Label each claim that matters: measured (you ran it), inferred (file:line), guess. End with what you could not settle and how to settle it.

## Shape of the answer

- The answer first. Short sentences, plain words, one idea per sentence (`../grounded/principles/unslop.md`).
- A concrete example beats a general sentence: a real input and what the code does with it.
- When the explanation will be shared with the team, offer once to turn it into a page.
