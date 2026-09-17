import manifest from "./suites.json" with { type: "json" }
import { CANARY_SUITES } from "./coordinator.js"

/**
 * The shared run's verdict, rebuilt from what each step left in the run directory. Every expected
 * suite result, every step record and the teardown outcome must be a pass; anything absent counts
 * as failed, so a step that died before writing cannot pass the gate.
 */
export type Mode = "shared" | "canary"
export const MODES: Mode[] = ["shared", "canary"]

/** Steps that write their own record under `steps/`, by record name. */
export const STEP_RECORDS = ["lane-1", "lane-2", "lane-3", "lane-4", "expiry", "health"]

export type SuiteResult = {
  id: string
  phase: string
  lane?: number
  status: string
  started?: number
  finished?: number
  error?: string
}
export type StepRecord = { name: string; status: string; finished?: number; error?: string }

export function expectedSuites(mode: Mode) {
  return manifest.filter((s) =>
    mode === "canary"
      ? s.phase === "ordinary" && CANARY_SUITES.includes(s.id)
      : s.phase === "ordinary" || s.phase === "expiry",
  )
}

/**
 * `read` returns the parsed JSON at a run-directory path (`<suite>/result.json`,
 * `steps/<name>.json`) or undefined; `cleanup` is the teardown step's outcome (`success` passes).
 */
export function summarize(
  mode: Mode,
  read: (file: string) => SuiteResult | StepRecord | undefined,
  cleanup: string | undefined,
) {
  const suites = expectedSuites(mode).map(
    (s) =>
      (read(`${s.id}/result.json`) as SuiteResult | undefined) ?? {
        id: s.id,
        phase: s.phase,
        status: "missing",
      },
  )
  const steps: StepRecord[] = [
    ...STEP_RECORDS.map(
      (name) =>
        (read(`steps/${name}.json`) as StepRecord | undefined) ?? { name, status: "missing" },
    ),
    cleanup === "success"
      ? { name: "cleanup", status: "passed" }
      : {
          name: "cleanup",
          status: "failed",
          error: `sandbox:down outcome: ${cleanup ?? "unknown"}`,
        },
  ]
  const failed = [...suites, ...steps]
    .filter((r) => r.status !== "passed")
    .map((r) => `${"id" in r ? r.id : r.name} (${r.status}${r.error ? `: ${r.error}` : ""})`)
  return { status: failed.length ? "failed" : "passed", suites, steps, failed }
}
