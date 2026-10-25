import { randomUUID } from "node:crypto"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { findSuite, type RunMode } from "../manifest.js"

export type { RunMode }

export type RunConfig = {
  root: string
  mode: RunMode
  /** Ordinary suites a canary run adds. */
  suites: string[]
  lanes: number
  runKey: string
  resultsDir: string
  coordinatorUrl: URL
  coordinatorPort: number
  controlKey: string
  childEnv: NodeJS.ProcessEnv
}

export const timeouts = {
  run: 45 * 60_000,
  stack: 20 * 60_000,
  relayer: 12 * 60_000,
  build: 7 * 60_000,
  coordinator: 60_000,
  preview: 30_000,
  preflight: 3 * 60_000,
  suite: 22 * 60_000,
  // sandbox-down.sh kills ten ports with a grace period each and then polls them for
  // SANDBOX_PORT_RELEASE_TIMEOUT seconds; truncating that wait would fail an otherwise clean run.
  cleanup: 60_000,
} as const

/** Consecutive failed liveness probes (15s apart) that mean the shared stack is really gone. */
export const healthFailuresBeforeAbort = 3

export const requiredPorts = [8080, 8081, 8083, 8545, 5001, 5060, 5070, 5071, 5090, 5097, 5499]

const usage =
  "Usage: run.mts [shared|ordinary|expiry|canary] [--lanes <1-32>]; E2E_SUITES adds ordinary suites to canary"

function readSuites(mode: RunMode, env: NodeJS.ProcessEnv) {
  const ids = (env.E2E_SUITES ?? "").split(/[\s,]+/).filter(Boolean)
  if (ids.length > 0 && mode !== "canary")
    throw new Error(`E2E_SUITES applies to canary mode, not ${mode}`)
  for (const id of ids)
    if (findSuite(id)?.phase !== "ordinary")
      throw new Error(`E2E_SUITES names no ordinary suite: ${id}`)
  return ids
}

function readLanes(args: string[], env: NodeJS.ProcessEnv) {
  const option = args.find((value) => value.startsWith("--lanes="))
  const index = args.indexOf("--lanes")
  if (index >= 0 && !args[index + 1]) throw new Error(usage)
  const raw = option?.slice("--lanes=".length) ?? (index >= 0 ? args[index + 1] : undefined)
  const lanes = Number(raw ?? env.E2E_LANES ?? 4)
  if (!Number.isInteger(lanes) || lanes < 1 || lanes > 32) throw new Error(usage)
  return lanes
}

export function loadRunConfig(args: string[], env: NodeJS.ProcessEnv): RunConfig {
  const positional = args.filter((value, index) => {
    if (value.startsWith("--lanes=")) return false
    if (value === "--lanes" || args[index - 1] === "--lanes") return false
    return true
  })
  if (positional.length > 1) throw new Error(usage)

  const mode = (positional[0] ?? env.E2E_MODE ?? "shared") as RunMode
  if (!["shared", "ordinary", "expiry", "canary"].includes(mode)) throw new Error(usage)

  const root = resolve(fileURLToPath(new URL("../../../..", import.meta.url)))
  const runKey = env.E2E_RUN_KEY ?? `local-${randomUUID()}`
  const resultsDir = resolve(env.E2E_RESULTS_DIR ?? "/tmp/obsidion-shared-e2e", runKey)
  const coordinatorPort = Number(env.E2E_COORDINATOR_PORT ?? 5099)
  if (!Number.isInteger(coordinatorPort) || coordinatorPort < 1 || coordinatorPort > 65_535)
    throw new Error("E2E_COORDINATOR_PORT must be a valid TCP port")
  const coordinatorUrl = new URL(`http://127.0.0.1:${coordinatorPort}/`)

  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    CI: "true",
    VITE_PROVER_ENABLED: "false",
    E2E_MODE: mode,
    E2E_RUN_KEY: runKey,
    E2E_RUN_DIR: resultsDir,
    E2E_COORDINATOR_URL: coordinatorUrl.href,
    E2E_COORDINATOR_PORT: String(coordinatorPort),
  }
  delete childEnv.E2E_CONTROL_KEY

  return {
    root,
    mode,
    suites: readSuites(mode, env),
    lanes: readLanes(args, env),
    runKey,
    resultsDir,
    coordinatorUrl,
    coordinatorPort,
    controlKey: randomUUID(),
    childEnv,
  }
}
