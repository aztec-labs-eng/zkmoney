import { spawn, execFileSync, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  appendFileSync,
  closeSync,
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
import { stopGroup as kill, waitForExit } from "./processes.js"
import { captureLiveOutput, failureAnnotation } from "./output.js"

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)))
const mode = process.argv[2] ?? "shared"
if (!["shared", "canary"].includes(mode)) throw new Error("Usage: run.mts shared|canary")
execFileSync(process.execPath, [resolve(root, "scripts/e2e/suites.mjs"), mode])
const runKey = process.env.GITHUB_RUN_ID
  ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`
  : `local-${randomUUID()}`
const dir = resolve(process.env.E2E_RESULTS_DIR ?? "/tmp/obsidion-shared-e2e", runKey)
mkdirSync(dir, { recursive: true, mode: 0o700 })
const controlKey = randomUUID()
const port = Number(process.env.E2E_COORDINATOR_PORT ?? 5099)
const base = `http://127.0.0.1:${port}/`
const env: NodeJS.ProcessEnv = {
  ...process.env,
  CI: "true",
  VITE_PROVER_ENABLED: "false",
  E2E_RUN_KEY: runKey,
  E2E_RUN_DIR: dir,
  E2E_COORDINATOR_URL: base,
  E2E_COORDINATOR_PORT: String(port),
}
delete env.E2E_CONTROL_KEY
const children: { child: ChildProcess; done: Promise<number>; log: string }[] = []
const results: {
  id: string
  phase: string
  status: string
  started: number
  finished: number
  error?: string
}[] = []
let lastHealth: { runKey: string; block: number; timestamp: number; drift: number } | undefined
const started = Date.now()
const abort = new AbortController()
const deadline = setTimeout(
  () => abort.abort(new Error("Shared E2E run deadline reached")),
  Number(process.env.E2E_RUN_TIMEOUT_MS ?? 45 * 60_000),
)
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => abort.abort(new Error(signal)))
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))
abort.signal.addEventListener("abort", () => {
  for (const { child } of children) kill(child)
})

function start(label: string, args: string[], extra: NodeJS.ProcessEnv = {}, live = false) {
  abort.signal.throwIfAborted()
  const log = resolve(dir, `${label}.log`)
  const fd = openSync(log, "a", 0o600)
  const child = spawn("pnpm", args, {
    cwd: root,
    detached: true,
    env: { ...env, ...extra },
    stdio: live ? ["ignore", "pipe", "pipe"] : ["ignore", fd, fd],
  })
  if (live) {
    captureLiveOutput(child.stdout!, label, fd)
    captureLiveOutput(child.stderr!, label, fd)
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

async function request(operation: string, suite = "runner") {
  const response = await fetch(new URL(operation, base), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-e2e-run": runKey,
      "x-e2e-control": controlKey,
    },
    body: JSON.stringify({ id: randomUUID(), suite }),
    signal: AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(operation === "health" ? 15_000 : 240_000),
    ]),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(`${operation}: ${body.error}`)
  if (operation === "health") lastHealth = body
  return body
}

async function ready(check: () => Promise<unknown>, timeoutMs: number, child?: ChildProcess) {
  const until = Date.now() + timeoutMs
  let error: unknown
  while (Date.now() < until) {
    abort.signal.throwIfAborted()
    if (child && child.exitCode !== null) throw new Error("Service exited before readiness")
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

async function runSuite(suite: (typeof manifest)[number]) {
  const startTime = Date.now()
  const report = resolve(dir, suite.id)
  mkdirSync(report, { recursive: true })
  console.log(`Starting ${suite.id} (${suite.phase}): ${suite.path}`)
  let error: unknown
  try {
    abort.signal.throwIfAborted()
    await request("health")
    const fixture = await request("activate", suite.id)
    const extra = {
      E2E_SUITE_ID: suite.id,
      E2E_L1_PRIVATE_KEY: fixture.privateKey,
      E2E_L1_RECIPIENT: fixture.recipient,
      E2E_PXE_DIRECTORY: resolve(dir, "state", suite.id, "pxe"),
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
    await waitFor(start(suite.id, args, extra, true), 22 * 60_000)
  } catch (e) {
    error = e
  } finally {
    try {
      if (!abort.signal.aborted) await request("deactivate", suite.id)
    } catch (e) {
      error ??= e
    }
  }
  results.push({
    id: suite.id,
    phase: suite.phase,
    status: error ? "failed" : "passed",
    started: startTime,
    finished: Date.now(),
    ...(error ? { error: String(error) } : {}),
  })
  writeFileSync(resolve(dir, suite.id, "result.json"), JSON.stringify(results.at(-1), null, 2))
  if (error && process.env.GITHUB_ACTIONS) {
    const file =
      suite.runner === "playwright"
        ? `packages/web-wallet/e2e/${suite.path}`
        : `packages/sdk/${suite.path}`
    console.log(
      failureAnnotation(
        `E2E ${suite.id} failed`,
        `${error}. See [${suite.id}] output and the ${suite.id} report in the shared E2E artifact.`,
        file,
      ),
    )
  }
  console.log(
    `${error ? "FAIL" : "PASS"} ${suite.id} (${Math.round((Date.now() - startTime) / 1000)}s)${
      error ? `: ${error}` : ""
    }`,
  )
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

let ownsStack = false
let host: ReturnType<typeof start> | undefined
let healthTimer: NodeJS.Timeout | undefined
let error: unknown
try {
  for (const p of [8080, 8081, 8083, 8545, 5001, 5060, 5070, 5071, 5090, 5499, port]) {
    if (await listening(p))
      throw new Error(`Port ${p} is already in use; shared E2E needs its own fresh stack`)
  }
  const relayerKey = execFileSync(
    "cast",
    ["wallet", "private-key", "test test test test test test test test test test test junk", "8"],
    { encoding: "utf8" },
  ).trim()
  ownsStack = true
  console.log(`Starting one sandbox for ${runKey}; reports: ${dir}`)
  await waitFor(
    start("stack", ["sandbox:up", "--no-ticker"], { SANDBOX_RELAYER_PRIVATE_KEY: relayerKey }),
    20 * 60_000,
  )
  // Bring-up overlaps the relayer's build; fixture health is the readiness gate before tests.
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
  host = start(
    "coordinator",
    ["--dir", "packages/backend", "exec", "tsx", "../sdk/test/shared-stack/server.ts"],
    { E2E_CONTROL_KEY: controlKey },
  )
  await ready(() => request("health"), 60_000, host.child)
  host.done.then(
    (code) => abort.abort(new Error(`Fixture coordinator exited unexpectedly: ${code}`)),
    (error) => abort.abort(error),
  )
  let checking = false
  healthTimer = setInterval(async () => {
    if (checking || abort.signal.aborted) return
    checking = true
    try {
      await request("health")
    } catch (e) {
      abort.abort(e)
      for (const { child } of children) kill(child)
    } finally {
      checking = false
    }
  }, 15_000)
  await waitFor(
    start("web-build", ["--dir", "packages/web-wallet", "build"], e2eBuildEnv),
    7 * 60_000,
  )
  const preview = start(
    "web-preview",
    [
      "--dir",
      "packages/web-wallet",
      "preview",
      "--host",
      "127.0.0.1",
      "--port",
      "5499",
      "--strictPort",
    ],
    e2eBuildEnv,
  )
  preview.done.then(
    (code) => abort.abort(new Error(`Web preview exited unexpectedly: ${code}`)),
    (error) => abort.abort(error),
  )
  await ready(
    async () => {
      const response = await fetch("http://127.0.0.1:5499", { signal: AbortSignal.timeout(2000) })
      if (!response.ok) throw new Error(`Preview: HTTP ${response.status}`)
    },
    30_000,
    preview.child,
  )
  await waitFor(
    start(
      "preflight",
      ["--dir", "packages/web-wallet", "test:e2e", "--project=preflight"],
      {
        E2E_SUITE_ID: "preflight",
        E2E_REPORT_DIR: resolve(dir, "preflight"),
      },
      true,
    ),
    3 * 60_000,
  )
  const ordinary = manifest.filter(
    (s) =>
      s.phase === "ordinary" &&
      (mode !== "canary" || ["onboarding-claim", "bridge-deposit"].includes(s.id)),
  )
  let next = 0
  await Promise.all(
    Array.from({ length: mode === "canary" ? 2 : 4 }, async () => {
      while (next < ordinary.length && !abort.signal.aborted) await runSuite(ordinary[next++]!)
    }),
  )
  abort.signal.throwIfAborted()
  if (mode === "shared")
    for (const suite of manifest
      .filter((s) => s.phase === "expiry")
      .sort((a, b) => a.order! - b.order!))
      await runSuite(suite)
  await request("health")
  if (results.some((r) => r.status !== "passed")) throw new Error("One or more E2E suites failed")
} catch (e) {
  error = e
  console.error(e)
} finally {
  clearTimeout(deadline)
  clearInterval(healthTimer)
  // Stop accepting control work before reaping consumers and services.
  abort.abort(new Error("Shared E2E teardown"))
  for (const { child } of children) kill(child)
  await delay(2000)
  if (ownsStack) {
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
  }
  for (const { child } of children) kill(child, "SIGKILL")
  rmSync(resolve(dir, "state"), { recursive: true, force: true })
  const summary = {
    runKey,
    mode,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    started,
    finished: Date.now(),
    elapsedSeconds: (Date.now() - started) / 1000,
    status: error ? "failed" : "passed",
    error: error ? String(error) : undefined,
    host: {
      lastHealth,
      exitCode: host?.child.exitCode,
      signal: host?.child.signalCode,
    },
    suites: results,
  }
  writeFileSync(resolve(dir, "summary.json"), JSON.stringify(summary, null, 2))
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `\nShared E2E (${mode}): ${summary.status}, ${Math.round(
        summary.elapsedSeconds,
      )}s including stack startup and cleanup.\n\n| Suite | Result | Seconds |\n| --- | --- | --- |\n${results
        .map((r) => `| ${r.id} | ${r.status} | ${Math.round((r.finished - r.started) / 1000)} |`)
        .join("\n")}\n`,
    )
  process.exitCode = error ? 1 : 0
}
