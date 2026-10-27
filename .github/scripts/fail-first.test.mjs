import assert from "node:assert/strict"
import { test } from "node:test"
import {
  addedLineNumbers,
  casesForFile,
  cheapBuildSet,
  loadError,
  parseJunit,
  prTests,
  selectTests,
  statusOf,
  verdict,
} from "./fail-first.mjs"

const packages = [
  { dir: "packages/core", name: "@obsidion/core", test: "node --test", build: true, deps: [] },
  {
    dir: "packages/contracts",
    name: "@obsidion/contracts",
    test: "vitest run",
    build: true,
    deps: ["@obsidion/core"],
  },
  {
    dir: "packages/sdk",
    name: "@obsidion/sdk",
    test: "CI=true vitest run",
    build: true,
    deps: ["@obsidion/contracts"],
  },
  {
    dir: "packages/passkey-web",
    name: "@obsidion/passkey-web",
    test: "vitest run",
    build: true,
    deps: ["@obsidion/core"],
  },
  {
    dir: "packages/web-wallet",
    name: "@obsidion/web-wallet",
    test: "vitest run",
    build: true,
    deps: ["@obsidion/sdk", "@obsidion/passkey-web", "@obsidion/lint-config"],
  },
  { dir: "packages/lint-config", name: "@obsidion/lint-config", test: "", build: false, deps: [] },
  {
    dir: "packages/generation-v5",
    name: "@obsidion/generation-v5",
    test: "",
    build: true,
    deps: [],
  },
]

test("selectTests runs added and edited unit tests and names each skip", () => {
  const { run, skipped } = selectTests(
    [
      { status: "A", path: "packages/web-wallet/test/a.test.ts" },
      { status: "M", path: "packages/core/test/b.test.mjs" },
      { status: "D", path: "packages/core/test/gone.test.mjs" },
      { status: "M", path: "packages/web-wallet/src/a.ts" },
      { status: "A", path: "packages/sdk/test/c.sandbox.test.ts" },
      { status: "A", path: "packages/web-wallet/e2e/d.spec.ts" },
      { status: "A", path: "packages/generation-v5/test/e.test.ts" },
      { status: "A", path: "scripts/f.test.mjs" },
    ],
    packages,
  )
  assert.deepEqual(
    run.map((r) => [r.path, r.runner]),
    [
      ["packages/web-wallet/test/a.test.ts", "vitest"],
      ["packages/core/test/b.test.mjs", "node"],
    ],
  )
  assert.deepEqual(
    skipped.map((s) => s.reason),
    [
      "sandbox test",
      "e2e test",
      "@obsidion/generation-v5 has no Vitest or node --test suite",
      "outside a package",
    ],
  )
})

test("cheapBuildSet builds the dependencies that reach no heavy package", () => {
  const heavy = ["@obsidion/contracts", "@oxide/*"]
  assert.deepEqual(cheapBuildSet(["@obsidion/web-wallet"], packages, heavy), [
    "@obsidion/core",
    "@obsidion/passkey-web",
  ])
  assert.deepEqual(cheapBuildSet(["@obsidion/core"], packages, heavy), [])
})

const baseSource = `describe("useBack", () => {
  it("pops", () => {
    expect(1).toBe(1)
  })

  it("falls back", () => {
    expect(navigate).toHaveBeenCalledWith("/contacts")
  })
})
`
const headSource = `describe("useBack", () => {
  it("pops", () => {
    expect(1).toBe(1)
  })

  it("falls back", () => {
    expect(navigate).toHaveBeenCalledWith("/contacts", { replace: true })
  })

  it(\`admits \${LIMIT}\`, () => {})
})
`

test("prTests finds added titles and existing tests with added lines", () => {
  const diff = "@@ -7 +7 @@\n-a\n+b\n@@ -9,0 +10,2 @@\n+c\n+d\n"
  assert.deepEqual([...addedLineNumbers(diff)], [7, 10, 11])
  assert.deepEqual(
    prTests(baseSource, headSource, addedLineNumbers(diff)).map((t) => [t.title, t.change]),
    [
      ["falls back", "edited"],
      ["admits ${LIMIT}", "added"],
    ],
  )
})

const vitestXml = `<testsuites>
  <testsuite name="test/useBack.test.tsx">
    <testcase classname="test/useBack.test.tsx" name="useBack &gt; falls back" time="0.01"></testcase>
    <testcase classname="test/useBack.test.tsx" name="useBack &gt; admits 5000 USD" time="0.01">
      <failure message="expected 1 to be 2" type="AssertionError">x</failure>
    </testcase>
    <testcase classname="test/useBack.test.tsx" name="useBack &gt; later" time="0"><skipped/></testcase>
  </testsuite>
  <testsuite name="test/broken.test.ts">
    <testcase classname="test/broken.test.ts" name="test/broken.test.ts" time="0">
      <failure message="Failed to resolve entry for package &quot;@obsidion/sdk&quot;." type="Error">x</failure>
    </testcase>
  </testsuite>
</testsuites>`

const nodeXml = `<testsuites>
	<testcase name="drops direction overrides" time="0.001" classname="test" file="/repo/packages/core/test/plainText.test.mjs"/>
	<testsuite name="group">
	<testcase name="fails" time="0.001" classname="test" file="/repo/packages/core/test/plainText.test.mjs"><failure type="testCodeFailure" message="boom">x</failure></testcase>
	</testsuite>
</testsuites>`

test("parseJunit reads Vitest and node --test reports", () => {
  const vitest = parseJunit(vitestXml)
  assert.deepEqual(
    vitest.map((c) => [c.name, c.status]),
    [
      ["useBack > falls back", "passed"],
      ["useBack > admits 5000 USD", "failed"],
      ["useBack > later", "skipped"],
      ["test/broken.test.ts", "failed"],
    ],
  )
  const node = parseJunit(nodeXml)
  assert.deepEqual(
    node.map((c) => [c.name, c.status, c.message]),
    [
      ["drops direction overrides", "passed", ""],
      ["fails", "failed", "boom"],
    ],
  )
  assert.equal(
    casesForFile(node, "packages/core/test/plainText.test.mjs", "packages/core", "/repo").length,
    2,
  )
  assert.equal(
    casesForFile(
      vitest,
      "packages/web-wallet/test/useBack.test.tsx",
      "packages/web-wallet",
      "/repo",
    ).length,
    3,
  )
})

test("loadError tells a file that failed to load from one with a failing test", () => {
  const cases = parseJunit(vitestXml)
  const broken = casesForFile(
    cases,
    "packages/web-wallet/test/broken.test.ts",
    "packages/web-wallet",
    "/repo",
  )
  assert.equal(
    loadError(broken, "packages/web-wallet/test/broken.test.ts"),
    'Failed to resolve entry for package "@obsidion/sdk".',
  )
  const loaded = casesForFile(
    cases,
    "packages/web-wallet/test/useBack.test.tsx",
    "packages/web-wallet",
    "/repo",
  )
  assert.equal(loadError(loaded, "packages/web-wallet/test/useBack.test.tsx"), null)
  assert.equal(loadError([], "packages/web-wallet/test/x.test.ts"), "reported no tests")
})

test("statusOf matches nested and templated titles", () => {
  const cases = parseJunit(vitestXml)
  assert.equal(statusOf("falls back", cases), "passed")
  assert.equal(statusOf("admits ${LIMIT}", cases), "failed")
  assert.equal(statusOf("later", cases), "skipped")
  assert.equal(statusOf("back", cases), "missing")
})

test("verdict flags only a test that passes on both sides", () => {
  assert.equal(verdict("passed", "passed").ok, false)
  assert.equal(verdict("passed", "failed").ok, true)
  assert.equal(verdict("passed", "missing").ok, true)
  assert.equal(verdict("failed", "passed").ok, null)
})
