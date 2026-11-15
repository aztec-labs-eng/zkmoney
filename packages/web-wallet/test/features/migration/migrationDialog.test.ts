// @vitest-environment node
import { describe, expect, it } from "vitest"
import { upgradeRunUnfinished } from "../../../src/features/migration/migrationDialog"

describe("upgradeRunUnfinished", () => {
  it("is true while a run goes, waits for the user, or holds the upgrade lock", () => {
    expect(upgradeRunUnfinished("running", "released")).toBe(true)
    expect(upgradeRunUnfinished("stopped", "pending")).toBe(true)
    expect(upgradeRunUnfinished("none", "held")).toBe(true)
  })

  it("is false once the run finished, or when there is none", () => {
    expect(upgradeRunUnfinished("none", "released")).toBe(false)
    expect(upgradeRunUnfinished("offered", "pending")).toBe(false)
    expect(upgradeRunUnfinished("finishing", "released")).toBe(false)
  })
})
