"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const childProcess = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { once } = require("node:events")
const { freeLoopbackPort, startTor, torrcText } = require("../src/tor")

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
  "ready() resolves at 100% after increasing progress",
  withFake(async ({ start }) => {
    const tor = start("bootstrap")
    const seen = []
    tor.on("progress", (percent) => seen.push(percent))
    await tor.ready()
    assert.deepEqual(seen, [5, 10, 45, 90, 100])
    assert.equal(tor.progress(), 100)
    assert.equal(tor.socksPort, 9150)
    assert.equal(tor.running(), true)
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
  "stop() ends a bootstrapped Tor and emits exit once",
  withFake(async ({ start }) => {
    const tor = start("bootstrap")
    await tor.ready()
    let exits = 0
    tor.on("exit", () => exits++)
    await tor.stop()
    await tor.stop()
    assert.equal(exits, 1)
    assert.equal(tor.running(), false)
  }),
)

test(
  "stop() kills a Tor that ignores SIGTERM after the grace period",
  withFake(async ({ start }) => {
    const tor = start("stubborn", { stopGraceMs: 100 })
    await tor.ready()
    const exited = once(tor, "exit")
    const startedAt = Date.now()
    await tor.stop()
    const [code, signal] = await exited
    assert.equal(tor.running(), false)
    if (process.platform !== "win32") {
      assert.equal(signal, "SIGKILL")
      assert.equal(code, null)
      assert.ok(Date.now() - startedAt >= 90)
    }
  }),
)

test(
  "writes the torrc into a private data directory",
  withFake(async ({ root, start }) => {
    const tor = start("bootstrap")
    await tor.ready()
    const dataDirectory = path.join(root, "Tor")
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(dataDirectory).mode & 0o777, 0o700)
    }
    const torrc = fs.readFileSync(tor.torrcPath, "utf8")
    assert.match(torrc, /^SocksPort 127\.0\.0\.1:9150 IsolateSOCKSAuth$/m)
    assert.match(torrc, /^ControlPort 127\.0\.0\.1:auto$/m)
    assert.match(torrc, /^CookieAuthentication 1$/m)
    assert.match(torrc, /^ClientOnly 1$/m)
    assert.ok(torrc.includes(`DataDirectory "${dataDirectory.replace(/\\/g, "\\\\")}"`))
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

test("refuses a missing binary and an invalid port", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-tor-"))
  try {
    assert.throws(
      () =>
        startTor({ binaryPath: path.join(root, "tor"), dataDirectory: root, socksPort: 9150 }),
      /No Tor binary/,
    )
    fs.writeFileSync(path.join(root, "tor"), "")
    assert.throws(
      () => startTor({ binaryPath: path.join(root, "tor"), dataDirectory: root, socksPort: 0 }),
      /Invalid Tor SOCKS port/,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("freeLoopbackPort returns a usable port", async () => {
  const port = await freeLoopbackPort()
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536)
})
