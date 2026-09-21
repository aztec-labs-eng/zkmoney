import { readFileSync } from "node:fs"

/**
 * The typed view of the package-root `suites.json`. `suites.mjs` holds the validator, because the CI
 * matrix step loads it with plain node before any install; every TypeScript reader goes through
 * here so the shape is declared once.
 */
export type SuitePhase = "ordinary" | "expiry" | "isolated" | "preflight" | "external"

export type Suite = {
  id: string
  runner: "playwright" | "vitest"
  path: string
  phase: SuitePhase
  canary?: boolean
  order?: number
}

export type RunMode = "shared" | "canary"

export const manifest: Suite[] = JSON.parse(
  readFileSync(new URL("../suites.json", import.meta.url), "utf8"),
)

/** The suites a mode is expected to produce a result for; anything missing fails the run. */
export function expectedSuites(mode: RunMode): Suite[] {
  return manifest.filter((suite) =>
    mode === "canary"
      ? suite.phase === "ordinary" && suite.canary
      : suite.phase === "ordinary" || suite.phase === "expiry",
  )
}

export function findSuite(id: string): Suite | undefined {
  return manifest.find((suite) => suite.id === id)
}
