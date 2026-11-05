import { describe, expect, it } from "vitest"
import { resolverSearchDays } from "../../../../src/features/deposit/recovery/previousVersionSipa"

describe("resolverSearchDays", () => {
  it("searches from the funding day back to the deployment's first day", () => {
    expect(resolverSearchDays(103, 100)).toEqual([103, 102, 101, 100])
  })

  it("searches nothing when the funding predates the deployment", () => {
    expect(resolverSearchDays(99, 100)).toEqual([])
  })
})
