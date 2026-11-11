import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const lib = fileURLToPath(new URL("../../scripts/dev-env/lib.sh", import.meta.url))
const idle = 'node -e "setInterval(() => {}, 1000)"'

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const ps = (pid, field) =>
  execFileSync("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf8" }).trim()

test(
  "a DETACHed service outlives the hangup of the session that started it, where nohup does not",
  { timeout: 20_000 },
  async (t) => {
    // The launcher leads its own session and process group, like a terminal's shell.
    const launcher = spawn(
      "bash",
      [
        "-c",
        `. "$1"; "\${DETACH[@]}" ${idle} & echo $!; nohup ${idle} >/dev/null 2>&1 & echo $!; wait`,
        "test",
        lib,
      ],
      { detached: true, stdio: ["ignore", "pipe", "inherit"] },
    )
    let out = ""
    launcher.stdout.on("data", (chunk) => (out += chunk))
    const services = () => out.trim().split("\n").filter(Boolean).map(Number)
    // A timeout does not stop the test body, so the cleanup cannot wait for it.
    t.after(() => {
      for (const pid of [-launcher.pid, ...services()]) {
        if (alive(pid)) process.kill(pid, "SIGKILL")
      }
    })
    while (services().length < 2 && !t.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const [detached, nohup] = services()
    // $! is the service itself, so a caller can wait on it by pid.
    assert.match(ps(detached, "args"), /^node -e/)
    assert.equal(ps(detached, "pgid"), String(detached))
    process.kill(-launcher.pid, "SIGHUP")
    await once(launcher, "exit", { signal: t.signal })
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(alive(nohup), false, "the hangup never reached the launcher's group")
    assert.equal(alive(detached), true)
  },
)
