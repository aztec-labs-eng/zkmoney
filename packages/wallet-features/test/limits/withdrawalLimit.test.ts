// @vitest-environment node
/** The withdrawal limit with a verified ceiling in place of the published one. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { formatPublicLimit } from "../../src/limits/publicLimitWords"
import {
  assertWithinNetworkMax,
  assertWithinWithdrawalLimit,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
} from "../../src/limits/withdrawalLimit"

const dai = (amount: string) => parseUnits(amount, 18)
/** The portal's `TX_AMOUNT_CAP()`. */
const CAP = dai("5166")
const CEILING = dai("20000")

describe("withdrawalLimitProblem", () => {
  it.each([
    ["5,000", dai("5000"), undefined, undefined],
    ["5,100", dai("5100"), "public", undefined],
    ["the network's maximum", CAP, "public", undefined],
    ["one unit over the network's maximum", CAP + 1n, "public", undefined],
    ["the ceiling", CEILING, "public", undefined],
    ["one unit over the ceiling", CEILING + 1n, "public", "public"],
  ])(
    "holds a debit of %s to the published limit, or to the ceiling",
    (_, debit, plain, verified) => {
      expect(withdrawalLimitProblem(debit, CAP)).toBe(plain)
      expect(withdrawalLimitProblem(debit, CAP, 18, CEILING)).toBe(verified)
    },
  )
})

describe("assertWithinWithdrawalLimit", () => {
  it("names the ceiling, in the token's own units, when a debit is over it", () => {
    const ceiling = parseUnits("20000", 6)
    const assert = (debit: bigint) => () =>
      assertWithinWithdrawalLimit(debit, CAP, "withdrawal", 6, ceiling)
    expect(assert(ceiling)).not.toThrow()
    expect(assert(ceiling + 1n)).toThrow(
      expect.objectContaining({
        code: "withdraw.overPublicLimit",
        data: { limit: formatPublicLimit("20000") },
      }),
    )
  })
})

describe("a ceiling that does not lift the published limit", () => {
  it.each([
    ["under it", dai("1000")],
    ["equal to it", dai("5000")],
  ])("changes nothing when %s", (_, ceiling) => {
    const assert = (debit: bigint, cap = CAP) =>
      assertWithinWithdrawalLimit(debit, cap, "withdrawal", 18, ceiling)
    expect(() => assert(dai("2000"))).not.toThrow()
    expect(() => assert(dai("5000.01"))).toThrow(
      expect.objectContaining({
        code: "withdraw.overPublicLimit",
        data: { limit: formatPublicLimit() },
      }),
    )
    expect(() => assert(dai("4500"), dai("4000"))).toThrow(
      expect.objectContaining({ code: "withdraw.overNetworkMax" }),
    )
    expect(withdrawalMaxAtomic(dai("60000"), CAP, 18, ceiling)).toBe(dai("5000"))
    expect(withdrawalMaxAtomic(dai("60000"), dai("4000"), 18, ceiling)).toBe(dai("4000"))
  })
})

describe("assertWithinNetworkMax", () => {
  it("admits one burn of exactly the network's maximum and refuses one unit more", () => {
    expect(() => assertWithinNetworkMax(CAP, CAP)).not.toThrow()
    expect(() => assertWithinNetworkMax(CAP + 1n, CAP)).toThrow(
      expect.objectContaining({ code: "withdraw.overNetworkMax" }),
    )
  })
})

describe("withdrawalMaxAtomic", () => {
  it("takes the smaller of the balance and the ceiling, past the network's maximum", () => {
    expect(withdrawalMaxAtomic(CEILING - 7n, CAP, 18, CEILING)).toBe(CEILING - 7n)
    expect(withdrawalMaxAtomic(CEILING * 3n, CAP, 18, CEILING)).toBe(CEILING)
  })
})
