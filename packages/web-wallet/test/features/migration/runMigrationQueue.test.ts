import { describe, expect, it } from "vitest"
import { upgradeApprovals } from "../../../src/features/migration/runMigrationQueue"

describe("an upgrade's approvals", () => {
  it("counts every run's approvals as one, quoted for a run that has asked none", () => {
    expect(
      upgradeApprovals([
        { record: { approvals: { approved: 1, total: 1 } } as never },
        { record: { approvals: { approved: 0, total: 2 } } as never },
        { summary: { fees: "0", approvals: 3 } },
      ]),
    ).toEqual({ approved: 1, total: 6 })
  })

  it("counts a saved run's quote until it asks", () => {
    expect(
      upgradeApprovals([{ record: { summary: { fees: "0", approvals: 2 } } as never }]),
    ).toEqual({ approved: 0, total: 2 })
  })

  it("has no count for an upgrade that asks nothing", () => {
    expect(upgradeApprovals([{ summary: { fees: "0", approvals: 0 } }, {}])).toBeUndefined()
  })
})
