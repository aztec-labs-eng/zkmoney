/** Which slot the next derivation of one of the account's own addresses uses. */
import { describe, expect, it } from "vitest"
import type { SipaDeposit } from "@obsidion/front-core"
import { nextSipaSlot } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"

const MAX_NONCE = 1_000_000
const nonceOf = (slot: number) => MAX_NONCE - 1 - slot
const USER = "0x0a"

const record = (over: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: "0x00000000000000000000000000000000000000c1",
    recipientL2Address: USER,
    phase: "resolved",
    amount: "0",
    ...over,
  } as SipaDeposit)

describe("nextSipaSlot", () => {
  it("takes the slot past the highest one this account recorded today, or the chain floor", () => {
    const records = [
      record({ slot: { day: 5, nonce: nonceOf(2) } }),
      record({ slot: { day: 5, nonce: nonceOf(0) } }),
      record({ slot: { day: 4, nonce: nonceOf(9) } }),
      record({ recipientL2Address: "0x0b", slot: { day: 5, nonce: nonceOf(7) } }),
    ]
    expect(nextSipaSlot(records, USER, 5, 0)).toBe(3)
    expect(nextSipaSlot(records, USER, 5, 6)).toBe(6)
    expect(nextSipaSlot(records, USER, 6, 0)).toBe(0)
  })
})
