// @vitest-environment node
/**
 * What an investing asset's deposit sheet reports: the address it shows, once, and the first funds
 * it sees there. The address source hands out a pool address at once, and the rail's records are a
 * store the case writes.
 */
import { describe, expect, it, vi } from "vitest"
import { memoryStore, type SipaDeposit, type SpotAsset } from "@obsidion/front-core/headless"
import { openInvestDepositFlow } from "../../../src/flows/deposit/investDepositFlow"

const ADDRESS = "0x00000000000000000000000000000000000000c1"
const WETH = "0x00000000000000000000000000000000000000c0"
const ASSET = {
  id: "eth",
  held: { portal: "0x00000000000000000000000000000000000000e7", underlying: WETH },
} as Pick<SpotAsset, "id" | "held">

function open() {
  const event = vi.fn()
  const records = memoryStore<{ records: Pick<SipaDeposit, "sipaAddress" | "heldBalances">[] }>({
    records: [],
  })
  const flow = openInvestDepositFlow(
    {
      identity: memoryStore({ value: { handle: "alice", address: `0x${"a1".repeat(32)}` } }),
      registrations: { view: memoryStore({ records: [], loaded: true, failed: false }) },
      sipaAddresses: {
        depositAddress: async () => ({ address: ADDRESS, name: "alice", source: "pool" }),
      },
      sipaDeposits: { view: records.readonly },
      page: {
        platform: {
          telemetry: { event },
          errors: { report: vi.fn(), message: String },
          now: () => 0,
        },
      },
    } as unknown as Parameters<typeof openInvestDepositFlow>[0],
    ASSET,
    [WETH],
  )
  flow.start(new AbortController().signal)
  /** The address now holds `wei` of wrapped ether. */
  const hold = (wei: bigint) =>
    records.set({
      records: [{ sipaAddress: ADDRESS, heldBalances: { [WETH]: wei.toString() } }],
    })
  const reports = () =>
    event.mock.calls.filter(([name]) => ["deposit_address_shown", "deposit_funded"].includes(name))
  return { flow, hold, reports }
}

describe("openInvestDepositFlow", () => {
  it("reports the address it shows once, and the first funds it sees there once, under the asset", async () => {
    const { flow, hold, reports } = open()
    await vi.waitFor(() => expect(flow.handOut.state.get().address).toBeDefined())
    expect(reports()).toEqual([["deposit_address_shown", { address_source: "pool", asset: "eth" }]])

    hold(1n)
    hold(2n)

    expect(reports()).toEqual([
      ["deposit_address_shown", { address_source: "pool", asset: "eth" }],
      ["deposit_funded", { funding: "external", asset: "eth" }],
    ])
  })
})
