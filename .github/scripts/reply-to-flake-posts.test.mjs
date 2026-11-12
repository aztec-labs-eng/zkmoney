import assert from "node:assert/strict"
import { test } from "node:test"
import {
  entryFor,
  flakePost,
  flakeReply,
  patternEntries,
  testPath,
} from "./reply-to-flake-posts.mjs"

const yaml = `# header
channels:
  - ci: &ci_channel "#obsidion-ci"

names:
  - Thunkar: &Thunkar "U0689QRCE9L"
  - dbanks12: &dbanks12 "U03T2QRT1NW"

tests:
  - regex: 'scripts/run_test\\.sh packages/web-wallet e2e/'
    error_regex: "SAH pool is full"
    retry: true
    channel: *ci_channel
  - regex: "skipped"
    skip: true
  - regex: 'web-wallet e2e/onboarding/invitation\\.spec\\.ts'
    error_regex: 'Locator: getByRole\\(''heading'', \\{ name: ''You\\\\''re in!'' \\}\\)'
    retry: true
    channel: *ci_channel
    owners: [*Thunkar, *dbanks12]
`

const text =
  "<@U0689QRCE9L>: Test flaked on *main*: " +
  "`scripts/run_test.sh packages/web-wallet e2e/onboarding/invitation.spec.ts:16` " +
  "<http://ci.aztec-labs.com/ed1696c2c554684c>"

test("reads CI3's flake post and ignores other messages", () => {
  assert.deepEqual(flakePost(text), {
    mentions: ["U0689QRCE9L"],
    cmd: "scripts/run_test.sh packages/web-wallet e2e/onboarding/invitation.spec.ts:16",
    log: "http://ci.aztec-labs.com/ed1696c2c554684c",
  })
  assert.equal(flakePost("Test FAILED on *main*: `x` <http://ci.aztec-labs.com/l>"), undefined)
  assert.equal(flakePost(undefined), undefined)
})

test("reads the retry entries with their lines and owners", () => {
  assert.deepEqual(
    patternEntries(yaml).map(({ line, owners }) => ({ line, owners })),
    [
      { line: 10, owners: [] },
      { line: 16, owners: ["U0689QRCE9L", "U03T2QRT1NW"] },
    ],
  )
})

test("prefers the matching entry whose owners the post tags", () => {
  assert.equal(entryFor(patternEntries(yaml), flakePost(text)).line, 16)
  assert.equal(entryFor(patternEntries(yaml), { ...flakePost(text), mentions: [] }).line, 10)
  assert.equal(entryFor(patternEntries(yaml), { cmd: "other", mentions: [] }), undefined)
})

test("finds the test file a command runs", () => {
  assert.deepEqual(
    testPath("scripts/run_test.sh packages/web-wallet e2e/onboarding/invitation.spec.ts:16"),
    { path: "packages/web-wallet/e2e/onboarding/invitation.spec.ts", line: "16" },
  )
  assert.deepEqual(testPath("scripts/run_test.sh packages/sdk test/a.test.ts"), {
    path: "packages/sdk/test/a.test.ts",
    line: undefined,
  })
  assert.equal(testPath("scripts/run_test.sh packages/sdk typecheck"), null)
})

test("links the log, the test's line and the entry", () => {
  const post = flakePost(text)
  const blob = "https://github.com/org/repo/blob/abc"
  assert.equal(
    flakeReply(post, entryFor(patternEntries(yaml), post), "org/repo", "abc"),
    "Test <http://ci.aztec-labs.com/ed1696c2c554684c|flaked> on main: " +
      `<${blob}/packages/web-wallet/e2e/onboarding/invitation.spec.ts#L16|` +
      "scripts/run_test.sh packages/web-wallet e2e/onboarding/invitation.spec.ts:16>. " +
      "This is a known flake and it was retried. As owner, please address this flake and then " +
      `remove it from <${blob}/.test_patterns.yml#L16|flaky test patterns>.`,
  )
  assert.match(
    flakeReply(
      { ...post, cmd: "scripts/run_test.sh packages/sdk typecheck" },
      undefined,
      "o/r",
      "s",
    ),
    /: `scripts\/run_test.sh packages\/sdk typecheck`\. .*\.test_patterns\.yml\|/,
  )
})
