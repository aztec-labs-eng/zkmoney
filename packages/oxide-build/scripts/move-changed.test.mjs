import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { moveChanged } from "./move-changed.mjs"

test("a rebuild leaves a current file untouched and replaces the rest", (t) => {
  const root = mkdtempSync(join(tmpdir(), "move-changed-"))
  t.after(() => rmSync(root, { recursive: true }))
  const write = (side, file, text) => {
    mkdirSync(dirname(join(root, side, file)), { recursive: true })
    writeFileSync(join(root, side, file), text)
  }
  const built = new Date("2020-01-01")
  for (const [file, text] of [
    ["current.js", "current"],
    ["sub/changed.js", "old"],
    ["sub/only-in-dest.js", "kept"],
  ]) {
    write("dest", file, text)
    utimesSync(join(root, "dest", file), built, built)
  }
  write("emitted", "current.js", "current")
  write("emitted", "sub/changed.js", "new")
  write("emitted", "new/added.js", "added")

  moveChanged(join(root, "emitted"), join(root, "dest"))

  const dest = (file) => readFileSync(join(root, "dest", file), "utf8")
  assert.deepEqual(
    ["current.js", "sub/changed.js", "sub/only-in-dest.js", "new/added.js"].map(dest),
    ["current", "new", "kept", "added"],
  )
  assert.equal(statSync(join(root, "dest/current.js")).mtimeMs, built.getTime())
})
