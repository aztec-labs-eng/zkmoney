import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { expectedSuites, suiteSeconds, type Suite } from "../manifest.js"
import type { RunConfig } from "./config.js"
import { timeouts } from "./config.js"
import type { CoordinatorControlClient } from "./control-client.js"
import type { ProcessManager } from "./processes.js"
import { SQLITE_FLAKE_PIN, sqliteFlakePinned, sqliteSignInFlake } from "./knownFlakes.js"

export type SuiteResult = {
  id: string
  phase: string
  lane?: number
  /** `tolerated`: failed only on a known upstream fault, see knownFlakes.ts. */
  status: "passed" | "failed" | "tolerated" | "missing"
  started?: number
  finished?: number
  error?: string
}

function suiteCommand(suite: Suite, report: string) {
  if (suite.runner === "playwright")
    return ["--dir", "packages/web-wallet", "test:e2e", suite.path, "--project=wallet", "--no-deps"]
  return [
    "--dir",
    "packages/sdk",
    "test:paylink-relayer",
    suite.path,
    "--retry=0",
    "--reporter=verbose",
    "--reporter=json",
    `--outputFile=${report}/vitest.json`,
  ]
}

/** Longest suite first, so the long pole does not start last. */
export function longestFirst(suites: Suite[], seconds: Record<string, number>): Suite[] {
  // An unmeasured suite sorts first: its duration is unknown, and starting it late is the worse bet.
  const weight = (suite: Suite) => seconds[suite.id] ?? Number.MAX_SAFE_INTEGER
  return [...suites].sort((a, b) => weight(b) - weight(a))
}

function readLog(path: string) {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return ""
  }
}

export class SuiteRunner {
  readonly results: SuiteResult[] = []

  constructor(
    private config: RunConfig,
    private processes: ProcessManager,
    private coordinator: CoordinatorControlClient,
    private signal: AbortSignal,
  ) {}

  private async run(suite: Suite, lane?: number) {
    const started = Date.now()
    const report = resolve(this.config.resultsDir, suite.id)
    mkdirSync(report, { recursive: true })
    console.log(`START ${suite.id} (${suite.phase}${lane === undefined ? "" : `, lane ${lane}`})`)
    let error: unknown
    let suiteFailed = false
    try {
      this.signal.throwIfAborted()
      const fixture = await this.coordinator.activate(suite.id)
      await this.processes
        .runLive(
          suite.id,
          suiteCommand(suite, report),
          {
            E2E_SUITE_ID: suite.id,
            E2E_L1_PRIVATE_KEY: fixture.privateKey,
            E2E_L1_RECIPIENT: fixture.recipient,
            E2E_PXE_DIRECTORY: resolve(this.config.resultsDir, "state", suite.id, "pxe"),
            E2E_REPORT_DIR: report,
          },
          timeouts.suite,
        )
        .catch((cause) => {
          suiteFailed = true
          throw cause
        })
    } catch (cause) {
      error = cause
    } finally {
      try {
        if (!this.signal.aborted) await this.coordinator.deactivate(suite.id)
      } catch (cause) {
        suiteFailed = false
        error ??= cause
      }
    }

    const tolerated =
      suiteFailed &&
      !this.signal.aborted &&
      suite.runner === "playwright" &&
      sqliteFlakePinned(this.config.root) &&
      sqliteSignInFlake(readLog(resolve(this.config.resultsDir, `${suite.id}.log`)))
    const result: SuiteResult = {
      id: suite.id,
      phase: suite.phase,
      lane,
      status: tolerated ? "tolerated" : error ? "failed" : "passed",
      started,
      finished: Date.now(),
      ...(error ? { error: String(error) } : {}),
    }
    this.results.push(result)
    writeFileSync(resolve(report, "result.json"), JSON.stringify(result, null, 2))
    if (tolerated)
      console.log(
        `::warning title=Known SQLite flake::${suite.id} failed sign-in after SQLITE_CORRUPT or SQLITE_CANTOPEN. Tolerated until @aztec-labs moves past ${SQLITE_FLAKE_PIN}.`,
      )
    console.log(
      `${tolerated ? "TOLERATED" : error ? "FAIL" : "PASS"} ${suite.id} (${Math.round(
        (Date.now() - started) / 1000,
      )}s)${error ? `: ${error}` : ""}`,
    )
    return result
  }

  async runOrdinary() {
    const queue = longestFirst(
      expectedSuites(this.config.mode).filter((suite) => suite.phase === "ordinary"),
      suiteSeconds,
    )
    if (queue.length === 0) {
      console.log(`SKIP ordinary phase (${this.config.mode} mode)`)
      return true
    }
    const lanes = Math.min(this.config.lanes, queue.length)
    console.log(`START ordinary phase (${queue.length} suites, ${lanes} lanes)`)
    let next = 0
    let failed = false
    const takeNext = () => queue[next++]
    const runLane = async (lane: number) => {
      for (let suite = takeNext(); suite; suite = takeNext()) {
        this.signal.throwIfAborted()
        if ((await this.run(suite, lane)).status === "failed") failed = true
      }
    }
    await Promise.all(Array.from({ length: lanes }, (_, index) => runLane(index + 1)))
    this.signal.throwIfAborted()
    console.log(`${failed ? "FAIL" : "PASS"} ordinary phase`)
    return !failed
  }

  async runExpiry() {
    const suites = expectedSuites(this.config.mode)
      .filter((suite) => suite.phase === "expiry")
      .sort((a, b) => a.order! - b.order!)
    if (suites.length === 0) {
      console.log(`SKIP expiry phase (${this.config.mode} mode)`)
      return true
    }
    console.log(`START expiry phase (${suites.length} ordered suites)`)
    let failed = false
    for (const suite of suites) {
      if ((await this.run(suite)).status === "failed") failed = true
    }
    this.signal.throwIfAborted()
    console.log(`${failed ? "FAIL" : "PASS"} expiry phase`)
    return !failed
  }

  failedSuites() {
    return this.results.filter((result) => result.status === "failed").map((result) => result.id)
  }
}
