import assert from "node:assert/strict"
import { test } from "node:test"
import { countCases, isTestSupport, testKind } from "./test-files.mjs"
import { evaluate, parseDiff, summarize } from "./test-growth.mjs"

const config = {
  budget: { netTestLines: 400, netTestCases: 15, newE2eSpecs: 2, newSandboxFiles: 1 },
  waiverLabel: "test-growth-ok",
  waiverPrefix: "Test growth:",
}
const packages = [
  { dir: "packages/sdk", name: "@obsidion/sdk" },
  { dir: "packages/web-wallet", name: "@obsidion/web-wallet" },
]

test("testKind follows the repo's suite conventions", () => {
  assert.equal(testKind("packages/sdk/test/a.test.ts"), "unit")
  assert.equal(testKind("packages/web-wallet/test/a.test.tsx"), "unit")
  assert.equal(testKind("packages/core/test/a.test.mjs"), "unit")
  assert.equal(testKind("packages/sdk/test/a.sandbox.test.ts"), "sandbox")
  assert.equal(testKind("packages/front-core/test/a.anvil.test.ts"), "env")
  assert.equal(testKind("packages/backend/account-service/test/a.pg.test.ts"), "env")
  assert.equal(testKind("packages/web-wallet/e2e/preflight/a.spec.ts"), "e2e")
  assert.equal(testKind("packages/sdk/src/test.ts"), null)
  assert.equal(testKind("packages/sdk/src/latest.ts"), null)
})

test("isTestSupport keeps helpers and fixtures with the tests", () => {
  assert.ok(isTestSupport("packages/web-wallet/test/fixtures/sandboxProfile.ts"))
  assert.ok(isTestSupport("packages/front-core/test/__test-helpers__/x.ts"))
  assert.ok(!isTestSupport("packages/web-wallet/src/ui/hooks.ts"))
})

test("countCases counts it, test and describe calls but not method calls", () => {
  const lines = [
    'describe("x", () => {',
    '  it("a", () => {})',
    '  it.each([1, 2])("b %s", () => {})',
    '  test.skip("c", () => {})',
    "  expect(/a/.test(s)).toBe(true)",
    "  const split = (x) => x",
  ]
  assert.equal(countCases(lines), 4)
})

const diff = `diff --git a/packages/sdk/test/a.test.ts b/packages/sdk/test/a.test.ts
new file mode 100644
--- /dev/null
+++ b/packages/sdk/test/a.test.ts
@@ -0,0 +1,3 @@
+it("a", () => {})
+it("b", () => {})
+// --- not a header
diff --git a/packages/sdk/src/a.ts b/packages/sdk/src/a.ts
--- a/packages/sdk/src/a.ts
+++ b/packages/sdk/src/a.ts
@@ -1 +1 @@
-old
+new
diff --git a/packages/web-wallet/test/b.test.tsx b/packages/web-wallet/test/b.test.tsx
deleted file mode 100644
--- a/packages/web-wallet/test/b.test.tsx
+++ /dev/null
@@ -1,2 +0,0 @@
-test("gone", () => {})
-x
diff --git a/packages/web-wallet/e2e/c.spec.ts b/packages/web-wallet/e2e/c.spec.ts
new file mode 100644
--- /dev/null
+++ b/packages/web-wallet/e2e/c.spec.ts
@@ -0,0 +1 @@
+test("e2e", async () => {})
`

test("parseDiff keeps test files with their status and lines", () => {
  const files = parseDiff(diff)
  assert.deepEqual(
    files.map((f) => [f.path, f.status, f.added.length, f.removed.length]),
    [
      ["packages/sdk/test/a.test.ts", "A", 3, 0],
      ["packages/web-wallet/test/b.test.tsx", "D", 0, 2],
      ["packages/web-wallet/e2e/c.spec.ts", "A", 1, 0],
    ],
  )
})

test("summarize totals per package and counts new E2E specs", () => {
  const { rows, total } = summarize(parseDiff(diff), packages)
  assert.deepEqual(
    rows.map(([name, r]) => [name, r.added, r.deleted, r.casesAdded, r.casesRemoved]),
    [
      ["@obsidion/sdk", 1, 0, 2, 0],
      ["@obsidion/web-wallet", 1, 1, 1, 1],
    ],
  )
  assert.equal(total.linesAdded, 4)
  assert.equal(total.linesRemoved, 2)
  assert.equal(total.newE2eSpecs, 1)
  assert.equal(total.newSandboxFiles, 0)
})

const over = {
  linesAdded: 500,
  linesRemoved: 50,
  casesAdded: 10,
  casesRemoved: 0,
  newE2eSpecs: 0,
  newSandboxFiles: 2,
}

test("evaluate measures net growth against each budget line", () => {
  const result = evaluate(over, config)
  assert.deepEqual(result.over, ["netTestLines 450 > 400", "newSandboxFiles 2 > 1"])
  assert.equal(result.waived, false)
})

test("evaluate waives only with both the label and a reason line", () => {
  const body = "Context.\n\nTest growth: the new sandbox suite replaces two E2E specs.\n"
  assert.equal(evaluate(over, config, { labels: ["test-growth-ok"], body }).waived, true)
  assert.equal(evaluate(over, config, { labels: [], body }).waived, false)
  assert.equal(
    evaluate(over, config, { labels: ["test-growth-ok"], body: "Test growth:" }).waived,
    false,
  )
  assert.equal(
    evaluate(over, config, { labels: ["test-growth-ok"], body }).reason,
    "the new sandbox suite replaces two E2E specs.",
  )
})
