# Brief: classify coverage-redundant tests

Read-only. Edit, move and delete nothing, and run no suites (they are already measured). Return a verdict list only.

## Background

The suite should hold outcome-driven tests: real HTTP through the package's server harness, a real database or chain where the package has one, and injected fakes rather than `vi.mock`. A test earns its place by asserting an observable rule no other test asserts.

Per-test V8 coverage of this package's own code marks each listed test as **redundant**: other tests already execute every byte it executes. Each entry in your review files gives the test, its covered unit count, and example tests whose coverage is a superset of it.

Coverage records which code ran, never what was asserted, so redundancy alone is not a verdict. Its blind spots:

- **Other packages.** Code outside this package is not measured, so a test of a dependency's rule (another `@obsidion/*` package, viem, a Solidity contract through a parity check) looks redundant. Grep the owning package's tests. Owner tests it: DELETE (tests live with the package that owns the code). Owner does not: KEEP and say "belongs in <package>".
- **Boundaries.** Empty, zero, too long, off-by-one: the same lines, distinct rules.
- **Concurrency.** Races, idempotency and ordering run the same lines as a single call.
- **Security.** Credentials, rate limits, proxy trust, CORS: the assertion is the protection.
- **Drift and parity.** Checks against `vendor/oxide`, `iac`, or another package's copy.

## Verdicts

- **DELETE**: another test already asserts the same outcome under the same rule; or a route or integration test asserts the outcome this lower-level test reaches through internals; or the test pins implementation detail (call counts, mock arguments, private fields, a copy of production code) instead of an outcome. Name the test that covers the outcome.
- **MERGE**: near-identical tests that become one `it.each`. Name the group. Only when it clearly shortens the file.
- **KEEP**: asserts a distinct observable rule. Name the rule in a few words.

Delete real duplicates and keep distinct rules. When unsure, KEEP and say why.

## Output

One line per listed test, using the exact names from the review files:

`<file> :: <full test name> :: DELETE|MERGE|KEEP :: <reason, max 20 words; a DELETE names the covering test>`

Then, per file, up to five observations: implementation-coupled tests, `vi.mock` or prototype patching and the seam that would replace it, tests that belong in another package, tests that copy production code, and suspected production bugs the tests reveal.
