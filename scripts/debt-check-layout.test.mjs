import assert from "node:assert/strict"
import { test } from "node:test"
import { FEATURE_ORDER, addedTo } from "./debt-check-layout.mjs"

test("each feature holds one rank", () => {
  assert.equal(new Set(FEATURE_ORDER).size, FEATURE_ORDER.length)
})

test("a closed folder takes no added file and no file moved in, but its files may move within it", () => {
  const closed = ["src/old/"]
  const rows = [
    "A\tsrc/old/new.ts",
    "A\tsrc/engine/new.ts",
    "R100\tsrc/engine/a.ts\tsrc/old/a.ts",
    "R087\tsrc/old/b.ts\tsrc/old/c/b.ts",
    "R100\tsrc/old/d.ts\tsrc/engine/d.ts",
    "M\tsrc/old/e.ts",
    "D\tsrc/old/f.ts",
  ]
  assert.deepEqual(addedTo(closed, rows), ["src/old/new.ts", "src/old/a.ts"])
})
