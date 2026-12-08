---
name: test-review
description: LabsBox review pass. Applies the wallet guidelines' Testing strategy and the write-tests rules to the tests a pull request adds or changes.
---

# Test review

Apply the [Testing strategy](../../../internal-docs/conventions/wallet-architecture.md#testing-strategy) of the wallet architecture and coding guidelines, and `.claude/skills/write-tests/SKILL.md`, to the tests this pull request adds or changes, and to any `src` change made only to serve a test. Read code. Run nothing.

Every finding is non-blocking.

## Bar

- A finding names the rule the test breaks and quotes the code that breaks it.
- Recommend deleting a test only when a test this review keeps already asserts its outcome. Name that test. It is never another flagged test.
- Never flag a test that earns its place under the Testing strategy or the write-tests rules.
- Read the code under test before you call a test redundant. When you are unsure, stay silent.

## Report

Report at most five findings, the ones that remove the most test code first. Group the tests in one file that break the same rule into one finding, on the first of them, and list the other test names in it. Name the rule, give the reason in one sentence, and state the fix:

> **Repeats a rule:** rejects an expired session, as `test/auth/session.test.ts` "rejects expired tokens" already does. Delete it.
