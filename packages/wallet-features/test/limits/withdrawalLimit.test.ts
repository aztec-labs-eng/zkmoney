// @vitest-environment node
/** The withdrawal limit of a verified account, and of a transaction that carries several messages. */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { formatPublicLimit } from "../../src/limits/publicLimitWords"
import {
  assertWithinWithdrawalLimit,
  withdrawalLimit,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
} from "../../src/limits/withdrawalLimit"
import { messageAmounts } from "../../src/limits/withdrawalMessages"
import { CENT, limitsIn, NETWORK_MAX, PUBLISHED_LIMIT, TIER_LIMIT } from "../fixtures/limits"

/** A capacity that carries the tier's limit with room to spare, and one a message short of it. */
const AMPLE = Number(TIER_LIMIT / NETWORK_MAX) + 1
const SHORT = AMPLE - 2
/** A network's maximum that binds before the published limit does. */
const LOW_MAX = PUBLISHED_LIMIT / 2n

describe("withdrawalLimit", () => {
  it.each<[string, bigint, bigint | undefined, bigint | undefined, number | undefined]>([
    ["the published limit without a ceiling", PUBLISHED_LIMIT, NETWORK_MAX, undefined, AMPLE],
    ["the ceiling, where the messages carry it", TIER_LIMIT, NETWORK_MAX, TIER_LIMIT, AMPLE],
    ["the ceiling while the cap is unread", TIER_LIMIT, undefined, TIER_LIMIT, AMPLE],
    ["one message's maximum under a ceiling", NETWORK_MAX, NETWORK_MAX, TIER_LIMIT, undefined],
    ["one message's maximum without one", LOW_MAX, LOW_MAX, undefined, undefined],
    ["the published limit over low maximums", PUBLISHED_LIMIT, LOW_MAX, undefined, AMPLE],
  ])("is %s", (_, limit, cap, ceiling, capacity) => {
    expect(withdrawalLimit(cap, DEFAULT_DECIMALS, ceiling, capacity)).toBe(limit)
  })

  it("is the most a transaction's messages carry, where the ceiling is over that", () => {
    const limit = withdrawalLimit(NETWORK_MAX, DEFAULT_DECIMALS, TIER_LIMIT, SHORT)
    expect(limit).toBeLessThan(TIER_LIMIT)
    expect(messageAmounts(limit, NETWORK_MAX, SHORT)).toHaveLength(SHORT)
    expect(messageAmounts(limit + 1n, NETWORK_MAX, SHORT)).toBeUndefined()
  })
})

describe("withdrawalLimitProblem", () => {
  const problem = (debit: bigint, ceiling?: bigint, capacity?: number) =>
    withdrawalLimitProblem(debit, NETWORK_MAX, DEFAULT_DECIMALS, ceiling, capacity)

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
      expect(problem(debit, undefined, AMPLE)).toBe(plain)
      expect(problem(debit, TIER_LIMIT, AMPLE)).toBe(verified)
    },
  )

  it.each([
    ["the messages a transaction carries", SHORT, NETWORK_MAX * BigInt(SHORT)],
    ["one message without a capacity", undefined, NETWORK_MAX],
  ])("holds a debit under the ceiling to %s", (_, capacity, carried) => {
    expect(problem(carried, TIER_LIMIT, capacity)).toBeUndefined()
    expect(problem(carried + 1n, TIER_LIMIT, capacity)).toBe("protocol")
    expect(problem(TIER_LIMIT, TIER_LIMIT, capacity)).toBe("protocol")
    expect(problem(TIER_LIMIT + 1n, TIER_LIMIT, capacity)).toBe("public")
  })
})

describe("assertWithinWithdrawalLimit", () => {
  it.each([DEFAULT_DECIMALS, 6])(
    "names the ceiling when a debit is over it, for a token of %d decimals",
    (decimals) => {
      const { networkMax, tier } = limitsIn(decimals)
      const assert = (debit: bigint) => () =>
        assertWithinWithdrawalLimit(debit, networkMax, "withdrawal", decimals, tier, AMPLE)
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

describe("withdrawalMaxAtomic", () => {
  const DUST = CENT / 2n
  /** A balance under the ceiling that no typed amount equals. */
  const DUSTY = TIER_LIMIT - DUST

  it.each([
    ["the whole balance under the ceiling, its dust included", DUSTY, TIER_LIMIT, DUSTY],
    ["the ceiling under a larger balance", TIER_LIMIT * 3n, TIER_LIMIT, TIER_LIMIT],
    ["a ceiling with dust, to the cent", TIER_LIMIT * 3n, TIER_LIMIT + DUST, TIER_LIMIT],
  ])("takes %s, past the network's maximum", (_, balance, ceiling, max) => {
    expect(withdrawalMaxAtomic(balance, NETWORK_MAX, DEFAULT_DECIMALS, ceiling, AMPLE)).toBe(max)
  })

  it("stops at what the messages carry, to the cent, and takes a balance that fits it whole", () => {
    // Each message a unit short of a typeable amount.
    const cap = NETWORK_MAX - 1n
    const max = (balance: bigint) =>
      withdrawalMaxAtomic(balance, cap, DEFAULT_DECIMALS, TIER_LIMIT, SHORT)
    const carried = cap * BigInt(SHORT)
    expect(max(TIER_LIMIT)).toBe(NETWORK_MAX * BigInt(SHORT) - CENT)
    expect(max(carried)).toBe(carried)
  })
})
