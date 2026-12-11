/**
 * Funding deposits the e2e helper parks are redeemed before a link is made. One that doesn't redeem
 * stays parked for the next create, and the console says why; one an earlier create already
 * redeemed is done with.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { redeemPendingDeposits } from "../../../src/flows/paylink/sponsoredPaylink"

const parked = (leafIndex: string) => ({
  leafIndex,
  amount: "5",
  recipient: `0x${"01".repeat(32)}`,
  messageSecret: `0x${"02".repeat(32)}`,
})
const simulate = vi.fn()
const deps = {
  tokenService: {
    getTokenContract: async () => ({ methods: { store_deposit: () => ({ simulate }) } }),
  },
  account: { getAddress: () => ({}) },
} as never
let saved: unknown
const session = (deposits: unknown[]) =>
  ({
    device: { get: () => ({ pendingDeposits: JSON.stringify(deposits) }) },
    database: {
      write: async (fn: (w: { put(key: string, value: string): void }) => Promise<void>) =>
        fn({ put: (_key, value) => void (saved = JSON.parse(value)) }),
    },
  } as never)

describe("redeemPendingDeposits", () => {
  let warn: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    simulate.mockReset()
    saved = undefined
    warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => warn.mockRestore())

  it("keeps a deposit that doesn't redeem parked, and logs it", async () => {
    const down = new Error("node down")
    simulate.mockRejectedValueOnce(down).mockResolvedValueOnce(undefined)
    await redeemPendingDeposits(session([parked("1"), parked("2")]), deps)
    expect(saved).toEqual([parked("1")])
    expect(warn).toHaveBeenCalledWith("[paylink.depositUnredeemed]", down)
  })

  it("drops a deposit an earlier create already redeemed, and logs nothing", async () => {
    simulate.mockRejectedValueOnce(new Error("note already stored"))
    await redeemPendingDeposits(session([parked("1")]), deps)
    expect(saved).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })
})
