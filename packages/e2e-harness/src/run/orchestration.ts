import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { healthFailuresBeforeAbort, timeouts, type RunConfig } from "./config.js"
import { CoordinatorControlClient } from "./control-client.js"
import {
  runPreflight,
  setupStack,
  startSharedServices,
  verifySharedServices,
} from "./environment.js"
import { ProcessManager, runSandboxCleanup, type ManagedProcess } from "./processes.js"
import { createRunState, writeReport, type RunState, type RunStages } from "./report.js"
import { SuiteRunner } from "./suites.js"

async function runStage(state: RunState, stage: keyof RunStages, work: () => Promise<void>) {
  const started = Date.now()
  console.log(`START ${stage}`)
  try {
    await work()
    state.stages[stage] = "passed"
    console.log(`PASS ${stage} (${Math.round((Date.now() - started) / 1000)}s)`)
  } catch (error) {
    state.stages[stage] = "failed"
    console.error(`FAIL ${stage} (${Math.round((Date.now() - started) / 1000)}s): ${error}`)
    throw error
  }
}

function failIfServiceStops(
  service: ManagedProcess,
  abort: AbortController,
  isShuttingDown: () => boolean,
) {
  service.done.then(
    (code) => {
      if (!isShuttingDown())
        abort.abort(new Error(`${service.label} exited unexpectedly with status ${code}`))
    },
    (error) => {
      if (!isShuttingDown()) abort.abort(error)
    },
  )
}

export async function runSharedE2E(config: RunConfig) {
  mkdirSync(config.resultsDir, { recursive: true, mode: 0o700 })
  console.log(`Shared E2E: ${config.mode}, ${config.lanes} lanes; reports: ${config.resultsDir}`)
  // inherit, not pipe: a manifest rejection has to reach the log as its message, not as a Buffer
  // hanging off an execFileSync error nobody prints.
  execFileSync(process.execPath, ["packages/e2e-harness/src/suites.mjs"], {
    cwd: config.root,
    stdio: "inherit",
  })

  const state = createRunState()
  const abort = new AbortController()
  const processes = new ProcessManager(config, abort.signal)
  const coordinator = new CoordinatorControlClient(config, abort.signal)
  const suites = new SuiteRunner(config, processes, coordinator, abort.signal)
  let ownsStack = false
  let shuttingDown = false
  let healthTimer: NodeJS.Timeout | undefined
  const deadline = setTimeout(
    () => abort.abort(new Error("Shared E2E run deadline reached")),
    timeouts.run,
  )
  const onSignal = (signal: NodeJS.Signals) => abort.abort(new Error(signal))
  process.on("SIGTERM", onSignal)
  process.on("SIGINT", onSignal)

  try {
    await runStage(state, "setup", async () => {
      await setupStack(config, processes, abort.signal, () => {
        ownsStack = true
      })
    })

    const services = startSharedServices(config, processes)
    failIfServiceStops(services.coordinator, abort, () => shuttingDown)
    failIfServiceStops(services.preview, abort, () => shuttingDown)

    await runStage(state, "preflight", () =>
      runPreflight(config, processes, coordinator, services, abort.signal),
    )

    // A probe reaches four networked services and forks pgrep, so it has several ways to fail that
    // do not mean the stack is dead. Only a run of failures tears the run down; a genuinely dead
    // stack still trips this long before any suite reaches its own timeout.
    let checking = false
    let failures = 0
    healthTimer = setInterval(async () => {
      if (checking || abort.signal.aborted) return
      checking = true
      try {
        await coordinator.health()
        failures = 0
      } catch (error) {
        if (++failures >= healthFailuresBeforeAbort) abort.abort(error)
        else
          console.warn(
            `Stack health probe failed (${failures}/${healthFailuresBeforeAbort}): ${error}`,
          )
      } finally {
        checking = false
      }
    }, 15_000)

    const ordinaryPassed = await suites.runOrdinary()
    if (ordinaryPassed) await suites.runExpiry()
    else console.error("SKIP expiry phase: an ordinary suite failed")
    await runStage(state, "health", async () => {
      state.lastHealth = await verifySharedServices(coordinator)
    })

    const failed = suites.failedSuites()
    if (failed.length) throw new Error(`Failed suites: ${failed.join(", ")}`)
  } catch (error) {
    state.error = error
    console.error(error)
  } finally {
    clearTimeout(deadline)
    clearInterval(healthTimer)
    shuttingDown = true
    await processes.stopAll()
    const cleanupStarted = Date.now()
    console.log("START cleanup")
    try {
      if (ownsStack && (await runSandboxCleanup(config, timeouts.cleanup)) !== 0)
        throw new Error("Sandbox cleanup failed")
      state.stages.cleanup = "passed"
      console.log(`PASS cleanup (${Math.round((Date.now() - cleanupStarted) / 1000)}s)`)
    } catch (error) {
      state.stages.cleanup = "failed"
      state.error ??= error
      console.error(`FAIL cleanup (${Math.round((Date.now() - cleanupStarted) / 1000)}s): ${error}`)
    }
    process.off("SIGTERM", onSignal)
    process.off("SIGINT", onSignal)
    state.results = suites.results
    state.lastHealth ??= coordinator.lastHealth
  }

  return writeReport(config, state) ? 0 : 1
}
