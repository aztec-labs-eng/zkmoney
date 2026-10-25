import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import type { RunConfig } from "./config.js"
import type { CoordinatorHealth } from "./control-client.js"
import { expectedSuites } from "../manifest.js"
import type { SuiteResult } from "./suites.js"

export type StageStatus = "pending" | "passed" | "failed"
export type RunStages = {
  setup: StageStatus
  preflight: StageStatus
  health: StageStatus
  cleanup: StageStatus
}

export type RunState = {
  started: number
  stages: RunStages
  results: SuiteResult[]
  lastHealth?: CoordinatorHealth
  error?: unknown
}

export function createRunState(): RunState {
  return {
    started: Date.now(),
    stages: { setup: "pending", preflight: "pending", health: "pending", cleanup: "pending" },
    results: [],
  }
}

export function writeReport(config: RunConfig, state: RunState) {
  mkdirSync(config.resultsDir, { recursive: true })
  rmSync(resolve(config.resultsDir, "state"), { recursive: true, force: true })
  const recorded = new Map(state.results.map((result) => [result.id, result]))
  const suites: SuiteResult[] = expectedSuites(config.mode, config.suites).map(
    (suite) => recorded.get(suite.id) ?? { id: suite.id, phase: suite.phase, status: "missing" },
  )
  const finished = Date.now()
  const passed =
    !state.error &&
    suites.every((result) => result.status === "passed" || result.status === "tolerated") &&
    Object.values(state.stages).every((status) => status === "passed")
  const summary = {
    runKey: config.runKey,
    mode: config.mode,
    lanes: config.lanes,
    commit: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: config.root,
      encoding: "utf8",
    }).trim(),
    started: state.started,
    finished,
    elapsedSeconds: (finished - state.started) / 1000,
    status: passed ? "passed" : "failed",
    error: state.error ? String(state.error) : undefined,
    stages: state.stages,
    lastHealth: state.lastHealth,
    suites,
  }
  writeFileSync(resolve(config.resultsDir, "summary.json"), JSON.stringify(summary, null, 2))

  const table = `| Suite | Phase | Lane | Result | Seconds |\n| --- | --- | --- | --- | --- |\n${suites
    .map((result) => {
      const seconds =
        result.started && result.finished
          ? Math.round((result.finished - result.started) / 1000)
          : ""
      return `| ${result.id} | ${result.phase} | ${result.lane ?? ""} | ${
        result.status
      } | ${seconds} |`
    })
    .join("\n")}\n`
  const stageTable = `| Stage | Result |\n| --- | --- |\n${Object.entries(state.stages)
    .map(([stage, status]) => `| ${stage} | ${status} |`)
    .join("\n")}\n`
  const headline = `Shared E2E (${config.mode}, ${config.lanes} lanes): ${
    summary.status
  } in ${Math.round(summary.elapsedSeconds)}s.`
  const markdown = `${headline}\n\n${stageTable}\n${table}`
  writeFileSync(resolve(config.resultsDir, "summary.md"), markdown)
  console.log(`\n${markdown}`)
  return passed
}
