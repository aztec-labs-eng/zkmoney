// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { NameClaimResponse } from "@obsidion/core/types"
import {
  claimTerms,
  registrationDepositCredit,
  registrationDepositGross,
  quoteExpired,
  reservedUntil,
} from "../../src/core/registration/registrationTerms"

/** DAI to the cent, in base units. */
const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n

describe("the reservation's deadline", () => {
  const NOW = 1_000_000_000_000

  it("keeps the claim server's hold as the reservation's one deadline", () => {
    const hold = NOW / 1000 + 7 * 86_400
    const claim: NameClaimResponse = {
      signature: "0x",
      nonce: "1",
      deadline: String(NOW / 1000 + 14 * 86_400),
      hold: { deadline: String(hold) },
      terms: {
        fee: "1",
        minDeposit: "9",
        nonce: "1",
        deadline: String(NOW / 1000 + 86_400),
        signature: "0x",
        reduced: false,
        ticket: false,
      },
    }
    expect(claimTerms(claim).deadline).toBe(hold)
    expect(reservedUntil(claimTerms(claim), NOW)).toBe(hold * 1000)
  })

  it("names the reservation's end only while it holds", () => {
    const live = NOW / 1000 + 60
    expect(reservedUntil({ deadline: live }, NOW)).toBe(live * 1000)
    expect(reservedUntil({ deadline: NOW / 1000 - 60 }, NOW)).toBeUndefined()
    expect(reservedUntil({ deadline: 0 }, NOW)).toBeUndefined()
    expect(reservedUntil(null, NOW)).toBeUndefined()
  })

  it("an unknown claim deadline never reads as expired", () => {
    expect(quoteExpired({ deadline: NOW / 1000 - 60 }, NOW)).toBe(true)
    expect(quoteExpired({ deadline: NOW / 1000 + 60 }, NOW)).toBe(false)
    expect(quoteExpired({ deadline: 0 }, NOW)).toBe(false)
    expect(quoteExpired(null, NOW)).toBe(false)
  })
})

describe("what a registration deposit is worth", () => {
  it.each([
    ["nothing while the funding read is out", 0n, undefined, 0n, undefined],
    ["the live balance while the address holds it", 7n, undefined, 0n, 7n],
    ["the stamped amount before the funding read lands", 0n, undefined, 3n, 3n],
    ["nothing for a landed read of no transfers", 0n, 0n, 0n, 0n],
    ["the summed funding of a topped-up deposit, not its first tranche", 0n, 11n, 5n, 11n],
    ["the stamped amount over a landed read that missed it", 0n, 0n, 5n, 5n],
  ])("the gross is %s", (_, live, fundedTotal, stamped, gross) => {
    expect(registrationDepositGross(live, fundedTotal, stamped)).toBe(gross)
  })
})

describe("registrationDepositCredit", () => {
  const base = { floor: 11n, feeOwed: 1n }

  it("calls a deposit short of the floor short, and names no credit for it", () => {
    // A settled verdict, not a read in flight: the row shows what was deposited.
    expect(registrationDepositCredit({ ...base, gross: 10n })).toEqual({ short: true })
  })

  it.each(["gross", "floor", "feeOwed"] as const)(
    "withholds both figures while the %s is unread",
    (unread) => {
      expect(registrationDepositCredit({ ...base, gross: 11n, [unread]: undefined })).toEqual({
        short: false,
      })
    },
  )

  it.each([
    ["no fee", { ...base, gross: 15n, feeOwed: 0n }, 15n],
    // 14.7 sent against a 14.5 floor: the chain takes it, so the row projects a credit rather
    // than reporting the whole gross as still-short.
    [
      "a deposit over the floor but under the asked total",
      { gross: dai(14.7), floor: dai(14.5), feeOwed: dai(5) },
      dai(9.7),
    ],
  ])("nets %s", (_, input, credit) => {
    expect(registrationDepositCredit(input)).toEqual({ credit, short: false })
  })
})
