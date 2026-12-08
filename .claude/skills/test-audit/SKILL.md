---
name: test-audit
description: Shrink one package's Vitest suite - folders that mirror src, per-test coverage, churn, and verified removal of redundant tests. Touches tests only, never src.
disable-model-invocation: true
argument-hint: <package dir, e.g. packages/front-core>
---

# Test audit

The goal is **fewer tests**. Delete only tests that add no coverage: `analyze.py` lists them, and `remove_tests.py` refuses any other. Among those, delete every test whose rule another test already asserts, and keep a test only for a rule no other test asserts. Coverage must not drop.

Change test files only. A test that passes only through a `vi.mock` of the wallet's own modules goes in the report as debt for the slice that owns its code. That slice moves the logic into the engine, or into its feature in `wallet-features`, and tests it in node with fakes, as the guidelines' [Testing strategy](../../../internal-docs/conventions/wallet-architecture.md#testing-strategy) says. An audit that adds code and keeps most tests has failed.

The target is `$ARGUMENTS`: one package directory with Vitest suites. Packages tested with `node --test` (such as `packages/core`) need a different hook, so stop and say so.

Keep scratch data in the session scratchpad (`$S` below). The scripts beside this file do the measuring: `run-pertest.sh`, `analyze.py`, `churn.py`, `remove_tests.py`, and the subagent brief `reviewer-brief.md`. Leave every change unstaged; the user stages and commits.

## 1. Map the suites

Read the package's `package.json` scripts and `vitest*.config.ts` files. List each suite, its file suffix, and what it needs (`.pg` needs Docker, `.anvil` needs Foundry, `.sandbox` needs a running Aztec sandbox). Measure every suite whose environment is available now, and name the ones you skip.

Then measure churn, before step 2 moves any file. `git log --follow` cannot follow an uncommitted move, so a moved file shows no history:

```bash
python3 -I .claude/skills/test-audit/churn.py <pkg> > $S/churn.txt
```

Done when you have a list of `vitest` configs to measure, the reason for each one you skip, and `$S/churn.txt`.

## 2. Mirror src in folders

If `test/` is flat, group the test files into folders that mirror `src/`: one folder per `src` area, plus `app/` for entry-point and boot tests. Keep `harness/`, `fixtures/` and global setup files at the top. Move with `git mv`, then add one `../` to every relative path in the moved files: imports, `vi.mock` paths, `new URL(..., import.meta.url)`, and `resolve(__dirname, ...)`. Grep `internal-docs/` and the CI config for the old paths.

Done when each suite passes with the same test count as before the move.

## 3. Take a baseline

Build the package's workspace dependencies first (`pnpm build:<target>`, or `pnpm build` in the dependency). A stale `dist` in a workspace dependency produces failures that look pre-existing. Then record per-test coverage:

```bash
.claude/skills/test-audit/run-pertest.sh <pkg> $S/before vitest.config.ts vitest.pg.config.ts
python3 -I .claude/skills/test-audit/analyze.py report $S/before <pkg> $S/review
```

`run-pertest.sh` exits 1 when a suite fails or times out, and 2 when a suite records nothing. Exit 2 means the suite was not measured: fix the cause and run again.

Done when every measured suite is green, or each red test is explained and the user knows about it. Fix nothing yet.

## 4. Classify the redundant tests

`analyze.py report` writes one review list per test file. Split those lists into three or four groups by `src` area, and send each group to a subagent in parallel. Give it the brief at `.claude/skills/test-audit/reviewer-brief.md`, its file list, and the rows of `$S/churn.txt` for those files. Before you act on a claim from a subagent's report, check it in the code. The reports have been wrong about which package owns a rule.

Done when every listed test has a verdict.

## 5. Delete

Write the DELETE verdicts to `$S/deletions.json` (test file to `it` titles) and run `remove_tests.py $S/deletions.json $S/review/removable.json` from the package directory. It deletes nothing if a title is not coverage-redundant. Remove what it prints as `MANUAL` by hand: an `it.each` row means one row edited out of the table. Then remove the helpers, imports and fixtures that only the deleted tests used. Test files are often outside the package `tsconfig`, so check them with a temporary config in `$S` that extends the package's, includes `test/**/*.ts`, and sets `noUnusedLocals`. Compare its errors with the same check at `HEAD`; the tests may already have type errors of their own.

Done when the temporary type check reports no new errors and Prettier is clean on the changed files.

## 6. Swap mocks (only when asked)

Skip this step unless the user asks to remove mocks. Then swap each `vi.mock` for real code or a test-only hook that already exists, with no `src` change: the real module, a seeding helper in place of a stubbed getter, an existing subscribe function in place of a mocked emitter, or `vi.stubGlobal` for a build-time global. Leave a mock in place when only a `src` change could remove it, and list it in the report.

A mock can let a test run a callback that the real module does not. Re-measure after each swap, and restore any coverage it drops.

Done when each remaining mock has a reason.

## 7. Verify

```bash
.claude/skills/test-audit/run-pertest.sh <pkg> $S/after vitest.config.ts vitest.pg.config.ts
python3 -I .claude/skills/test-audit/analyze.py compare $S/before $S/after
```

Done when the suites are green and `compare` exits 0 with equal covered bytes. The totals include each file's imports, `beforeAll` and `afterAll`. A `LOST` range means a deleted test added coverage, or a file lost its last test and its `beforeAll` stopped running: restore the test. Then run each suite once with its normal config.

## 8. Report

Give the user:

- tests and lines before and after, suite time before and after, and the coverage comparison;
- what was removed, grouped by reason, and what was kept despite redundancy, grouped by rule class;
- the high-churn test files (ratio near 1 over many commits) and the cause: spec churn, exact-message matching, or schema reads;
- if step 6 ran, the mocks swapped and those left with their reasons;
- production bugs, drift and dead code the audit found but did not fix;
- follow-ups that need a yes: merges into `it.each`, tests to move to their owning package, mocks that only a `src` seam could remove, tests that copy production code instead of using it.

Delete `$S/before`, `$S/after` and `$S/review` before you finish.

## Gotchas

- **Never add `@vitest/coverage-v8` with `pnpm add`.** The root `prepare` hook runs `git submodule update`, which resets `vendor/oxide` to the recorded pin and discards the user's submodule checkout. The per-test hook needs no coverage provider.
- `run-pertest.sh` copies its setup file into the package, because Vite refuses setup files outside the root. If it is interrupted, delete `pertest.setup.ts` and `vitest.pertest.*.ts` from the package.
- Coverage counts bytes of the transformed module, so the percentages are relative. The equality check in step 7 is exact.
