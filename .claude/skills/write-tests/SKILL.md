---
name: write-tests
description: Rules for every test you add or change in this repo, covering what it asserts, what it must not do, and where it lives. Use when writing, changing, or reviewing tests.
---

# Write tests

Follow the [Testing strategy](../../../internal-docs/conventions/wallet-architecture.md#testing-strategy) of the wallet architecture and coding guidelines. It holds the rules for what a test asserts and what it must not do.

## Rules the guidelines do not state

- Do not write a test that only checks call counts. Counting a public effect, such as commit notifications, is an outcome.
- Do not assert private fields or a copy of production code.
- Before you add a test, grep the package's tests for the same unit. If another test already asserts the outcome under the same rule, extend that test or write none.
- Merge tests that differ only in their inputs into one table of cases: `it.each` in Vitest, a loop over cases under `node --test`.
- Do not add exports or flags to `src` so a test can reach private functions or state. Passing in a dependency so a test can supply a fake is fine.
- Keep a test file under 600 lines.
- Measure coverage with `vitest --coverage`, and delete tests that add nothing.

## Place it

Follow "When adding or moving tests" in `CLAUDE.md`. In short, a test lives with the package that owns the behavior, and a test that needs a sandbox, network, Docker, or credentials goes in its environment's suite.
