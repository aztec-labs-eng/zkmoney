import { describe, it } from "node:test"
import assert from "node:assert/strict"

import { changedFiles, introduced, violations } from "../ratchet.mjs"

const PATH = "packages/core/test/a.test.ts"
const keys = (source) => violations(source, PATH).map(({ key }) => key)
const newIn = (before, after, path = PATH) =>
  introduced(violations(after, path), violations(before, PATH))

describe("changedFiles", () => {
  it("pairs renamed files", () => {
    const output = "M a.ts R090 old.ts new.ts A b.ts D c.ts "
    assert.deepEqual(changedFiles(output.replaceAll(" ", "\0")), [
      { oldPath: "a.ts", newPath: "a.ts" },
      { oldPath: "old.ts", newPath: "new.ts" },
      { newPath: "b.ts" },
      { oldPath: "c.ts" },
    ])
  })
})

describe("introduced", () => {
  it("counts each removed violation once", () => {
    const v = { key: "k" }
    assert.deepEqual(introduced([v, v], [v]), [v])
  })
})

describe("violations", () => {
  const skip = 'it.skip("a b", () => { expect(1) })\n'

  it("passes reindented, reflowed and moved code", () => {
    assert.deepEqual(
      newIn(skip, `\n\n  it.skip(\n\n    "a b",\n    () => { expect(1) },\n  )\n`),
      [],
    )
    assert.deepEqual(newIn(`it("x")\n${skip}`, `${skip}it("x")\n`), [])
  })

  it("passes edits to the body of an existing violation", () => {
    assert.deepEqual(newIn(skip, skip.replace("1", "2")), [])
  })

  it("fails a new violation, a changed title or string, and a swapped option", () => {
    assert.equal(newIn(skip, skip + skip).length, 1)
    assert.equal(newIn(skip, skip.replace('"a b"', '"c"')).length, 1)
    assert.equal(newIn(skip, skip.replace('"a b"', '"ab"')).length, 1)
    const option = (o) => `it("a", { ${o}: true }, f)`
    assert.equal(newIn(option("skip"), option("only")).length, 1)
  })

  it("fails a skip that moves to a same-named test in another suite", () => {
    const suites = (skipped) =>
      ["x", "y"]
        .map((s) => `describe("${s}", () => { it${s === skipped ? ".skip" : ""}("renders", f) })`)
        .join("\n")
    assert.notDeepEqual(keys(suites("x")), keys(suites("y")))
    assert.equal(newIn(suites("x"), suites("y")).length, 1)
  })

  it("fails a skip that moves to another file", () => {
    assert.equal(newIn(skip, skip, "packages/core/test/b.test.ts").length, 1)
  })

  it("keeps a suite's keys when the suite is unskipped", () => {
    const suite = (modifier) => `describe${modifier}("s", () => { sendEmptyTx(w) })`
    assert.deepEqual(
      newIn(suite(".skip"), suite("")).map(({ ruleId }) => ruleId),
      [],
    )
  })

  it("reports a file it cannot parse", () => {
    assert.deepEqual(
      violations('it.skip("a", () => {}); const =', PATH).map(({ ruleId }) => ruleId),
      ["parse"],
    )
  })
})
