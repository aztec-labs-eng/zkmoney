import assert from "node:assert/strict"
import { test } from "node:test"
import { packageDirs, packagePath } from "./debt-check-mocks.mjs"

const base = packageDirs([
  'abc123:packages/sdk/package.json:  "name": "@obsidion/sdk",',
  'abc123:packages/design-system/package.json:  "name": "@obsidion/web-ds",',
  'abc123:packages/tooling/local-review-vscode/package.json:      "name": "localPrReview_getComments",',
])
const head = packageDirs([
  'HEAD:packages/sdk/package.json:  "name": "@zkmoney/sdk",',
  'HEAD:packages/extras/package.json:  "name": "@zkmoney/sdk-extras",',
  'HEAD:packages/design-system/package.json:  "name": "@zkmoney/design-system",',
])

test("a package that takes a new name stays the same module", () => {
  for (const [before, after, module] of [
    ["@obsidion/sdk", "@zkmoney/sdk", "packages/sdk"],
    ["@obsidion/sdk/backend", "@zkmoney/sdk/backend", "packages/sdk/backend"],
    ["@obsidion/web-ds", "@zkmoney/design-system", "packages/design-system"],
  ]) {
    assert.equal(packagePath(before, base), module)
    assert.equal(packagePath(after, head), module)
  }
})

test("a package whose name starts with another's keeps its own directory", () => {
  assert.equal(packagePath("@zkmoney/sdk-extras", head), "packages/extras")
  assert.equal(packagePath("@zkmoney/sdk-extras/fees", head), "packages/extras/fees")
})

test("a specifier no package owns names itself", () => {
  for (const spec of ["viem", "@zkmoney/sdk", "localPrReview_getComments"])
    assert.equal(packagePath(spec, base), spec)
})
