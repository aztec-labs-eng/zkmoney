import { execFileSync, spawn, spawnSync } from "node:child_process"
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import { networkInterfaces, userInfo } from "node:os"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  api,
  assertIdentity,
  identity,
  privateIPv4,
  publicKey,
  readArtifact,
  readJson,
  sleep,
  userName,
  validateDescriptor,
  waitForArtifact,
  writeJson,
} from "./protocol.mjs"
import { authorizedKey, sshArgs, sshdConfig } from "./ssh.mjs"

const state = resolve(process.env.RUNNER_TEMP ?? "/tmp", "e2e-connectivity")
const id = identity()
const command = process.argv[2]
mkdirSync(state, { recursive: true, mode: 0o700 })
const path = (name) => resolve(state, name)
const sudo = (...args) =>
  execFileSync("sudo", ["-n", ...args], { encoding: "utf8", timeout: 15_000 })
const keygen = (name) =>
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path(name)])
const remove = (name) => rmSync(path(name), { force: true })

async function cleanupHost() {
  const errors = []
  // Revoke first, including partial startup, then terminate sessions owned by the dedicated user.
  writeFileSync(path("authorized_keys"), "", { mode: 0o600 })
  if (existsSync(path("host-owned.json"))) {
    const { user } = readJson(path("host-owned.json"))
    if (user !== userName()) throw new Error("Refusing to clean a different run's SSH user")
    const result = spawnSync("sudo", ["-n", "pkill", "-KILL", "-u", user], {
      encoding: "utf8",
      timeout: 10_000,
    })
    if (![0, 1].includes(result.status)) errors.push(`session cleanup: ${result.stderr}`)
    if (existsSync(path("sshd.pid"))) {
      const pid = readFileSync(path("sshd.pid"), "utf8").trim()
      if (!/^\d+$/.test(pid)) throw new Error("Invalid owned sshd PID")
      const killed = spawnSync("sudo", ["-n", "kill", "-TERM", pid], {
        encoding: "utf8",
        timeout: 10_000,
      })
      if (killed.status !== 0 && !/No such process/.test(killed.stderr)) errors.push(killed.stderr)
      remove("sshd.pid")
    }
    if (spawnSync("id", [user], { stdio: "ignore" }).status === 0) {
      try {
        sudo("userdel", user)
      } catch (error) {
        errors.push(error.message)
      }
    }
    if (!errors.length) remove("host-owned.json")
  }
  remove("host-key")
  remove("host-key.pub")
  if (errors.length) throw new Error(errors.join("\n"))
}

function cleanupClient() {
  if (existsSync(path("tunnel.pid"))) {
    const pid = Number(readFileSync(path("tunnel.pid"), "utf8"))
    if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("Invalid owned tunnel PID")
    try {
      process.kill(pid)
    } catch (error) {
      if (error.code !== "ESRCH") throw error
    }
    remove("tunnel.pid")
  }
  for (const name of [
    "client-key",
    "client-key.pub",
    "unknown-key",
    "unknown-key.pub",
    "known_hosts",
  ])
    remove(name)
}

async function host() {
  let reason = "host deadline exceeded"
  let success = false
  let stopping = false
  const expires = Date.now() + 8 * 60_000
  const servers = []
  let sshd
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      reason = signal
      stopping = true
    })
  try {
    for (const tool of ["ssh", "ssh-keygen", "unzip", "ip", "sudo"]) {
      execFileSync("which", [tool], { stdio: "inherit" })
    }
    sudo("test", "-x", "/usr/sbin/sshd")
    const route = JSON.parse(
      execFileSync("ip", ["-json", "route", "get", "1.1.1.1"], { encoding: "utf8" }),
    )[0]
    const address = route.prefsrc
    const ownAddresses = Object.values(networkInterfaces())
      .flat()
      .map((entry) => entry?.address)
    if (!privateIPv4(address) || !ownAddresses.includes(address))
      throw new Error("Gantry has no private IPv4 on its default route")
    const user = userName()
    if (spawnSync("id", [user], { stdio: "ignore" }).status === 0)
      throw new Error("Probe SSH user already exists")
    keygen("host-key")
    writeFileSync(path("authorized_keys"), "", { mode: 0o600 })
    writeJson(path("host-owned.json"), { user })
    sudo(
      "useradd",
      "--no-create-home",
      "--home-dir",
      "/nonexistent",
      "--shell",
      "/bin/false",
      "--password",
      "*",
      user,
    )
    const config = sshdConfig({
      state,
      address,
      user,
      keyReader: userInfo().username,
      ports: [18080],
    })
    writeFileSync(path("sshd_config"), config, { mode: 0o600 })
    sudo("mkdir", "-p", "/run/sshd")
    sudo("/usr/sbin/sshd", "-t", "-f", path("sshd_config"))
    writeFileSync(
      path("effective-sshd.txt"),
      sudo("/usr/sbin/sshd", "-T", "-f", path("sshd_config")),
    )
    const log = openSync(path("sshd.log"), "a", 0o600)
    sshd = spawn("sudo", ["-n", "/usr/sbin/sshd", "-D", "-e", "-f", path("sshd_config")], {
      stdio: ["ignore", log, log],
    })
    for (const port of [18080, 18081]) {
      const server = createServer((request, response) => {
        response.setHeader("Content-Type", "application/json")
        response.end(JSON.stringify({ ...id, port }))
      })
      servers.push(server)
      await new Promise((resolve, reject) => {
        server.once("error", reject)
        server.listen(port, "127.0.0.1", resolve)
      })
    }
    await sleep(1000)
    if (sshd.exitCode !== null || !existsSync(path("sshd.pid")))
      throw new Error("sshd did not start")
    const oxide = execFileSync("git", ["ls-tree", "HEAD", "vendor/oxide"], {
      encoding: "utf8",
    }).split(/\s+/)[2]
    writeJson(path("descriptor.json"), {
      ...id,
      version: 1,
      address,
      sshPort: 2222,
      user,
      ports: [18080],
      expires,
      hostKey: publicKey(readFileSync(path("host-key.pub"), "utf8")),
      oxide,
      aztec: process.env.AZTEC_VERSION,
      runner: process.env.RUNNER_NAME,
    })
    console.log(
      `Private probe listening on ${address}:2222; deadline ${new Date(expires).toISOString()}`,
    )
    let authorized = false
    while (!stopping && Date.now() < expires) {
      if (sshd.exitCode !== null) throw new Error("sshd exited while consumers were running")
      if (!authorized) {
        const key = await readArtifact("key", "key.json")
        if (key) {
          assertIdentity(key)
          writeFileSync(path("authorized_keys"), authorizedKey(key.publicKey, [18080]), {
            mode: 0o600,
          })
          authorized = true
          console.log("Authorized the probe consumer for 127.0.0.1:18080 only")
        }
      }
      const done = await readArtifact("stop", "stop.json")
      if (done) {
        assertIdentity(done)
        reason = "completion signal"
        success = true
        break
      }
      const run = await api(`actions/runs/${id.run}`)
      if (run.run_attempt !== Number(id.attempt) || run.status === "completed") {
        reason = "workflow stopped"
        break
      }
      const { jobs } = await api(`actions/runs/${id.run}/attempts/${id.attempt}/jobs?per_page=100`)
      const consumers = jobs.filter((job) => job.name.endsWith("Private transport consumer"))
      if (consumers.length && consumers.every((job) => job.status === "completed")) {
        reason = "consumer reached terminal state"
        success = true
        break
      }
      await sleep(3000)
    }
  } catch (error) {
    reason = error.stack
  } finally {
    for (const server of servers) {
      server.closeAllConnections()
      server.close()
    }
    try {
      await cleanupHost()
    } catch (error) {
      reason += `\ncleanup: ${error.stack}`
      success = false
    }
    console.log(reason)
    writeJson(path("host-result.json"), { ...id, success, reason, stopped: Date.now() })
  }
  process.exitCode = success ? 0 : 1
}

async function startHost() {
  const log = openSync(path("host.log"), "a", 0o600)
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "host"], {
    detached: true,
    stdio: ["ignore", log, log],
  })
  writeFileSync(path("host.pid"), String(child.pid))
  child.unref()
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (existsSync(path("host-result.json")))
      throw new Error(readJson(path("host-result.json")).reason)
    if (existsSync(path("descriptor.json"))) return
    await sleep(250)
  }
  throw new Error("Host startup exceeded 30 seconds; inspect host.log")
}

async function client() {
  const descriptor = validateDescriptor(readJson(path("descriptor.json")))
  if (descriptor.runner === process.env.RUNNER_NAME)
    throw new Error("Probe must use two distinct runners")
  writeFileSync(
    path("known_hosts"),
    `[${descriptor.address}]:2222 ${publicKey(descriptor.hostKey)}\n`,
    { mode: 0o600 },
  )
  const args = sshArgs(descriptor, state)
  const deadline = Math.min(descriptor.expires, Date.now() + 90_000)
  let connected = false
  try {
    while (Date.now() < deadline) {
      const log = openSync(path("client.log"), "a", 0o600)
      const child = spawn("ssh", [...args, "-v", "-N", "-L", "127.0.0.1:18080:127.0.0.1:18080"], {
        stdio: ["ignore", log, log],
      })
      closeSync(log)
      writeFileSync(path("tunnel.pid"), String(child.pid))
      const attemptDeadline = Math.min(deadline, Date.now() + 8000)
      while (child.exitCode === null && Date.now() < attemptDeadline) {
        await sleep(500)
        try {
          const response = await fetch("http://127.0.0.1:18080", {
            signal: AbortSignal.timeout(1000),
          })
          assertIdentity(await response.json())
          connected = true
          break
        } catch {
          // Let SSH finish its own connection timeout so diagnostics retain the cause.
        }
      }
      if (connected) break
      child.kill()
      remove("tunnel.pid")
      await sleep(1000)
    }
    if (!connected)
      throw new Error(
        `Private SSH forwarding failed to ${descriptor.address}:2222; Gantry routing/security-group configuration is required`,
      )
    const deny = (name, extra, pattern, key) => {
      const result = spawnSync("ssh", [...sshArgs(descriptor, state, key), ...extra], {
        encoding: "utf8",
        timeout: 10_000,
      })
      if (result.error || result.status === 0 || !pattern.test(result.stderr))
        throw new Error(`${name} was not demonstrably denied: ${result.stderr}`)
      console.log(`PASS ${name}`)
    }
    deny("shell execution", ["true"], /administratively prohibited|session request failed/)
    deny("unlisted loopback port", ["-W", "127.0.0.1:18081"], /administratively prohibited/)
    deny("metadata address", ["-W", "169.254.169.254:80"], /administratively prohibited/)
    deny(
      "remote forwarding",
      ["-N", "-R", "127.0.0.1:18082:127.0.0.1:18080"],
      /remote port forwarding failed/,
    )
    keygen("unknown-key")
    deny("unknown consumer key", ["-W", "127.0.0.1:18080"], /Permission denied/, "unknown-key")
    writeFileSync(
      path("known_hosts"),
      `[${descriptor.address}]:2222 ${publicKey(readFileSync(path("unknown-key.pub"), "utf8"))}\n`,
    )
    deny("wrong host key", ["-W", "127.0.0.1:18080"], /Host key verification failed/)
    writeJson(path("client-result.json"), {
      ...id,
      success: true,
      hostRunner: descriptor.runner,
      clientRunner: process.env.RUNNER_NAME,
      checked: Date.now(),
    })
    console.log("PASS private forwarding between distinct Gantry runners with pinned host key")
  } finally {
    cleanupClient()
  }
}

try {
  if (command === "host") await host()
  else if (command === "start-host") await startHost()
  else if (command === "wait-host") {
    const deadline = Date.now() + 9 * 60_000
    while (!existsSync(path("host-result.json")) && Date.now() < deadline) await sleep(2000)
    const result = readJson(path("host-result.json"))
    console.log(result.reason)
    if (!result.success) throw new Error("Probe host failed; inspect host-result.json and host.log")
  } else if (command === "cleanup-host") {
    if (existsSync(path("host.pid"))) {
      try {
        process.kill(Number(readFileSync(path("host.pid"), "utf8")))
      } catch (error) {
        if (error.code !== "ESRCH") throw error
      }
      const deadline = Date.now() + 20_000
      while (!existsSync(path("host-result.json")) && Date.now() < deadline) await sleep(250)
      remove("host.pid")
    }
    await cleanupHost()
  } else if (command === "key") {
    keygen("client-key")
    writeJson(path("key.json"), {
      ...id,
      publicKey: publicKey(readFileSync(path("client-key.pub"), "utf8")),
    })
  } else if (command === "ready") {
    writeJson(
      path("descriptor.json"),
      validateDescriptor(await waitForArtifact("descriptor", "descriptor.json", 3 * 60_000)),
    )
  } else if (command === "client") await client()
  else if (command === "cleanup-client") cleanupClient()
  else if (command === "stop") writeJson(path("stop.json"), id)
  else throw new Error(`Unknown command ${command}`)
} catch (error) {
  console.error(error)
  appendFileSync(path("failure.log"), `${command}: ${error.stack}\n`)
  process.exitCode = 1
}
