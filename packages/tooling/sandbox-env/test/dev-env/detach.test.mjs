import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const lib = fileURLToPath(new URL("../../scripts/dev-env/lib.sh", import.meta.url))
// Node resets SIGHUP to its default before it runs this, so "ready" means a hangup now kills it.
// One string, which FORCE_COLOR leaves uncolored.
const idle = `node -e "console.log('ready ' + process.pid); setInterval(() => {}, 1000)"`

const ps = (pid, field) =>
  execFileSync("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf8" }).trim()
// A zombie has exited. Where PID 1 does not reap orphans, as in some containers, it stays one.
const alive = (pid) => {
  try {
    return !ps(pid, "stat").startsWith("Z")
  } catch {
    return false
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test(
  "a DETACHed service outlives the hangup of the session that started it, where nohup does not",
  { timeout: 20_000 },
  async (t) => {
    // The launcher leads its own session and process group, like a terminal's shell.
    const launcher = spawn(
      "bash",
      [
        "-c",
        `. "$1"; "\${DETACH[@]}" ${idle} & echo pid $!; nohup ${idle} 2>/dev/null & echo pid $!; wait`,
        "test",
        lib,
      ],
      { detached: true, stdio: ["ignore", "pipe", "inherit"] },
    )
    let out = ""
    launcher.stdout.on("data", (chunk) => (out += chunk))
    const printed = (kind) =>
      out
        .split("\n")
        .filter((line) => line.startsWith(`${kind} `))
        .map((line) => Number(line.slice(kind.length + 1)))
    // A timeout does not stop the test body, so the cleanup cannot wait for it.
    t.after(() => {
      for (const pid of printed("pid")) if (alive(pid)) process.kill(pid, "SIGKILL")
      if (launcher.exitCode === null && launcher.signalCode === null) {
        process.kill(-launcher.pid, "SIGKILL")
      }
    })
    while (printed("ready").length < 2 && !t.signal.aborted) await sleep(50)
    const [detached, nohup] = printed("pid")
    // $! is the service itself, so a caller can wait on it by pid.
    assert.deepEqual(
      printed("ready").toSorted((a, b) => a - b),
      [detached, nohup].toSorted((a, b) => a - b),
    )
    assert.equal(ps(detached, "pgid"), String(detached))
    process.kill(-launcher.pid, "SIGHUP")
    await once(launcher, "exit", { signal: t.signal })
    for (let i = 0; i < 100 && alive(nohup); i++) await sleep(50)
    assert.equal(alive(nohup), false, "the hangup never reached the launcher's group")
    assert.equal(alive(detached), true)
  },
)
