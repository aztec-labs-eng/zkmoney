import { beforeAll, describe, expect, it, vi } from "vitest"
import { sourceSipaSources } from "../../../../src/features/migration/sourceSipaSources"
import { seedBootConfig } from "../../../support/seedBootConfig"

type Reads = NonNullable<Parameters<typeof sourceSipaSources>[1]>

const sender = "0x" + "12".repeat(32)
const masterSecret = { toString: () => "0x07" }

beforeAll(seedBootConfig)

function fakeReads() {
  return {
    deploymentScanRange: vi.fn<Reads["deploymentScanRange"]>(async () => ({
      fromBlock: 1n,
      toBlock: 42n,
    })),
    fetchHistoricalSipaResolverOperators: vi.fn<Reads["fetchHistoricalSipaResolverOperators"]>(
      async () => [{ l2Address: sender }, { l2Address: "rotated" }] as never,
    ),
  }
}

describe("sourceSipaSources", () => {
  it.each([
    { forwardingTable: "table", expectedTarget: "table" },
    { forwardingTable: undefined, expectedTarget: "0xabc" },
  ])(
    "passes historical senders with resolver target $expectedTarget",
    async ({ forwardingTable, expectedTarget }) => {
      const reads = fakeReads()
      const sipaSources = vi.fn(async () => [])
      const tuple = {
        portal: "0xabc",
        accountMetadataRegistry: "registry",
        depositSIPAImplementation: "0xdef",
        forwardingTable,
      } as never
      const publicClient = {} as never
      await sourceSipaSources(
        {
          chain: { kind: "generation", session: { address: "account", sipaSources } as never },
          tuple,
          publicClient,
          masterSecret,
          scanHead: 42n,
        },
        reads,
      )
      expect(sipaSources).toHaveBeenCalledWith(
        expect.objectContaining({ resolverL2Addresses: [sender, "rotated"] }),
      )
      expect(reads.fetchHistoricalSipaResolverOperators).toHaveBeenCalledWith(
        publicClient,
        "registry",
        { fromBlock: 1n, toBlock: 42n },
        expect.objectContaining({ forwardingTable: expectedTarget }),
      )
    },
  )

  it("finds no SIPAs on a deployment without SIPA implementations", async () => {
    const reads = fakeReads()
    const sipaSources = vi.fn(async () => [])
    await expect(
      sourceSipaSources(
        {
          chain: { kind: "generation", session: { address: "account", sipaSources } as never },
          tuple: { portal: "0xabc", accountMetadataRegistry: "registry" } as never,
          publicClient: {} as never,
          masterSecret,
          scanHead: 42n,
        },
        reads,
      ),
    ).resolves.toEqual([])
    expect(reads.fetchHistoricalSipaResolverOperators).not.toHaveBeenCalled()
    expect(sipaSources).not.toHaveBeenCalled()
  })
})
