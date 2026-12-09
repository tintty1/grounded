Loaded by: grounded-explain (choosing the mode), and anything that writes docs, a README or a PR body.
Adapted from pstack (MIT, Lauren Tan): skills/technical-writing

# Technical writing

Write so a tired engineer understands on the first read.

## Pick one mode per document

- **Tutorial**: learning by doing. Every step gives a visible result, and you say what the reader should see.
- **How-to**: steps to a goal ("how do I"). Numbered commands, the condition before the step, the common case first.
- **Reference**: facts to look up. Dry, complete, shaped like the thing it describes.
- **Explanation**: understanding and why ("how does it work"). Context, decisions, constraints, alternatives. Opinion belongs here and nowhere else.

Do not mix modes. Split and link instead.

## Sentences

- Talk to the reader as "you", present tense. Say who does what.
- One instruction per sentence. Split anything past about 25 words.
- The real name of the symbol, file, flag or command, in code font. Not a synonym.
- The short everyday word: "use", not "utilize". No jargon you invented. Define a term the first time.
- Be specific: not "schema changes can cause issues" but "a column rename fails the build".
- Keep "only" and "not" next to the word they change. Every "it" and "this" points at one obvious thing.
- Headings carry the point. Numbered lists for sequences, bullets for the rest.
- Every count or path claim is true at the commit that lands it.

Then run `unslop.md` over it.
