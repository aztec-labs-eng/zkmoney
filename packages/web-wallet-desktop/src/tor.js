"use strict"

// The bundled Tor client: one `tor` child process per call to startTor. Client only.

const childProcess = require("node:child_process")
const { EventEmitter } = require("node:events")
const fs = require("node:fs")
const net = require("node:net")
const path = require("node:path")
const readline = require("node:readline")

const BOOTSTRAP_TIMEOUT_MS = 90_000
const STOP_GRACE_MS = 5_000
const BOOTSTRAPPED = /\bBootstrapped (\d{1,3})%/
const PROBLEM = /\[(warn|err)\]\s*(.*)$/

function binaryName(platform = process.platform) {
  return platform === "win32" ? "tor.exe" : "tor"
}

// Where `scripts/fetch-tor.js` unpacks the bundle for a target.
function bundleKey(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`
}

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

// torrc string values: quoted, so paths with spaces or backslashes survive.
function quote(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
}

function torrcText({ socksPort, dataDirectory, geoipDirectory, ownerPid }) {
  const lines = [
    `SocksPort 127.0.0.1:${socksPort} IsolateSOCKSAuth`,
    `DataDirectory ${quote(dataDirectory)}`,
    "ControlPort 127.0.0.1:auto",
    `ControlPortWriteToFile ${quote(path.join(dataDirectory, "control-port"))}`,
    "CookieAuthentication 1",
    `CookieAuthFile ${quote(path.join(dataDirectory, "control_auth_cookie"))}`,
    "ClientOnly 1",
    "Log notice stdout",
    // Tor exits when the launcher does, even after a crash.
    `__OwningControllerProcess ${ownerPid}`,
  ]
  if (geoipDirectory) {
    lines.push(`GeoIPFile ${quote(path.join(geoipDirectory, "geoip"))}`)
    lines.push(`GeoIPv6File ${quote(path.join(geoipDirectory, "geoip6"))}`)
  }
  return lines.join("\n") + "\n"
}

// Spawns Tor. Events: "progress" (percent, line) on each new bootstrap step, "exit" (code, signal)
// once. ready() resolves at 100% and rejects on exit or after `bootstrapTimeoutMs`.
function startTor({
  binaryPath,
  dataDirectory,
  socksPort,
  geoipDirectory = null,
  bootstrapTimeoutMs = BOOTSTRAP_TIMEOUT_MS,
  stopGraceMs = STOP_GRACE_MS,
  spawn = childProcess.spawn,
}) {
  if (!fs.existsSync(binaryPath)) {
    throw new Error(`No Tor binary at ${binaryPath} — run scripts/fetch-tor.js`)
  }
  if (!Number.isInteger(socksPort) || socksPort < 1 || socksPort > 65535) {
    throw new Error(`Invalid Tor SOCKS port: ${String(socksPort)}`)
  }
  // Tor refuses a DataDirectory others can read.
  fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") fs.chmodSync(dataDirectory, 0o700)
  const torrcPath = path.join(dataDirectory, "torrc")
  const defaultsPath = path.join(dataDirectory, "torrc-defaults")
  fs.writeFileSync(
    torrcPath,
    torrcText({ socksPort, dataDirectory, geoipDirectory, ownerPid: process.pid }),
    { mode: 0o600 },
  )
  fs.writeFileSync(defaultsPath, "", { mode: 0o600 })

  const binaryDirectory = path.dirname(binaryPath)
  const env = { ...process.env }
  // The Linux bundle ships its own libssl/libevent beside the binary, with no rpath.
  if (process.platform === "linux") {
    env.LD_LIBRARY_PATH = [binaryDirectory, env.LD_LIBRARY_PATH].filter(Boolean).join(":")
  }
  const child = spawn(binaryPath, ["-f", torrcPath, "--defaults-torrc", defaultsPath], {
    cwd: binaryDirectory,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })

  const tor = new EventEmitter()
  let percent = 0
  let lastProblem = null
  let exited = null
  let settle
  const readyPromise = new Promise((resolve, reject) => {
    settle = (error) => {
      clearTimeout(timer)
      settle = () => {}
      if (error) reject(error)
      else resolve()
    }
  })
  // ready() may never be called; the rejection must not surface as unhandled.
  readyPromise.catch(() => {})
  const timer = setTimeout(() => {
    settle(
      new Error(
        `Tor did not connect within ${bootstrapTimeoutMs / 1000} s ` +
          `(stuck at ${percent}%)${lastProblem ? `: ${lastProblem}` : ""}`,
      ),
    )
  }, bootstrapTimeoutMs)

  const onLine = (line) => {
    const problem = PROBLEM.exec(line)
    if (problem) lastProblem = problem[2].trim()
    const match = BOOTSTRAPPED.exec(line)
    if (!match) return
    const next = Math.min(Number(match[1]), 100)
    if (next <= percent) return
    percent = next
    tor.emit("progress", percent, line)
    if (percent === 100) settle()
  }
  for (const input of [child.stdout, child.stderr]) {
    readline.createInterface({ input, crlfDelay: Infinity }).on("line", onLine)
  }

  const onExit = (code, signal) => {
    if (exited) return
    exited = { code, signal }
    settle(
      new Error(
        `Tor exited before it connected (${signal ?? `code ${code}`})` +
          (lastProblem ? `: ${lastProblem}` : ""),
      ),
    )
    tor.emit("exit", code, signal)
  }
  // "close", not "exit": it follows the end of output, so Tor's last [err] line has been read.
  child.on("close", onExit)
  child.on("error", (error) => {
    lastProblem = error.message
    onExit(null, null)
  })

  tor.socksPort = socksPort
  tor.torrcPath = torrcPath
  tor.ready = () => readyPromise
  tor.running = () => exited === null
  tor.stop = () =>
    new Promise((resolve) => {
      if (exited) return resolve()
      tor.once("exit", () => resolve())
      child.kill("SIGTERM")
      setTimeout(() => {
        if (!exited) child.kill("SIGKILL")
      }, stopGraceMs).unref()
    })
  return tor
}

// Restarts a bootstrapped Tor that exits, with backoff; after `maxFastExits` exits each within
// `fastExitMs` of connecting it asks instead. Call ready() at each bootstrap and exited() at each
// exit; exited() resolves once it has restarted, quit, or found the launcher quitting.
function createTorRestarter({
  restart,
  askToRetry,
  quit,
  isQuitting,
  fastExitMs = 30_000,
  maxFastExits = 3,
  baseDelayMs = 1_000,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let readyAt = 0
  let fastExits = 0
  return {
    ready() {
      readyAt = now()
    },
    async exited() {
      fastExits = now() - readyAt < fastExitMs ? fastExits + 1 : 0
      if (fastExits >= maxFastExits) {
        fastExits = 0
        const error = new Error(
          `Tor stopped ${maxFastExits} times within ${fastExitMs / 1000} s of connecting`,
        )
        if (!(await askToRetry(error))) return quit()
      } else {
        await sleep(baseDelayMs * 2 ** fastExits)
      }
      if (!isQuitting()) await restart()
    },
  }
}

// The launcher's view of Tor: "off", "starting", "connected" or "restarting". `up()` gates the L1
// proxy, so it is true only between a bootstrap and the next exit.
function createTorStatus({ enabled, running }) {
  let state = enabled ? "starting" : "off"
  return {
    state: () => state,
    connected() {
      state = "connected"
    },
    restarting() {
      state = "restarting"
    },
    up: () => state === "connected" && running(),
  }
}

module.exports = {
  BOOTSTRAP_TIMEOUT_MS,
  createTorRestarter,
  createTorStatus,
  binaryName,
  bundleKey,
  freeLoopbackPort,
  startTor,
  torrcText,
}
