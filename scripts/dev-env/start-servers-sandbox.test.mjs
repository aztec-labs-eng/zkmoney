import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

// Exercise the real launcher with external services replaced by command stubs. No processes
// listening on the developer's ports are queried or killed.
function launch({ enclave = false, serial = false, fail = "", offset = 0 }) {
  const root = mkdtempSync(join(tmpdir(), "sandbox-launcher-"))
  const put = (path, content = "") => {
    const target = join(root, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content, { mode: 0o755 })
  }
  const stub = (path, body) => put(path, `#!/bin/bash\n${body}\n`)
  try {
    put("scripts/dev-env/start-servers-sandbox.sh")
    copyFileSync(new URL("./start-servers-sandbox.sh", import.meta.url), join(root, "scripts/dev-env/start-servers-sandbox.sh"))
    for (const pkg of ["contracts", "sdk", "config-client"]) put(`packages/${pkg}/dist/index.js`)
    for (const service of ["account-service", "config-service", "mock-oxide-tee", "resolver-service", "oxide-relayer"]) {
      mkdirSync(join(root, "packages/backend", service), { recursive: true })
    }
    stub("scripts/build-oxide-resolver-circuit.sh", 'echo validate >> "$EVENTS"; [[ "$FAIL" != validate ]]')
    stub("bin/node", 'exit 0')
    stub("bin/pnpm", `
echo "pnpm $*" >> "$EVENTS"
case "$*" in
  "run oxide:sandbox:deploy") [[ "$FAIL" != deploy ]] ;;
  db:migrate) [[ "$FAIL" != migrate ]] ;;
  generate:sandbox) [[ "$FAIL" != config ]] ;;
  *) exit 0 ;;
esac`)
    stub("bin/docker", "exit 0")
    stub("bin/sleep", "exit 0")
    stub("bin/curl", "exit 0")
    stub("bin/pgrep", "exit 0")
    stub("bin/git", "echo fixture-commit")
    stub("bin/lsof", 'echo "port $*" >> "$EVENTS"')
    stub("bin/xargs", "cat >/dev/null")
    // Bash's builtin kill must also be stubbed: background services may already have exited.
    put("bash-env", "kill() { return 0; }\n")
    stub("packages/backend/mock-oxide-tee/run.sh", 'echo enclave-start >> "$EVENTS"')
    stub("packages/backend/resolver-service/run.sh", "exit 0")
    stub("packages/backend/oxide-relayer/run.sh", "exit 0")
    put("events")
    const result = spawnSync("bash", [join(root, "scripts/dev-env/start-servers-sandbox.sh"), ...(enclave ? ["--with-enclave"] : [])], {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:/usr/bin:/bin`,
        BASH_ENV: join(root, "bash-env"),
        EVENTS: join(root, "events"),
        FAIL: fail,
        CONTRACT_VERSION: "test",
        PORT_OFFSET: String(offset),
        SANDBOX_UP_SERIAL: serial ? "1" : "0",
        ACCOUNT_DB_WAIT_SECS: "2",
        ENCLAVE_BOOT_SECS: "0",
        LAUNCHER_READY_FILE: "",
      },
    })
    assert.ifError(result.error)
    return { ...result, events: readFileSync(join(root, "events"), "utf8").trim().split("\n") }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

for (const serial of [false, true]) {
  for (const fail of ["validate", "deploy", "migrate", "config"]) {
    test(`preserves the enclave during ${fail} failure (${serial ? "serial enclave" : "no enclave"})`, () => {
      const result = launch({ enclave: serial, serial, fail })
      assert.equal(result.status, 1, result.stdout + result.stderr)
      assert.ok(!result.events.some((event) => /port -ti:(5071|5001)$/.test(event)), result.events.join("\n"))
      assert.ok(!result.events.includes("enclave-start"))
    })
  }
}

test("a successful no-enclave run preserves existing enclave ports", () => {
  const result = launch({})
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(result.events.filter((event) => event.startsWith("port ")), [
    "port -ti:5060", "port -ti:8083", "port -ti:5070",
  ])
})

for (const serial of [false, true]) {
  for (const offset of [0, 100]) {
    test(`clears enclave ports once before ${serial ? "serial" : "parallel"} startup (offset ${offset})`, () => {
      const result = launch({ enclave: true, serial, offset })
      // Stop at the readiness wait: the stub enclave does not open real sockets.
      assert.equal(result.status, 1, result.stdout + result.stderr)
      assert.match(result.stdout, /Enclave not ready/)
      const ports = [`port -ti:${5071 + offset}`, `port -ti:${5001 + offset}`]
      assert.deepEqual(result.events.filter((event) => ports.includes(event)), ports)
      const start = result.events.indexOf("enclave-start")
      assert.ok(start >= 0, result.events.join("\n"))
      for (const port of ports) assert.ok(result.events.indexOf(port) < start)
      const validation = result.events.indexOf("validate")
      assert.equal(result.events.indexOf(ports[0]) > validation, serial)
    })
  }
}
