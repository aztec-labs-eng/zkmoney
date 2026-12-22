import { readFileSync } from "node:fs"

export type SuitePhase = "ordinary" | "expiry" | "isolated" | "preflight"

export type Suite = {
  id: string
  runner: "playwright" | "vitest"
  path: string
  phase: SuitePhase
  canary?: boolean
  order?: number
}

export type RunMode = "shared" | "ordinary" | "expiry" | "canary"

export const manifest: Suite[] = JSON.parse(
  readFileSync(new URL("../suites.json", import.meta.url), "utf8"),
)

export const suiteSeconds: Record<string, number> = JSON.parse(
  readFileSync(new URL("../durations.json", import.meta.url), "utf8"),
)

export function expectedSuites(mode: RunMode): Suite[] {
  return manifest.filter((suite) => {
    if (mode === "canary") return suite.phase === "ordinary" && suite.canary
    if (mode === "ordinary" || mode === "expiry") return suite.phase === mode
    return suite.phase === "ordinary" || suite.phase === "expiry"
  })
}

export function findSuite(id: string): Suite | undefined {
  return manifest.find((suite) => suite.id === id)
}
