Loaded by: grounded Stage 0 ("2 designs" step), and the reviewer's checks.
Adapted from pstack (MIT, Lauren Tan): skills/principle-model-the-domain

# Model the domain

Put the rules in a data structure instead of scattering them across conditionals. The right structure makes wrong states impossible to build and deletes branches.

- A state machine instead of several booleans or phase checks.
- A typed model instead of loose parameters.
- A map, registry or discriminated union instead of the same branch repeated across files.
- A reducer instead of ad hoc mutations.

When you name two designs in a plan, prefer the one where each piece of state has one owner.

Do not force it. Keep plain code when the shape is clear, local and unlikely to grow. Distrust an abstraction that adds a layer without removing a branch or a wrong state.

Signs you skipped this, which the reviewer flags: a second boolean that must stay in sync with the first, or an if/else chain that grew by one more branch for this feature.
