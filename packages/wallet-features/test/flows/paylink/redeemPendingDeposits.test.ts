/**
 * Funding deposits the e2e helper parks are redeemed before a link is made. One that doesn't redeem
 * stays parked for the next create, and the create stops; one an earlier create already redeemed
 * is done with.
 */
import { WalletError } from "@obsidion/core/errors"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { redeemPendingDeposits } from "../../../src/flows/paylink/sponsoredPaylink"

const parked = (leafIndex: string) => ({
  leafIndex,
  amount: "5",
  recipient: `0x${"01".repeat(32)}`,
  messageSecret: `0x${"02".repeat(32)}`,
})
const claimSweptDeposit = vi.fn()
const deps = { tokenService: { claimSweptDeposit } } as never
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
  beforeEach(() => {
    claimSweptDeposit.mockReset()
    saved = undefined
  })

  it("keeps a deposit that doesn't redeem parked, and stops the create", async () => {
    const down = new Error("node down")
    claimSweptDeposit.mockRejectedValueOnce(down).mockResolvedValueOnce(undefined)
    const redeem = redeemPendingDeposits(session([parked("1"), parked("2")]), deps)
    await expect(redeem).rejects.toMatchObject({ code: "paylink.depositUnredeemed", cause: down })
    await expect(redeem).rejects.toBeInstanceOf(WalletError)
    expect(saved).toEqual([parked("1")])
  })

  it("drops a deposit an earlier create already redeemed", async () => {
    claimSweptDeposit.mockRejectedValueOnce(new Error("note already stored"))
    await redeemPendingDeposits(session([parked("1")]), deps)
    expect(saved).toEqual([])
  })
})
