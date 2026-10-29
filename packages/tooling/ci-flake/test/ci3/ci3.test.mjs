// Runs units through the real ci3 submodule. Needs ci3 checked out, yq, jq and GNU parallel.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, test } from "node:test"

const here = dirname(fileURLToPath(import.meta.url))
const cli = resolve(here, "../../src/cli.mjs")
const fake = resolve(here, "../fixtures/fake-vitest.mjs")
const file = "test/fixtures/claim.sandbox.test.ts"

let dir
beforeEach(() => {
  dir = mkdtempSync(resolve(tmpdir(), "ci-flake-ci3-"))
  writeFileSync(
    resolve(dir, "patterns.yml"),
    `tests:
  - regex: "> suite > claims$"
    owners: ["U0000000001"]
    github: [porco-rosso-j]
    expires: 2026-11-30
`,
  )
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function runUnit(plan) {
  const env = {
    ...process.env,
    CI: "1",
    CI_FLAKE_DIR: resolve(dir, "flake"),
    CI_FLAKE_PATTERNS: resolve(dir, "patterns.yml"),
    FAKE_STATE: dir,
    FAKE_PLAN: JSON.stringify(plan),
  }
  const args = ["run", "--unit", "sdk-1", "--runner", "vitest", "--timeout", "60", "--"]
  const result = spawnSync(
    process.execPath,
    [cli, ...args, process.execPath, fake, "--shard=1/4"],
    {
      cwd: resolve(here, "../.."),
      env,
      encoding: "utf8",
    },
  )
  spawnSync(process.execPath, [cli, "report", "--out", resolve(dir, "report.json")], { env })
  return {
    code: result.status,
    output: result.stdout + result.stderr,
    report: JSON.parse(readFileSync(resolve(dir, "report.json"), "utf8")),
  }
}

const failing = (name, message = "Timeout") => ({ file, name, status: "failed", message })

test("ci3 retries a quarantined failure and reports FLAKED when the retry passes", () => {
  const { code, output, report } = runUnit([
    { tests: [failing("claims")] },
    { tests: [{ file, name: "claims", status: "passed" }] },
  ])
  assert.equal(code, 0, output)
  assert.match(output, /RETRYING/)
  assert.match(output, /FLAKED/)
  assert.equal(report.tests[0].disposition, "flaked")
})

test("ci3 fails an unquarantined failure without a retry", () => {
  const { code, output, report } = runUnit([{ tests: [failing("pays")] }])
  assert.notEqual(code, 0)
  assert.doesNotMatch(output, /RETRYING/)
  assert.match(output, /FAILED/)
  assert.equal(report.tests[0].disposition, "unmatched")
})

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

test("SIGTERM to a unit stops the test that ci3 runs in its own process group", async () => {
  const env = {
    ...process.env,
    CI: "1",
    CI_FLAKE_DIR: resolve(dir, "flake"),
    CI_FLAKE_PATTERNS: resolve(dir, "patterns.yml"),
    FAKE_STATE: dir,
    FAKE_PLAN: JSON.stringify([{ hang: true }]),
  }
  const args = ["run", "--unit", "sdk-1", "--runner", "vitest", "--timeout", "60", "--"]
  const unit = spawn(process.execPath, [cli, ...args, process.execPath, fake], {
    cwd: resolve(here, "../.."),
    env,
    stdio: "ignore",
  })
  const pidFile = resolve(dir, "hang.pid")
  for (let wait = 0; !existsSync(pidFile) && wait < 100; wait++) await sleep(100)
  const pid = Number(readFileSync(pidFile, "utf8"))
  assert.ok(alive(pid))
  const closed = new Promise((resolvePromise) => unit.once("close", resolvePromise))
  unit.kill("SIGTERM")
  await closed
  for (let wait = 0; alive(pid) && wait < 50; wait++) await sleep(100)
  assert.equal(alive(pid), false)
})
