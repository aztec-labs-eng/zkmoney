import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readlinkSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const lib = fileURLToPath(new URL("../../scripts/dev-env/lib.sh", import.meta.url))
// $0 names the caller, as sandbox-up.sh's own path does.
const script = (then) => `. "$1"; wait_for_sandbox_up_lock "$2"; echo locked $$; ${then}`
const args = (dir, then) => ["-c", script(then), "sandbox-up.sh", lib, dir]
const lockDir = () => mkdtempSync(join(tmpdir(), "sandbox-up-lock-"))

const output = (child) => {
  let out = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  return () => out
}
const until = async (done) => {
  const deadline = Date.now() + 10_000
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

test(
  "a second sandbox:up waits until the running one exits, then holds the lock",
  { timeout: 30_000 },
  async (t) => {
    const dir = lockDir()
    const first = spawn("bash", args(dir, "sleep 30 & wait"), {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
    })
    const stopFirst = () => {
      try {
        process.kill(-first.pid, "SIGKILL")
      } catch {}
    }
    t.after(stopFirst)
    const firstOut = output(first)
    await until(() => firstOut().includes("locked"))
    const second = spawn("bash", args(dir, ""), { stdio: ["ignore", "pipe", "inherit"] })
    t.after(() => second.kill("SIGKILL"))
    const secondOut = output(second)
    await until(() => /waiting|locked/.test(secondOut()))
    assert.match(secondOut(), /waiting for the sandbox:up already running/)
    assert.doesNotMatch(secondOut(), /locked/)
    stopFirst()
    await until(() => secondOut().includes("locked"))
    assert.equal(readlinkSync(join(dir, "sandbox-up.lock")), String(second.pid))
  },
)

test("a lock whose holder exited, or is not sandbox:up, is taken at once", () => {
  const cases = [
    ["an exited run", spawnSync("true").pid],
    ["another process", process.pid],
  ]
  for (const [holder, pid] of cases) {
    const dir = lockDir()
    symlinkSync(String(pid), join(dir, "sandbox-up.lock"))
    const out = execFileSync("bash", args(dir, ""), { encoding: "utf8", timeout: 5_000 })
    const [, taker] = /locked (\d+)/.exec(out)
    assert.equal(readlinkSync(join(dir, "sandbox-up.lock")), taker, holder)
    assert.doesNotMatch(out, /waiting/, holder)
  }
})
