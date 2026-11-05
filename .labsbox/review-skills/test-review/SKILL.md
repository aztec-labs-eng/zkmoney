---
name: test-review
description: LabsBox review pass. Flags low-value tests that a pull request adds or changes, and src changes made only to serve a test.
---

# Test review

A test earns its place only by asserting an observable rule that no other test asserts. Review the tests this pull request adds or changes, and any `src` change made only to serve a test. Read code. Run nothing.

Every finding is non-blocking.

## Flag

1. **Pins implementation.** It asserts call counts, mock arguments, private fields, or a copy of production code instead of an outcome. Rewrite it to assert the outcome. Recommend deleting it only when a kept test already asserts that outcome, and name that test.
2. **Repeats a rule.** Another test already asserts the same outcome under the same rule, or a route or integration test asserts the outcome this test reaches through internals. Grep the package's tests for the unit under test, and compare inputs and expected outcomes. Delete it, and name the covering test. The covering test must be one this review keeps, never another flagged test.
3. **Copies a sibling.** It repeats a neighbor's assertion with other inputs. Merge them into `it.each`, but only when that clearly shortens the file.
4. **Mocks its own package.** A new `vi.mock` of a module in the same package, where the real module or an existing test hook would work. Use the real code.
5. **Exposes internals.** An export or flag added to `src` only so a test can reach a private function or state. Test the public behavior instead. Injecting a dependency so a test can pass an in-memory fake of a public interface is fine.
6. **Sits in the wrong package.** It tests a rule that another `@obsidion/*` package owns. Move it to that package, or delete it if the owner already tests the rule.

## Keep

Do not flag a test that is the only one to assert:

- a boundary: empty, zero, too long, off-by-one;
- concurrency, idempotency, or ordering;
- a security check: credentials, rate limits, proxy trust, CORS;
- drift or parity against `vendor/oxide`, `iac`, or another package's copy;
- a deliberate guard in `src` that sits behind a mock.

Read the code under test before you call a test redundant. When you are unsure, stay silent. A rule 2 finding needs a named covering test, and a rule 1 finding needs the quoted coupling.

## Report

Report at most five findings, the ones that remove the most test code first. Group the tests in one file that break the same rule into one finding, on the first of them, and list the other test names in it. Name the rule, give the reason in one sentence, and state the fix:

> **Repeats a rule:** rejects an expired session, as `test/auth/session.test.ts` "rejects expired tokens" already does. Delete it.
