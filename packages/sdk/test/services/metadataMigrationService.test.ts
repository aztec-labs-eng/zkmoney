import { describe, expect, it, vi } from "vitest"

const chain = vi.hoisted(() => ({ recordCurrent: false }))
vi.mock("../../src/services/metadataMigration.js", async (original) => ({
  ...(await original<typeof import("../../src/services/metadataMigration.js")>()),
  readMetadataUpdateFee: async () => 5n,
  readOrdinaryDepositFee: async () => 2n,
  readMetadataDestinationState: async () => (chain.recordCurrent ? "0xcurrent" : "0xstale"),
}))
vi.mock("@oxide/l1-contracts", async (original) => ({
  ...(await original<typeof import("@oxide/l1-contracts")>()),
  userRecordStateHash: () => "0xcurrent",
}))
vi.mock("../../src/services/claimSponsor.js", () => ({
  claimFpcSubscriptionUses: async () => 1,
  hasClaimFpcSubscription: async () => true,
}))

import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../src/services/MetadataMigrationService.js"

function service(state: "live" | "frozen", recordCurrent: boolean) {
  chain.recordCurrent = recordCurrent
  const movable = vi.fn(async (_minimumNetAmount: bigint) => true)
  const source = { state: async () => state, movable } as unknown as MetadataMigrationSource
  return { service: new MetadataMigrationService({ source, registered: {} } as never), movable }
}

// Metadata fee 5, ordinary deposit fee 2, and recurring sponsorship already active.
describe("the first batch a source must fund", () => {
  it("holds a live source to the metadata fee, even once the destination record is current", async () => {
    for (const current of [false, true]) {
      const f = service("live", current)
      await f.service.movable()
      expect(f.movable).toHaveBeenCalledWith(6n)
    }
  })

  it("holds a frozen source to the ordinary fee only once the destination record is current", async () => {
    let f = service("frozen", false)
    await f.service.movable()
    expect(f.movable).toHaveBeenCalledWith(6n)
    f = service("frozen", true)
    await f.service.movable()
    expect(f.movable).toHaveBeenCalledWith(3n)
  })
})
