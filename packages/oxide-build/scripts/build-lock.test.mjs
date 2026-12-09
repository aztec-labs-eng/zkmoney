import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const lib = new URL("./build-lock.mjs", import.meta.url).href
// A build: takes the lock, then works synchronously, here until the release file exists.
const BUILD = `
  const { existsSync } = await import("node:fs")
  const [lib, lock, release] = process.argv.slice(1)
  await (await import(lib)).holdBuildLock(lock)
  console.log("locked")
  const cell = new Int32Array(new SharedArrayBuffer(4))
  while (!existsSync(release)) Atomics.wait(cell, 0, 0, 20)
`
const build = (dir, release) => {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", BUILD, lib, join(dir, "build.lock"), release],
    { stdio: ["ignore", "pipe", "pipe"] },
  )
  const run = { child, out: "", err: "", code: undefined }
  child.stdout.on("data", (chunk) => (run.out += chunk))
  child.stderr.on("data", (chunk) => (run.err += chunk))
  child.on("close", (code) => (run.code = code))
  return run
}
const until = async (done) => {
  const deadline = Date.now() + 10_000
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out")
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const cases = [
  { name: "finishes", end: (first, release) => writeFileSync(release, ""), code: 0 },
  { name: "is killed", end: (first) => first.child.kill("SIGKILL"), code: null },
]
for (const { name, end, code } of cases) {
  test(`a second build waits until the first ${name}`, { timeout: 30_000 }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "oxide-build-lock-"))
    const first = build(dir, join(dir, "first-done"))
    t.after(() => first.child.kill("SIGKILL"))
    await until(() => first.out.includes("locked"))

    const second = build(dir, join(dir, "second-done"))
    t.after(() => second.child.kill("SIGKILL"))
    await until(() => second.err.includes("waiting") || second.out.includes("locked"))
    assert.match(second.err, /waiting for the vendored oxide build already running/)
    assert.equal(second.out, "")

    end(first, join(dir, "first-done"))
    await until(() => second.out.includes("locked") && first.code !== undefined)
    assert.equal(first.code, code)

    writeFileSync(join(dir, "second-done"), "")
    await until(() => second.code !== undefined)
    assert.equal(second.code, 0)
  })
}
