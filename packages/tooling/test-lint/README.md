# @obsidion/test-lint

An ESLint ratchet over every test file, and the helpers, fixtures and setup files beside them. It bans test patterns that slow CI or hide failures. A change may not add one. The ones that predate a rule stay until someone removes them, and need no record.

`no-restricted-syntax` bans:

- skipped and focused tests, in Vitest and Playwright alike: `.skip`, `.only`, `.fixme`, `.skipIf` and `.runIf`;
- `waitForTimeout`, on any page;
- `sendEmptyTx(s)`. Produce a block with `advanceChain` in `packages/sdk/test/utils/helper.ts`.

Module mocks belong to `@obsidion/lint-config`, which bans them in the tests each package lists as migrated.

## Run it

```shell
pnpm lint:tests                        # what your branch changed since its merge base with origin/main
pnpm lint:tests path/to/a.test.ts      # the same, for the named files
pnpm lint:tests --base origin/v6       # against another branch
```

The check lints the working tree, so it includes uncommitted edits and new files. CI3 runs it as `scripts/run_test.sh test-lint`, against the pull request's target branch. A Claude Code hook (`.claude/hooks/test-lint.sh`) runs it on each test file that Claude edits.

## Fix a failure

Remove the violation from the line the check names. The check compares each changed test file with its merge base. An existing violation passes when it stays in its file, or its renamed file, with the same call text and test titles around it. Moving it within the file, reindenting it or reflowing it is fine. Moving it to another file is not. Inline `eslint-disable` comments have no effect.

## Add a rule

Add it to `eslint.config.mjs`. Its existing violations need no record, because the check compares each changed file with its merge base.
