import assert from "node:assert/strict"
import { test } from "node:test"
import { failedTests, failurePost, namesFile, testFile } from "./file-main-failures.mjs"

const status = (context, state = "failure", at = "2026-11-06T10:05:00Z") => ({
  context,
  state,
  target_url: "http://ci.aztec-labs.com/l",
  created_at: at,
})

test("keeps only the test commands that failed in this attempt", () => {
  const statuses = [
    status("ci/scripts/run_test.sh packages/sdk test/a.test.ts"),
    status("ci/scripts/run_test.sh graph-check", "success"),
    status("ci/x-full"),
    status("deploy"),
    status(
      "ci/scripts/run_test.sh packages/sdk test/old.test.ts",
      "failure",
      "2026-11-06T09:00:00Z",
    ),
  ]
  assert.deepEqual(
    failedTests(statuses, "2026-11-06T10:00:00Z"),
    new Map([["scripts/run_test.sh packages/sdk test/a.test.ts", "http://ci.aztec-labs.com/l"]]),
  )
})

test("names the test file a command runs, and none for a suite", () => {
  assert.equal(
    testFile("scripts/run_test.sh packages/web-wallet e2e/onboarding/drawn-tag.spec.ts:13"),
    "drawn-tag.spec.ts",
  )
  assert.equal(
    testFile("scripts/run_test.sh packages/web-wallet test/ui/activity/feedSources.test.ts"),
    "feedSources.test.ts",
  )
  assert.equal(testFile("scripts/run_test.sh packages/sdk test/reorg.e2e.ts"), "reorg.e2e.ts")
  assert.equal(testFile("scripts/run_test.sh packages/backend/account-service test:pg"), undefined)
})

test("matches an issue that names the file, not one that names a longer file", () => {
  assert.ok(namesFile("`test/engine/account.test.ts` flakes", "account.test.ts"))
  assert.ok(namesFile("Account.test.ts flakes", "account.test.ts"))
  assert.ok(!namesFile("previousAccount.test.ts flakes", "account.test.ts"))
  assert.ok(!namesFile("x-account.test.ts flakes", "account.test.ts"))
})

test("links the run, issue and log from their words rather than showing the URLs", () => {
  const cmd = "scripts/run_test.sh packages/web-wallet typecheck"
  const filed = [
    {
      cmd,
      issue: { title: `Test failed on main: ${cmd} <a&b>`, url: "https://linear.app/i/ZKM-1" },
      log: "http://ci.aztec-labs.com/l",
      seeAlso: ["ZKM-2"],
    },
    { cmd, issue: { title: "T", url: "https://linear.app/i/ZKM-3" }, log: "none", seeAlso: [] },
  ]
  assert.equal(
    failurePost("<@U1>", "0dafafab9710bad0", "https://github.com/r/actions/runs/1", filed),
    "<@U1>: 2 test(s) <https://github.com/r/actions/runs/1|failed on main at 0dafafab97>. " +
      "LabsBox is looking into it.\n" +
      `• \`${cmd}\`: Linear issue assigned to you: ` +
      `<https://linear.app/i/ZKM-1|Test failed on main: ${cmd} &lt;a&amp;b&gt;>. ` +
      "<http://ci.aztec-labs.com/l|See CI log>. See also ZKM-2.\n" +
      `• \`${cmd}\`: Linear issue assigned to you: <https://linear.app/i/ZKM-3|T>.`,
  )
})
