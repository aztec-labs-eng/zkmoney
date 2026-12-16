import { describe, expect, it } from "vitest"
import { checkAddCardCosign, checkWithdrawCosign } from "../../../src/engine/card/cosignChecks"

const SIG = new Uint8Array(64)
const NOW = 1_700_000_000

describe("withdraw co-signature check", () => {
  const cosign = { amount: 10n, nonce: 1n, expiry: BigInt(NOW + 180), keySlot: 1, sig: SIG }

  it("takes a co-signature for the amount asked, with time left", () => {
    expect(checkWithdrawCosign(10n, cosign, NOW)).toBe(cosign)
  })

  it("refuses a co-signature for another amount", () => {
    expect(() => checkWithdrawCosign(11n, cosign, NOW)).toThrow(
      expect.objectContaining({ code: "card.refused" }),
    )
  })

  it("refuses a co-signature that expires before a proof can finish", () => {
    expect(() => checkWithdrawCosign(10n, { ...cosign, expiry: BigInt(NOW + 30) }, NOW)).toThrow(
      expect.objectContaining({ code: "card.refused" }),
    )
  })
})

describe("add card co-signature check", () => {
  const cosign = {
    cardHash: 5n,
    retire: 4n,
    nonce: 1n,
    expiry: BigInt(NOW + 180),
    keySlot: 1,
    sig: SIG,
  }

  it("takes a co-signature for the card and the retirement asked", () => {
    expect(checkAddCardCosign({ cardHash: 5n, retire: 4n }, cosign, NOW)).toBe(cosign)
  })

  it("refuses a co-signature for another card or another retirement", () => {
    expect(() => checkAddCardCosign({ cardHash: 6n, retire: 4n }, cosign, NOW)).toThrow(
      expect.objectContaining({ code: "card.refused" }),
    )
    expect(() => checkAddCardCosign({ cardHash: 5n, retire: 0n }, cosign, NOW)).toThrow(
      expect.objectContaining({ code: "card.refused" }),
    )
  })
})
