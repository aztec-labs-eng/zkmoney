---
name: write-tests
description: Rules for every test you add or change in this repo, covering what it asserts, what it must not do, and where it lives. Use when writing, changing, or reviewing tests.
---

# Write tests

A test earns its place only by asserting an observable rule that no other test asserts.

## Assert outcomes

- Assert what a caller or user observes: a return value, stored state, an emitted event, rendered behavior.
- Do not write a test that only checks call counts or the arguments a call received. Counting a public effect, such as commit notifications, is an outcome.
- Do not assert private fields or a copy of production code.
- Do not assert that a mock or fake behaves as configured.
- Before you add a test, grep the package's tests for the same unit. If another test already asserts the outcome under the same rule, extend that test or write none.
- Merge tests that differ only in their inputs into one table of cases: `it.each` in Vitest, a loop over cases under `node --test`.

## Use fakes, not mocks

- Unit tests run in node and use in-memory fakes of public interfaces. Every fake has a contract test that runs the same cases against the real implementation.
- Do not `vi.mock` `@obsidion/*`, `src/` modules, the design system, or the router.
- A fake never computes a derived value, such as a nullifier, address, salt, hash, or key, from inputs the test controls. Stub that value at the boundary, and cover the real derivation once against the real implementation.
- Do not add exports or flags to `src` so a test can reach private functions or state. Passing in a dependency so a test can supply a fake is fine.

## Never

- read source files in a test;
- assert copy text;
- use snapshots;
- let a test file grow past 600 lines.

## Keep

Keep a test that is the only one to assert:

- a boundary: empty, zero, too long, off-by-one;
- concurrency, idempotency, or ordering;
- a security check: credentials, rate limits, proxy trust, CORS;
- drift or parity against `vendor/oxide`, `iac`, or another package's copy;
- a deliberate guard in `src` that sits behind a mock.

## Place it

Follow "When adding or moving tests" in `CLAUDE.md`. In short, a test lives with the package that owns the behavior, and a test that needs a sandbox, network, Docker, or credentials goes in its environment's suite.
