import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createServer } from "node:net"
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
