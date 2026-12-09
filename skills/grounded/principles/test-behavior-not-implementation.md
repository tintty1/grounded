Loaded by: grounded Stage 1 (writing tests before red-first), and the reviewer's test check.
Adapted from pstack (MIT, Lauren Tan): skills/principle-test-behavior-not-implementation

# Test behavior, not implementation

A test is a claim about what users of the code can observe through its interface: return values, errors, state they can read back, effects on outside systems. Private helpers, internal call order and intermediate data are implementation.

Judge each test against two imagined edits:

1. **Break the behavior** (a wrong value, a skipped or doubled effect). The test must fail. Red-first already proves this half: the test fails on the base.
2. **Change the internals** and keep every observable result. The test must keep passing. The reviewer checks this half and rates low a test that pins internal calls.

Keep a test that catches the first edit and survives the second. Rewrite or delete the rest. Drive the code through its public interface with a concrete input, and derive the expected value from the requirement, not from the code under test. What an external service receives is behavior. A call to an internal helper is not. Assert the error type callers branch on, not the message text.
