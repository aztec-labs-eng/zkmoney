// @vitest-environment node
/** The withdrawal limit with a verified ceiling in place of the published one. */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { formatPublicLimit } from "../../src/limits/publicLimitWords"
import {
  assertWithinNetworkMax,
  assertWithinWithdrawalLimit,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
} from "../../src/limits/withdrawalLimit"
import { CENT, limitsIn, NETWORK_MAX, PUBLISHED_LIMIT, TIER_LIMIT } from "../fixtures/limits"

describe("withdrawalLimitProblem", () => {
  it.each([
    ["the published limit", PUBLISHED_LIMIT, undefined, undefined],
    ["one unit over the published limit", PUBLISHED_LIMIT + 1n, "public", undefined],
    ["the network's maximum", NETWORK_MAX, "public", undefined],
    ["one unit over the network's maximum", NETWORK_MAX + 1n, "public", undefined],
    ["the ceiling", TIER_LIMIT, "public", undefined],
    ["one unit over the ceiling", TIER_LIMIT + 1n, "public", "public"],
  ])(
    "holds a debit of %s to the published limit, or to the ceiling",
    (_, debit, plain, verified) => {
      expect(withdrawalLimitProblem(debit, NETWORK_MAX)).toBe(plain)
      expect(withdrawalLimitProblem(debit, NETWORK_MAX, DEFAULT_DECIMALS, TIER_LIMIT)).toBe(
        verified,
      )
    },
  )
})

describe("assertWithinWithdrawalLimit", () => {
  it.each([DEFAULT_DECIMALS, 6])(
    "names the ceiling when a debit is over it, for a token of %d decimals",
    (decimals) => {
      const { networkMax, tier } = limitsIn(decimals)
      const assert = (debit: bigint) => () =>
        assertWithinWithdrawalLimit(debit, networkMax, "withdrawal", decimals, tier)
      expect(assert(tier)).not.toThrow()
      expect(assert(tier + 1n)).toThrow(
        expect.objectContaining({
          code: "withdraw.overPublicLimit",
          data: { limit: formatPublicLimit(formatUnits(tier, decimals)) },
        }),
      )
    },
  )
})

describe("a ceiling that does not lift the published limit", () => {
  /** A network's maximum that binds before the published limit does. */
  const LOW_MAX = PUBLISHED_LIMIT / 2n

  it.each([
    ["a cent under it", PUBLISHED_LIMIT - CENT],
    ["equal to it", PUBLISHED_LIMIT],
  ])("changes nothing when %s", (_, ceiling) => {
    const assert = (debit: bigint, networkMax = NETWORK_MAX) =>
      assertWithinWithdrawalLimit(debit, networkMax, "withdrawal", DEFAULT_DECIMALS, ceiling)
    const max = (networkMax: bigint) =>
      withdrawalMaxAtomic(TIER_LIMIT, networkMax, DEFAULT_DECIMALS, ceiling)
    expect(() => assert(PUBLISHED_LIMIT)).not.toThrow()
    expect(() => assert(PUBLISHED_LIMIT + CENT)).toThrow(
      expect.objectContaining({
        code: "withdraw.overPublicLimit",
        data: { limit: formatPublicLimit() },
      }),
    )
    expect(() => assert(LOW_MAX + CENT, LOW_MAX)).toThrow(
      expect.objectContaining({ code: "withdraw.overNetworkMax" }),
    )
    expect(max(NETWORK_MAX)).toBe(PUBLISHED_LIMIT)
    expect(max(LOW_MAX)).toBe(LOW_MAX)
  })
})

describe("assertWithinNetworkMax", () => {
  it("admits one burn of exactly the network's maximum and refuses one unit more", () => {
    expect(() => assertWithinNetworkMax(NETWORK_MAX, NETWORK_MAX)).not.toThrow()
    expect(() => assertWithinNetworkMax(NETWORK_MAX + 1n, NETWORK_MAX)).toThrow(
      expect.objectContaining({ code: "withdraw.overNetworkMax" }),
    )
  })
})

describe("withdrawalMaxAtomic", () => {
  const DUST = CENT / 2n
  /** A balance under the ceiling that no typed amount equals. */
  const DUSTY = TIER_LIMIT - DUST

  it.each([
    ["the whole balance under the ceiling, its dust included", DUSTY, TIER_LIMIT, DUSTY],
    ["the ceiling under a larger balance", TIER_LIMIT * 3n, TIER_LIMIT, TIER_LIMIT],
    ["a ceiling with dust, to the cent", TIER_LIMIT * 3n, TIER_LIMIT + DUST, TIER_LIMIT],
  ])("takes %s, past the network's maximum", (_, balance, ceiling, max) => {
    expect(withdrawalMaxAtomic(balance, NETWORK_MAX, DEFAULT_DECIMALS, ceiling)).toBe(max)
  })
})
