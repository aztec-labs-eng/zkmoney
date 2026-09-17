import { spawn, execFileSync, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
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
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createConnection } from "node:net"
import { e2eBuildEnv } from "../../packages/web-wallet/e2e/support/build-env.js"
import manifest from "./suites.json" with { type: "json" }
import { CANARY_SUITES } from "./coordinator.js"
import { stopGroup as kill, waitForExit } from "./processes.js"
import { captureLiveOutput, failureAnnotation } from "./output.js"

/**
 * Shared E2E steps. Each subcommand is one CI step; `prepare` mints the run identity the others
 * read from the environment, and `local` chains them for a one-machine run.
 */
type Suite = (typeof manifest)[number]
type Mode = "shared" | "canary"
const MODES: Mode[] = ["shared", "canary"]
const STACK_PORTS = [8080, 8081, 8083, 8545, 5001, 5060, 5070, 5071, 5090, 5499]
const IDENTITY = [
  "E2E_RUN_KEY",
  "E2E_RUN_DIR",
  "E2E_MODE",
  "E2E_COORDINATOR_URL",
  "E2E_COORDINATOR_PORT",
  "E2E_DEADLINE",
] as const
const USAGE =
  "Usage: run.mts prepare|local <shared|canary> | up | build | preview | ready | preflight | lane <n> | expiry | health | report"
const COORDINATOR_ARGS = [
  "--dir",
  "packages/backend",
  "exec",
  "tsx",
  "../sdk/test/shared-stack/server.ts",
]
const PREVIEW_ARGS = [
  "--dir",
  "packages/web-wallet",
  "preview",
  "--host",
  "127.0.0.1",
  "--port",
  "5499",
  "--strictPort",
]

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)))
const [command, argument] = process.argv.slice(2)
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
const inActions = Boolean(process.env.GITHUB_ACTIONS)

class TransportError extends Error {}

function identity(control = false) {
  const wanted = [...IDENTITY, ...(control ? ["E2E_CONTROL_KEY"] : [])]
  const missing = wanted.filter((name) => !process.env[name])
  if (missing.length)
    throw new Error(`Run \`run.mts prepare\` first; missing ${missing.join(", ")}`)
  const mode = process.env.E2E_MODE as Mode
  if (!MODES.includes(mode)) throw new Error(`Unknown E2E mode: ${mode}`)
  return {
    runKey: process.env.E2E_RUN_KEY!,
    dir: process.env.E2E_RUN_DIR!,
    mode,
    base: process.env.E2E_COORDINATOR_URL!,
    deadline: Number(process.env.E2E_DEADLINE),
    controlKey: process.env.E2E_CONTROL_KEY,
  }
}
type Identity = ReturnType<typeof identity>

const children: { child: ChildProcess; done: Promise<number>; log: string }[] = []
const abort = new AbortController()
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => abort.abort(new Error(signal)))
abort.signal.addEventListener("abort", () => {
  for (const { child } of children) kill(child)
})

function armDeadline(id: Identity) {
  const remaining = id.deadline - Date.now()
  if (remaining <= 0) throw new Error("Shared E2E run deadline already passed")
  setTimeout(() => abort.abort(new Error("Shared E2E run deadline reached")), remaining).unref()
}

/** Consumers never see the control key; only lane runners hold it. */
function childEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: "true", VITE_PROVER_ENABLED: "false" }
  delete env.E2E_CONTROL_KEY
  return { ...env, ...extra }
}

function start(
  id: Identity,
  label: string,
  args: string[],
  extra: NodeJS.ProcessEnv = {},
  live = false,
  prefix = "",
) {
  abort.signal.throwIfAborted()
  const log = resolve(id.dir, `${label}.log`)
  const fd = openSync(log, "a", 0o600)
  const child = spawn("pnpm", args, {
    cwd: root,
    detached: true,
    env: childEnv(extra),
    stdio: live ? ["ignore", "pipe", "pipe"] : ["ignore", fd, fd],
  })
  if (live) {
    captureLiveOutput(child.stdout!, fd, console.log, prefix)
    captureLiveOutput(child.stderr!, fd, console.log, prefix)
    child.once("close", () => closeSync(fd))
  } else closeSync(fd)
  const done = new Promise<number>((resolve, reject) => {
    child.once("error", reject)
    // A piped consumer can exit before its final diagnostic reaches stdout/stderr.
    child.once(live ? "close" : "exit", (code) => resolve(code ?? 1))
  })
  done.catch(() => {})
  const managed = { child, done, log }
  children.push(managed)
  return managed
}

async function waitFor(managed: ReturnType<typeof start>, timeoutMs: number) {
  try {
    await waitForExit(managed, timeoutMs, abort.signal)
  } catch (error) {
    console.error(readFileSync(managed.log, "utf8").split("\n").slice(-35).join("\n"))
    throw new Error(`${error}; ${managed.log}`)
  }
}

async function request(
  id: Identity,
  operation: string,
  suite = "runner",
  body: Record<string, unknown> = {},
  requestId = randomUUID(),
  signal: AbortSignal = AbortSignal.any([
    abort.signal,
    AbortSignal.timeout(operation === "health" ? 15_000 : 240_000),
  ]),
) {
  let response: Response
  let result: Record<string, any>
  try {
    response = await fetch(new URL(operation, id.base), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-e2e-run": id.runKey,
        ...(id.controlKey ? { "x-e2e-control": id.controlKey } : {}),
      },
      body: JSON.stringify({ id: requestId, suite, ...body }),
      signal,
    })
    // A body cut short is a transport failure too: the coordinator may already have acted.
    result = await response.json()
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error
    throw new TransportError(`${operation}: ${error}`)
  }
  if (!response.ok) throw new Error(`${operation}: ${result.error}`)
  return result
}

/** One request ID across transport retries, so a lost answer cannot consume a second suite. */
async function claim(id: Identity, lane: number): Promise<string | null> {
  const requestId = randomUUID()
  for (let attempt = 0; ; attempt++) {
    try {
      return (await request(id, "claim", `lane-${lane}`, { lane }, requestId)).suite
    } catch (error) {
      if (!(error instanceof TransportError) || attempt >= 2) throw error
      await delay(1000)
    }
  }
}

async function ready(check: () => Promise<unknown>, timeoutMs: number) {
  const until = Date.now() + timeoutMs
  let error: unknown
  while (Date.now() < until) {
    abort.signal.throwIfAborted()
    try {
      await check()
      return
    } catch (e) {
      error = e
    }
    await delay(1000)
  }
  throw new Error(`Service readiness timed out: ${error}`)
}

/** A dead stack fails this step's own consumer instead of running it to its timeout. */
function watchHealth(id: Identity) {
  let checking = false
  const timer = setInterval(async () => {
    if (checking || abort.signal.aborted) return
    checking = true
    try {
      await request(id, "health")
    } catch (e) {
      abort.abort(e)
    } finally {
      checking = false
    }
  }, 15_000)
  return () => clearInterval(timer)
}

async function runSuite(id: Identity, suite: Suite, lane?: number) {
  const startTime = Date.now()
  const report = resolve(id.dir, suite.id)
  mkdirSync(report, { recursive: true })
  console.log(
    inActions
      ? `::group::${suite.id} (${suite.phase}): ${suite.path}`
      : `Starting ${suite.id} (${suite.phase}): ${suite.path}`,
  )
  let error: unknown
  try {
    abort.signal.throwIfAborted()
    await request(id, "health")
    const fixture = await request(id, "activate", suite.id)
    const extra = {
      E2E_SUITE_ID: suite.id,
      E2E_L1_PRIVATE_KEY: fixture.privateKey,
      E2E_L1_RECIPIENT: fixture.recipient,
      E2E_PXE_DIRECTORY: resolve(id.dir, "state", suite.id, "pxe"),
      E2E_REPORT_DIR: report,
    }
    const args =
      suite.runner === "playwright"
        ? ["--dir", "packages/web-wallet", "test:e2e", suite.path, "--project=wallet", "--no-deps"]
        : [
            "--dir",
            "packages/sdk",
            "test:paylink-relayer",
            suite.path,
            "--retry=0",
            "--reporter=verbose",
            "--reporter=json",
            `--outputFile=${report}/vitest.json`,
          ]
    await waitFor(start(id, suite.id, args, extra, true), 22 * 60_000)
  } catch (e) {
    error = e
  } finally {
    // Even after an abort: an activation left behind would block every expiry suite.
    try {
      await request(id, "deactivate", suite.id, {}, undefined, AbortSignal.timeout(20_000))
    } catch (e) {
      error ??= e
    }
  }
  if (inActions) console.log("::endgroup::")
  const result = {
    id: suite.id,
    phase: suite.phase,
    lane,
    status: error ? "failed" : "passed",
    started: startTime,
    finished: Date.now(),
    ...(error ? { error: String(error) } : {}),
  }
  writeFileSync(resolve(report, "result.json"), JSON.stringify(result, null, 2))
  if (error && inActions) {
    const file =
      suite.runner === "playwright"
        ? `packages/web-wallet/e2e/${suite.path}`
        : `packages/sdk/${suite.path}`
    console.log(
      failureAnnotation(
        `E2E ${suite.id} failed`,
        `${error}. See the ${suite.id} group in this step's log and its report in the shared E2E artifact.`,
        file,
      ),
    )
  }
  console.log(
    `${error ? "FAIL" : "PASS"} ${suite.id} (${Math.round((Date.now() - startTime) / 1000)}s)${
      error ? `: ${error}` : ""
    }`,
  )
  return !error
}

function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port })
    socket.setTimeout(1000)
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("error", () => {
      socket.destroy()
      resolve(false)
    })
    socket.once("timeout", () => {
      socket.destroy()
      resolve(false)
    })
  })
}

const STEP_RECORDS = ["lane-1", "lane-2", "lane-3", "lane-4", "expiry", "health"]

/** A lane or expiry step's own outcome; report needs it because those steps run continue-on-error. */
function recordStep(id: Identity, name: string, error: unknown) {
  mkdirSync(resolve(id.dir, "steps"), { recursive: true })
  writeFileSync(
    resolve(id.dir, "steps", `${name}.json`),
    JSON.stringify(
      {
        name,
        status: error ? "failed" : "passed",
        finished: Date.now(),
        ...(error ? { error: String(error) } : {}),
      },
      null,
      2,
    ),
  )
}

function expectedSuites(mode: Mode) {
  return manifest.filter((s) =>
    mode === "canary"
      ? s.phase === "ordinary" && CANARY_SUITES.includes(s.id)
      : s.phase === "ordinary" || s.phase === "expiry",
  )
}

// ── Subcommands ─────────────────────────────────────────────────────────────

async function prepare(mode: string) {
  if (!MODES.includes(mode as Mode)) throw new Error(USAGE)
  execFileSync(process.execPath, [resolve(root, "scripts/e2e/suites.mjs"), mode])
  const port = Number(process.env.E2E_COORDINATOR_PORT ?? 5099)
  for (const p of [...STACK_PORTS, port])
    if (await listening(p))
      throw new Error(`Port ${p} is already in use; shared E2E needs its own fresh stack`)
  const runKey = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`
    : `local-${randomUUID()}`
  const dir = resolve(process.env.E2E_RESULTS_DIR ?? "/tmp/obsidion-shared-e2e", runKey)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(
    resolve(dir, "run.json"),
    JSON.stringify(
      {
        runKey,
        mode,
        commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        started: Date.now(),
      },
      null,
      2,
    ),
  )
  return {
    E2E_RUN_KEY: runKey,
    E2E_RUN_DIR: dir,
    E2E_MODE: mode,
    E2E_COORDINATOR_URL: `http://127.0.0.1:${port}/`,
    E2E_COORDINATOR_PORT: String(port),
    E2E_DEADLINE: String(Date.now() + Number(process.env.E2E_RUN_TIMEOUT_MS ?? 45 * 60_000)),
    E2E_CONTROL_KEY: randomUUID(),
  }
}

/** Later steps read the identity from the job environment; a shell can `eval` the same output. */
function exportIdentity(values: Record<string, string>) {
  if (process.env.GITHUB_ENV) {
    console.log(`::add-mask::${values.E2E_CONTROL_KEY}`)
    appendFileSync(
      process.env.GITHUB_ENV,
      Object.entries(values)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(""),
    )
    console.log(`Prepared shared E2E run ${values.E2E_RUN_KEY}; reports: ${values.E2E_RUN_DIR}`)
  } else
    console.log(
      Object.entries(values)
        .map(([k, v]) => `export ${k}='${v}'`)
        .join("\n"),
    )
}

async function up(id: Identity) {
  const relayerKey = execFileSync(
    "cast",
    ["wallet", "private-key", "test test test test test test test test test test test junk", "8"],
    { encoding: "utf8" },
  ).trim()
  console.log(`Starting one sandbox for ${id.runKey}`)
  await waitFor(
    start(id, "stack", ["sandbox:up", "--no-ticker"], { SANDBOX_RELAYER_PRIVATE_KEY: relayerKey }),
    20 * 60_000,
  )
  // Bring-up overlaps the relayer's build; the coordinator's health check is the gate before tests.
  await ready(async () => {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("pgrep", ["-f", "oxide-relayer/dest/bin/oxide-relayer.js"], {
        stdio: "ignore",
      })
      child.once("exit", (code) =>
        code === 0 ? resolve() : reject(new Error("Relayer is still starting")),
      )
    })
  }, 12 * 60_000)
}

async function build(id: Identity) {
  await waitFor(
    start(id, "web-build", ["--dir", "packages/web-wallet", "build"], e2eBuildEnv),
    7 * 60_000,
  )
}

/** Foreground of its own background step, so a cancel reaches the server through this process. */
async function preview(id: Identity) {
  const server = start(id, "web-preview", PREVIEW_ARGS, e2eBuildEnv, true)
  try {
    await waitForExit(server, 24 * 3600_000, abort.signal)
  } catch (error) {
    if (!abort.signal.aborted) throw error
  }
}

/** After the last suite: the coordinator and the preview must both still be alive. */
async function health(id: Identity) {
  let error: unknown
  try {
    const status = await request(id, "health")
    const response = await fetch("http://127.0.0.1:5499", { signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw new Error(`Preview: HTTP ${response.status}`)
    console.log(`Stack healthy at block ${status.block}, chain drift ${status.drift}s`)
  } catch (e) {
    error = e
  }
  recordStep(id, "health", error)
  if (error) throw error
}

async function readyAll(id: Identity) {
  await ready(() => request(id, "health"), 60_000)
  await ready(async () => {
    const response = await fetch("http://127.0.0.1:5499", { signal: AbortSignal.timeout(2000) })
    if (!response.ok) throw new Error(`Preview: HTTP ${response.status}`)
  }, 30_000)
}

async function preflight(id: Identity) {
  await waitFor(
    start(
      id,
      "preflight",
      ["--dir", "packages/web-wallet", "test:e2e", "--project=preflight"],
      { E2E_SUITE_ID: "preflight", E2E_REPORT_DIR: resolve(id.dir, "preflight") },
      true,
    ),
    3 * 60_000,
  )
}

async function lane(id: Identity, lane: number) {
  if (!Number.isInteger(lane) || lane < 1) throw new Error(USAGE)
  const stop = watchHealth(id)
  let error: unknown
  try {
    while (!abort.signal.aborted) {
      const claimed = await claim(id, lane)
      if (!claimed) break
      const suite = manifest.find((s) => s.id === claimed)
      if (!suite) throw new Error(`Coordinator claimed unknown suite ${claimed}`)
      if (!(await runSuite(id, suite, lane))) error ??= new Error(`Lane ${lane} had failing suites`)
    }
    abort.signal.throwIfAborted()
    console.log(`Lane ${lane}: no suites left`)
  } catch (e) {
    error = e
  } finally {
    stop()
    recordStep(id, `lane-${lane}`, error)
  }
  if (error) throw error
}

async function expiry(id: Identity) {
  let error: unknown
  const stop = watchHealth(id)
  try {
    if (id.mode === "canary") console.log("Canary mode runs no expiry suites")
    else
      for (const suite of manifest
        .filter((s) => s.phase === "expiry")
        .sort((a, b) => a.order! - b.order!))
        if (!(await runSuite(id, suite))) error ??= new Error("One or more expiry suites failed")
    abort.signal.throwIfAborted()
  } catch (e) {
    error = e
  } finally {
    stop()
    recordStep(id, "expiry", error)
  }
  if (error) throw error
}

/** The gate: every expected suite must have a passing result, or the job fails here. */
function report(id: Identity) {
  const read = (name: string) => {
    const file = resolve(id.dir, name)
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined
  }
  // PXE stores and signer keys never reach the artifact.
  rmSync(resolve(id.dir, "state"), { recursive: true, force: true })
  const run = read("run.json") ?? {}
  const suites = expectedSuites(id.mode).map(
    (s) =>
      read(`${s.id}/result.json`) ?? {
        id: s.id,
        phase: s.phase,
        status: "missing",
        lane: undefined,
      },
  )
  const steps = STEP_RECORDS.map(
    (name) => read(`steps/${name}.json`) ?? { name, status: "missing" },
  )
  const finished = Date.now()
  const status =
    suites.every((r) => r.status === "passed") && steps.every((r) => r.status === "passed")
      ? "passed"
      : "failed"
  const summary = {
    runKey: id.runKey,
    mode: id.mode,
    commit: run.commit,
    started: run.started,
    finished,
    elapsedSeconds: run.started ? (finished - run.started) / 1000 : undefined,
    status,
    host: { lastHealth: read("health.json") },
    steps,
    suites,
  }
  writeFileSync(resolve(id.dir, "summary.json"), JSON.stringify(summary, null, 2))
  const seconds = (r: (typeof suites)[number]) =>
    r.finished && r.started ? Math.round((r.finished - r.started) / 1000) : ""
  const table = `| Suite | Phase | Lane | Result | Seconds |\n| --- | --- | --- | --- | --- |\n${suites
    .map((r) => `| ${r.id} | ${r.phase} | ${r.lane ?? ""} | ${r.status} | ${seconds(r)} |`)
    .join("\n")}\n`
  const headline = `Shared E2E (${id.mode}): ${status}${
    summary.elapsedSeconds
      ? `, ${Math.round(summary.elapsedSeconds)}s including stack startup and cleanup`
      : ""
  }.`
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${headline}\n\n${table}`)
  console.log(`${headline}\n\n${table}`)
  if (status !== "passed")
    throw new Error(
      `Not passed: ${[...suites, ...steps]
        .filter((r) => r.status !== "passed")
        .map((r) => `${r.id ?? r.name} (${r.status}${r.error ? `: ${r.error}` : ""})`)
        .join("; ")}`,
    )
}

/** One-machine run of the same steps; lanes are child processes, as in CI. */
async function local(mode: string) {
  const values = await prepare(mode)
  Object.assign(process.env, values)
  const id = identity(true)
  armDeadline(id)
  console.log(`Shared E2E ${mode} run ${id.runKey}; reports: ${id.dir}`)
  let error: unknown
  try {
    await up(id)
    await build(id)
    const coordinator = start(id, "coordinator", COORDINATOR_ARGS, {
      E2E_CONTROL_KEY: id.controlKey,
    })
    coordinator.done.then((code) => abort.abort(new Error(`Fixture coordinator exited ${code}`)))
    const server = start(id, "web-preview", PREVIEW_ARGS, e2eBuildEnv)
    server.done.then((code) => abort.abort(new Error(`Web preview exited ${code}`)))
    await readyAll(id)
    await preflight(id)
    const lanes = Array.from({ length: 4 }, (_, i) =>
      start(
        id,
        `lane-${i + 1}`,
        [
          "--dir",
          "packages/backend",
          "exec",
          "tsx",
          "../../scripts/e2e/run.mts",
          "lane",
          String(i + 1),
        ],
        { E2E_CONTROL_KEY: id.controlKey },
        true,
        `[lane-${i + 1}] `,
      ),
    )
    const codes = await Promise.all(lanes.map((l) => l.done))
    abort.signal.throwIfAborted()
    if (codes.some((code) => code !== 0)) error = new Error(`Lane exit codes: ${codes.join(", ")}`)
    await expiry(id).catch((e) => (error ??= e))
    await health(id)
  } catch (e) {
    error = e
    console.error(e)
  } finally {
    abort.abort(new Error("Shared E2E teardown"))
    for (const { child } of children) kill(child)
    await delay(2000)
    const cleanup = spawn("pnpm", ["sandbox:down"], { cwd: root, stdio: "inherit" })
    const status = await new Promise<number>((resolve) => {
      const timer = setTimeout(() => {
        cleanup.kill("SIGKILL")
        resolve(1)
      }, 30_000)
      cleanup.once("exit", (code) => {
        clearTimeout(timer)
        resolve(code ?? 1)
      })
    })
    if (status !== 0) error ??= new Error("Sandbox cleanup failed")
    for (const { child } of children) kill(child, "SIGKILL")
  }
  report(id)
  if (error) throw error
}

// ── Entry ───────────────────────────────────────────────────────────────────

try {
  switch (command) {
    case "prepare":
      exportIdentity(await prepare(argument!))
      break
    case "local":
      await local(argument!)
      break
    case "up": {
      const id = identity()
      armDeadline(id)
      await up(id)
      break
    }
    case "build": {
      const id = identity()
      armDeadline(id)
      await build(id)
      break
    }
    case "preview":
      await preview(identity())
      break
    case "ready":
      await readyAll(identity())
      break
    case "health":
      await health(identity())
      break
    case "preflight": {
      const id = identity()
      armDeadline(id)
      await preflight(id)
      break
    }
    case "lane": {
      const id = identity(true)
      armDeadline(id)
      await lane(id, Number(argument))
      break
    }
    case "expiry": {
      const id = identity(true)
      armDeadline(id)
      await expiry(id)
      break
    }
    case "report":
      report(identity())
      break
    default:
      throw new Error(USAGE)
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
} finally {
  // A successful `up` hands its stack to the later steps; `sandbox:down` is its teardown.
  if (abort.signal.aborted || process.exitCode)
    for (const { child } of children) kill(child, "SIGKILL")
}
