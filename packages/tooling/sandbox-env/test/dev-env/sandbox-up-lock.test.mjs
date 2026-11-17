import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const lib = fileURLToPath(new URL("../../scripts/dev-env/lib.sh", import.meta.url))
const run = (dir, then, options) =>
  spawn(
    "bash",
    ["-c", `. "$1"; hold_sandbox_up_lock "$2"; echo locked; ${then}`, "test", lib, dir],
    {
      stdio: ["ignore", "pipe", "inherit"],
      ...options,
    },
  )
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
const kill = (pid) => {
  try {
    process.kill(pid, "SIGKILL")
  } catch {}
}

test(
  "a second sandbox:up waits until the first is killed, though a service the first started lives on",
  { timeout: 30_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-up-lock-"))
    const first = run(dir, '"${DETACH[@]}" sleep 60 >/dev/null 2>&1 & echo service $!; sleep 60', {
      detached: true,
    })
    const firstOut = output(first)
    t.after(() => kill(-first.pid))
    await until(() => /service \d+/.test(firstOut()))
    const service = Number(/service (\d+)/.exec(firstOut())[1])
    t.after(() => kill(service))

    const second = run(dir, "")
    const secondOut = output(second)
    t.after(() => kill(second.pid))
    await until(() => /waiting|locked/.test(secondOut()))
    assert.match(secondOut(), /waiting for the sandbox:up already running/)
    assert.doesNotMatch(secondOut(), /locked/)

    kill(first.pid)
    await until(() => secondOut().includes("locked"))
    assert.doesNotThrow(() => process.kill(service, 0))
  },
)

test(
  "a run killed while its lock child is still starting leaves no lock behind",
  { timeout: 30_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "sandbox-up-lock-"))
    const lockFile = join(dir, "sandbox-up.lock")
    const holders = () => {
      try {
        return execFileSync("pgrep", ["-f", lockFile], { encoding: "utf8" }).trim()
      } catch {
        return ""
      }
    }
    t.after(() => holders() && execFileSync("pkill", ["-KILL", "-f", lockFile]))
    // A perl that starts after its shell is gone, and that a closed pipe does not stop.
    const bin = mkdtempSync(join(tmpdir(), "slow-perl-"))
    const perl = execFileSync("bash", ["-c", "command -v perl"], { encoding: "utf8" }).trim()
    writeFileSync(
      join(bin, "perl"),
      `#!/bin/sh\ntrap '' PIPE\n: > "${bin}/started"\nsleep 1\nexec "${perl}" "$@"\n`,
      { mode: 0o755 },
    )
    const first = run(dir, "sleep 60", {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    })
    t.after(() => kill(first.pid))
    await until(() => existsSync(join(bin, "started")))
    kill(first.pid)
    await until(() => holders() === "")

    const second = run(dir, "")
    const secondOut = output(second)
    t.after(() => kill(second.pid))
    await until(() => secondOut().includes("locked"))
    assert.doesNotMatch(secondOut(), /waiting/)
  },
)
