import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { setTimeout as sleep } from "node:timers/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const lib = fileURLToPath(new URL("../../scripts/dev-env/lib.sh", import.meta.url))
const teardown = fileURLToPath(new URL("../../scripts/dev-env/sandbox-down.sh", import.meta.url))

test("sandbox paths resolve from the helper location outside the checkout cwd", () => {
  const root = fileURLToPath(new URL("../../../../../", import.meta.url)).replace(/\/$/, "")
  const paths = execFileSync(
    "bash",
    ["-c", '. "$1"; printf "%s\\n" "$REPO_ROOT" "$BACKEND_DIR" "$SANDBOX_ENV_DIR"', "test", lib],
    { cwd: "/tmp", env: { ...process.env, REPO_ROOT: "" }, encoding: "utf8" },
  )
    .trim()
    .split("\n")
  assert.deepEqual(paths, [
    root,
    `${root}/packages/backend`,
    `${root}/packages/tooling/sandbox-env`,
  ])
})

test("an oxide redeploy drops what the old chain's deployment left behind, and nothing else", () => {
  const root = mkdtempSync(join(tmpdir(), "sandbox-state-"))
  const at = (path) => join(root, "packages/tooling", path)
  const stale = [
    "sandbox-env/relayer/state/relayer.2357fe5b.json",
    "sandbox-env/resolver-service/data/sandbox-resolver.2357fe5b/cursor.json",
    "l2-contracts-deployer/.deploy-state/sandbox/manifest-slice.json",
  ]
  const kept = [
    "sandbox-env/relayer/run.sh",
    "sandbox-env/resolver-service/data/.gitkeep",
    "l2-contracts-deployer/.deploy-state/testnet/state.json",
  ]
  for (const path of [...stale, ...kept]) {
    mkdirSync(dirname(at(path)), { recursive: true })
    writeFileSync(at(path), "")
  }
  execFileSync("bash", ["-c", '. "$1"; drop_chain_state', "test", lib], {
    env: { ...process.env, REPO_ROOT: root },
  })
  assert.deepEqual(
    stale.filter((path) => existsSync(at(path))),
    [],
  )
  assert.deepEqual(
    kept.filter((path) => existsSync(at(path))),
    kept,
  )
})

// A process group led by an idle node, as `sandbox-up --wallet` leaves the dev server, recorded in a
// fresh log dir.
const recordedGroup = (t, ...args) => {
  const leader = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", ...args], {
    detached: true,
    stdio: "ignore",
  })
  t.after(() => leader.exitCode === null && leader.signalCode === null && leader.kill("SIGKILL"))
  const dir = mkdtempSync(join(tmpdir(), "sandbox-wallet-"))
  writeFileSync(join(dir, "web-wallet.pid"), `${leader.pid}\n`)
  const stop = () =>
    execFileSync("bash", ["-c", '. "$1"; stop_recorded_wallet "$2"', "test", lib, dir], {
      encoding: "utf8",
    })
  return { leader, stop, recorded: () => existsSync(join(dir, "web-wallet.pid")) }
}

test(
  "teardown stops the dev server sandbox-up --wallet recorded",
  { timeout: 10_000 },
  async (t) => {
    const { leader, stop, recorded } = recordedGroup(t, "--strictPort")
    assert.match(stop(), /stopping web wallet dev server/)
    const [, signal] = await once(leader, "exit")
    assert.equal(signal, "SIGTERM")
    assert.equal(recorded(), false)
  },
)

test("teardown leaves alone a group that reuses the recorded pid but runs no dev server", async (t) => {
  const { leader, stop, recorded } = recordedGroup(t)
  assert.equal(stop(), "")
  const exited = await Promise.race([once(leader, "exit").then(() => true), sleep(300, false)])
  assert.equal(exited, false)
  assert.equal(recorded(), false)
})

// A real listener on an ephemeral port, so the wait is exercised against lsof rather than a stub.
const holdPort = async () => {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    port: server.address().port,
    release: () => new Promise((resolve) => server.close(resolve)),
  }
}

const waitPortsClear = (budget, port) =>
  new Promise((resolve) => {
    const child = spawn(
      "bash",
      ["-c", '. "$1"; wait_ports_clear "$2" "$3"', "test", lib, String(budget), String(port)],
      { stdio: ["ignore", "pipe", "pipe"] },
    )
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("close", (status) => resolve({ status, stdout, stderr }))
  })

test("a port released after the kill is not reported as leftover", async () => {
  const held = await holdPort()
  const timer = setTimeout(() => void held.release(), 1500)
  const started = Date.now()
  const result = await waitPortsClear(20, held.port)
  clearTimeout(timer)
  await held.release()
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "")
  assert.ok(Date.now() - started >= 1000, "returned before the port could have been released")
})

test("a port still held when the budget runs out is reported", async () => {
  const held = await holdPort()
  const started = Date.now()
  const result = await waitPortsClear(2, held.port)
  await held.release()
  assert.equal(result.status, 1)
  // lsof names the holder by its main thread, which Node 24 calls "MainThread".
  assert.match(result.stdout, new RegExp(`^ ${held.port}:\\S+$`))
  assert.ok(Date.now() - started >= 2000, "gave up before the budget ran out")
})

test("teardown decides leftovers through the bounded wait", () => {
  assert.match(readFileSync(teardown, "utf8"), /wait_ports_clear .* "\$\{SANDBOX_PORTS\[@\]\}"/)
})
