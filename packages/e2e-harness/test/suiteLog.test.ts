import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { test } from "node:test"
import type { RunConfig } from "../src/run/config.ts"
import type { Suite } from "../src/manifest.ts"
import { suiteLog } from "../src/run/suites.ts"

const suite = { id: "onboarding-claim" } as Suite

test("under ci3 the SQLite check reads the last attempt's raw log", () => {
  const dir = mkdtempSync(resolve(tmpdir(), "suite-log-"))
  try {
    for (const attempt of [1, 2, 10])
      mkdirSync(resolve(dir, `units/e2e-onboarding-claim/attempt-${attempt}`), { recursive: true })
    const config = {
      resultsDir: "/results",
      childEnv: { CI_FLAKE_DIR: dir },
    } as unknown as RunConfig
    assert.equal(
      suiteLog(config, suite),
      resolve(dir, "units/e2e-onboarding-claim/attempt-10/output.log"),
    )
    const plain = { resultsDir: "/results", childEnv: {} } as unknown as RunConfig
    assert.equal(suiteLog(plain, suite), "/results/onboarding-claim.log")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
