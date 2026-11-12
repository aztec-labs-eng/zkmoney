import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync } from "node:fs"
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
