/**
 * The freshness signals behind the fund-a-new-wallet warnings. Both are advisory, so what is
 * pinned here is that neither claims more than it knows: an unparsable address, a silent RPC or a
 * history this device never saw must all read as "no warning", never as "definitely fresh".
 */
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { hasWithdrawnTo, holdsEth } from "../src/features/withdraw/recipientFreshness"

const USED = "0x1111111111111111111111111111111111111111" as Address
const FRESH = "0x2222222222222222222222222222222222222222" as Address

const withdrawal = (recipient: Address): WithdrawalRecord =>
  ({ localId: `wdraw_${recipient}`, recipient } as WithdrawalRecord)

describe("hasWithdrawnTo", () => {
  it("recognises an address this browser already withdrew to", () => {
    expect(hasWithdrawnTo([withdrawal(USED)], USED)).toBe(true)
  })

  it("does not warn about an address with no local history", () => {
    expect(hasWithdrawnTo([withdrawal(USED)], FRESH)).toBe(false)
    expect(hasWithdrawnTo([], FRESH)).toBe(false)
  })

  it("matches however either side is cased", () => {
    // Records keep checksummed addresses; what the user pastes is whatever they pasted.
    expect(hasWithdrawnTo([withdrawal(USED.toUpperCase() as Address)], USED)).toBe(true)
    expect(hasWithdrawnTo([withdrawal(USED)], USED.toUpperCase())).toBe(true)
  })

  it("stays quiet on anything that is not an address yet", () => {
    // Mid-paste input must not flash a warning, and must never throw.
    for (const partial of ["", "0x", "0x111", "not-an-address", USED.slice(0, -1)]) {
      expect(hasWithdrawnTo([withdrawal(USED)], partial), partial).toBe(false)
    }
  })
})

describe("holdsEth", () => {
  it("warns only when the probe answered and found something", () => {
    expect(holdsEth(1n)).toBe(true)
    expect(holdsEth(0n)).toBe(false)
  })

  it("treats an unanswered probe as no warning, not as an empty address", () => {
    // Undefined is "we do not know" — an RPC that stayed silent must not read as fresh.
    expect(holdsEth(undefined)).toBe(false)
  })
})
