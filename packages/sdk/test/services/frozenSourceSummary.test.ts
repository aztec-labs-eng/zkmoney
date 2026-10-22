import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"

vi.mock("@oxide/l1-contracts", () => ({
  OxidePortalContract: class {
    isFrozen = async () => true
    getRollupVersion = async () => 1n
  },
}))
vi.mock("@oxide/oxide-client/frozen_notes.js", () => ({
  getRefundableFrozenNotes: async () => [],
}))
vi.mock("../../src/services/TokenService.js", () => ({
  TokenService: { create: async () => ({ getTokenContract: async () => ({}) }) },
}))

const { frozenSourceSummary } = await import("../../src/services/FrozenRefundMigrationRuntime.js")

describe("frozenSourceSummary", () => {
  it("never reads a failed payment link read as no links", async () => {
    const summary = frozenSourceSummary({
      client: {},
      wallet: {
        node: { getBlockNumber: async () => 10 },
        pxe: {
          sync: async () => {},
          getSyncedBlockHeader: async () => ({
            globalVariables: { blockNumber: 10, version: new Fr(1n) },
          }),
        },
      } as never,
      account: {
        getAddress: () => ({}),
        makeSpendMetadataResolver: async () => vi.fn(),
      } as never,
      tuple: { portal: "0x" + "01".repeat(20), l2Token: "0x" + "02".repeat(32) } as never,
      depositDescriptors: async () => [],
      escrows: async () => {
        throw new Error("transfer scan failed")
      },
    })
    await expect(summary).rejects.toThrow("transfer scan failed")
  })
})
