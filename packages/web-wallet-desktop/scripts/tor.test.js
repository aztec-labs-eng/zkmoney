"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const childProcess = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { once } = require("node:events")
const { createTorRestarter, startTor, torrcText } = require("../src/tor")

// Stands in for tor: checks it was given a torrc, then prints what FAKE_TOR_MODE asks for.
const FAKE_TOR = `
const fs = require("node:fs")
const torrc = process.argv[process.argv.indexOf("-f") + 1]
if (!fs.readFileSync(torrc, "utf8").includes("ClientOnly 1")) process.exit(3)
const say = (text) => process.stdout.write("Nov 04 12:00:00.000 [notice] " + text + "\\n")
const mode = process.env.FAKE_TOR_MODE
process.on("SIGTERM", () => {
  if (mode !== "stubborn") process.exit(0)
})
if (mode === "bootstrap" || mode === "stubborn") {
  const steps = [0, 5, 10, 5, 45, 90, 100]
  let i = 0
  const timer = setInterval(() => {
    say("Bootstrapped " + steps[i] + "% (conn): step")
    if (++i === steps.length) clearInterval(timer)
  }, 5)
} else if (mode === "split") {
  process.stdout.write("Nov 04 [notice] Bootstr")
  setTimeout(() => process.stdout.write("apped 100% (done): Done\\r\\n"), 20)
} else if (mode === "stall") {
  say("Bootstrapped 10% (conn_done): Connected to a relay")
} else if (mode === "fail") {
  process.stdout.write("Nov 04 12:00:00.000 [err] Could not bind to 127.0.0.1:1\\n")
  process.exit(1)
}
setInterval(() => {}, 1000)
`

function withFake(body) {
  return async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop tor-"))
    const binaryPath = path.join(root, "fake-tor.js")
    fs.writeFileSync(binaryPath, FAKE_TOR)
    const instances = []
    const start = (mode, options = {}) => {
      const tor = startTor({
        binaryPath,
        dataDirectory: path.join(root, "Tor"),
        socksPort: 9150,
        spawn: (file, args, spawnOptions) =>
          childProcess.spawn(process.execPath, [file, ...args], {
            ...spawnOptions,
            env: { ...spawnOptions.env, FAKE_TOR_MODE: mode },
          }),
        ...options,
      })
      instances.push(tor)
      return tor
    }
    try {
      await body({ root, start })
    } finally {
      await Promise.all(instances.map((tor) => tor.stop()))
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}

test(
  "ready() resolves at 100%, with a torrc in a private data directory",
  withFake(async ({ root, start }) => {
    const tor = start("bootstrap")
    const seen = []
    tor.on("progress", (percent) => seen.push(percent))
    await tor.ready()
    assert.deepEqual(seen, [5, 10, 45, 90, 100])
    assert.equal(tor.running(), true)
    const dataDirectory = path.join(root, "Tor")
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(dataDirectory).mode & 0o777, 0o700)
    }
    const torrc = fs.readFileSync(tor.torrcPath, "utf8")
    assert.match(torrc, /^SocksPort 127\.0\.0\.1:9150 IsolateSOCKSAuth$/m)
    assert.match(torrc, /^ClientOnly 1$/m)
    assert.ok(torrc.includes(`DataDirectory "${dataDirectory.replace(/\\/g, "\\\\")}"`))
  }),
)

test(
  "parses a bootstrap line split across chunks",
  withFake(async ({ start }) => {
    await start("split").ready()
  }),
)

test(
  "ready() rejects when bootstrap stalls past the timeout",
  withFake(async ({ start }) => {
    const tor = start("stall", { bootstrapTimeoutMs: 200 })
    await assert.rejects(tor.ready(), /did not connect within 0\.2 s \(stuck at 10%\)/)
  }),
)

test(
  "an exit before bootstrap rejects ready() with Tor's error and emits exit",
  withFake(async ({ start }) => {
    const tor = start("fail")
    const exited = once(tor, "exit")
    await assert.rejects(tor.ready(), /exited before it connected \(code 1\): Could not bind/)
    assert.deepEqual(await exited, [1, null])
    assert.equal(tor.running(), false)
  }),
)

test(
  "stop() kills a Tor that ignores SIGTERM after the grace period, and emits exit once",
  withFake(async ({ start }) => {
    const tor = start("stubborn", { stopGraceMs: 100 })
    await tor.ready()
    const exits = []
    tor.on("exit", (code, signal) => exits.push([code, signal]))
    await tor.stop()
    await tor.stop()
    assert.equal(exits.length, 1)
    assert.equal(tor.running(), false)
    if (process.platform !== "win32") assert.deepEqual(exits[0], [null, "SIGKILL"])
  }),
)

test("torrc quotes paths with spaces, quotes and backslashes", () => {
  const text = torrcText({
    socksPort: 1,
    dataDirectory: 'C:\\Users\\a "b"\\Tor',
    geoipDirectory: null,
    ownerPid: 7,
  })
  assert.match(text, /^DataDirectory "C:\\\\Users\\\\a \\"b\\"\\\\Tor"$/m)
  assert.match(text, /^__OwningControllerProcess 7$/m)
  assert.doesNotMatch(text, /GeoIPFile/)
})

// A restarter on a fake clock; `sleep` records its delays and advances the clock.
function fakeRestarter({ retry = true } = {}) {
  const log = []
  let clock = 0
  let quitting = false
  const restarter = createTorRestarter({
    restart: async () => log.push("restart"),
    askToRetry: async (error) => {
      log.push(`ask: ${error.message}`)
      return retry
    },
    quit: async () => log.push("quit"),
    isQuitting: () => quitting,
    now: () => clock,
    sleep: async (ms) => {
      log.push(`sleep ${ms}`)
      clock += ms
    },
  })
  return {
    log,
    restarter,
    advance: (ms) => (clock += ms),
    quitNow: () => (quitting = true),
  }
}

test("a Tor that exits soon after connecting restarts with backoff, then asks", async () => {
  const { log, restarter } = fakeRestarter()
  for (let i = 0; i < 3; i++) {
    restarter.ready()
    await restarter.exited()
  }
  assert.deepEqual(log, [
    "sleep 2000",
    "restart",
    "sleep 4000",
    "restart",
    "ask: Tor stopped 3 times within 30 s of connecting",
    "restart",
  ])
})

test("a stable run resets the fast-exit count", async () => {
  const { log, restarter, advance } = fakeRestarter()
  restarter.ready()
  await restarter.exited()
  restarter.ready()
  advance(30_000)
  await restarter.exited()
  assert.deepEqual(log, ["sleep 2000", "restart", "sleep 1000", "restart"])
})

test("quitting at the dialog or during the backoff does not restart Tor", async () => {
  const declined = fakeRestarter({ retry: false })
  for (let i = 0; i < 3; i++) {
    declined.restarter.ready()
    await declined.restarter.exited()
  }
  assert.deepEqual(declined.log.slice(-2), [
    "ask: Tor stopped 3 times within 30 s of connecting",
    "quit",
  ])
  const quitting = fakeRestarter()
  quitting.restarter.ready()
  const exited = quitting.restarter.exited()
  quitting.quitNow()
  await exited
  assert.deepEqual(quitting.log, ["sleep 2000"])
})
