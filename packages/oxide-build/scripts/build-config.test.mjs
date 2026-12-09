import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { buildStamp, isCurrent, writeBuildConfig } from "./build-config.mjs"

const tempDir = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "build-config-"))
  t.after(() => rmSync(dir, { recursive: true }))
  return dir
}
const config = (exclude) => JSON.stringify({ extends: "./tsconfig.json", exclude }, null, 2) + "\n"
const wallet = config(["**/*.test.ts", "src/token.ts", "src/index.ts"])
const harness = config(["**/*.test.ts", "src/index.ts"])

test("the harness's config and the wallet's config are two files, each holding its own excludes", (t) => {
  const dir = tempDir(t)
  const a = writeBuildConfig(dir, wallet)
  const b = writeBuildConfig(dir, harness)
  assert.notEqual(a.file, b.file)
  assert.notEqual(a.key, b.key)
  assert.equal(readFileSync(a.file, "utf8"), wallet)
  assert.equal(readFileSync(b.file, "utf8"), harness)
  assert.deepEqual(
    readdirSync(dir).sort(),
    [a.file, b.file].map((f) => f.slice(dir.length + 1)).sort(),
  )
})

test("a config already written is not written again", (t) => {
  const dir = tempDir(t)
  const { file } = writeBuildConfig(dir, wallet)
  const before = new Date("2020-01-01")
  utimesSync(file, before, before)
  assert.deepEqual(writeBuildConfig(dir, wallet).file, file)
  assert.equal(statSync(file).mtimeMs, before.getTime())
})

test("a config's dest/ is current only from its own stamp, whatever another config built since", (t) => {
  const dir = tempDir(t)
  const dest = join(dir, "dest")
  mkdirSync(dest)
  const { key: walletKey } = writeBuildConfig(dir, wallet)
  const { key: harnessKey } = writeBuildConfig(dir, harness)
  const at = (iso) => new Date(iso)
  const stampAt = (key, iso) => {
    writeFileSync(buildStamp(dest, key), "")
    utimesSync(buildStamp(dest, key), at(iso), at(iso))
  }

  const never = isCurrent(buildStamp(dest, harnessKey), at("2020-01-01").getTime())
  assert.equal(never, false, "never built")
  stampAt(harnessKey, "2020-01-02")
  assert.equal(isCurrent(buildStamp(dest, harnessKey), at("2020-01-01").getTime()), true)

  // src/ changes, and only the wallet's config builds again: the harness's token.js is still the old one.
  const srcChanged = at("2020-01-03").getTime()
  stampAt(walletKey, "2020-01-04")
  assert.equal(isCurrent(buildStamp(dest, walletKey), srcChanged), true)
  assert.equal(isCurrent(buildStamp(dest, harnessKey), srcChanged), false)
})
