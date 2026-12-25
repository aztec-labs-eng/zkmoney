// @vitest-environment node
/** The withdrawal limit of a verified account, and of a transaction that carries several messages. */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { formatPublicLimit } from "../../src/limits/publicLimitWords"
import {
  assertWithinWithdrawalLimit,
  verifiedWithdrawalLimit,
  withdrawalLimit,
  withdrawalLimitProblem,
  withdrawalMaxAtomic,
} from "../../src/limits/withdrawalLimit"
import { messageAmounts } from "../../src/limits/withdrawalMessages"
import { CENT, limitsIn, NETWORK_MAX, PUBLISHED_LIMIT, TIER_LIMIT } from "../fixtures/limits"

/** Capacities that carry exactly the tier's limit, a message more, and a message less. */
const EXACT = Number(TIER_LIMIT / NETWORK_MAX)
const AMPLE = EXACT + 1
const SHORT = EXACT - 1
/** A network's maximum that binds before the published limit does. */
const LOW_MAX = PUBLISHED_LIMIT / 2n
/** Less than any typed amount. */
const DUST = CENT / 2n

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

describe("verifiedWithdrawalLimit", () => {
  const read = { txAmountCap: NETWORK_MAX, capacity: AMPLE, verifiedCeiling: TIER_LIMIT }
  const one = { ...read, capacity: 1 }

  it.each([
    ["the ceiling, where the messages carry it", read, TIER_LIMIT, true],
    ["one message's maximum", one, NETWORK_MAX, true],
    [
      "a low maximum that carries less than the published limit",
      { ...one, txAmountCap: LOW_MAX },
      LOW_MAX,
      false,
    ],
    [
      "a ceiling between cents, to the cent under it",
      { ...read, verifiedCeiling: TIER_LIMIT + CENT - 1n },
      TIER_LIMIT,
      true,
    ],
    [
      "a maximum between cents, to the cent under it",
      { ...one, txAmountCap: NETWORK_MAX + DUST },
      NETWORK_MAX,
      true,
    ],
    [
      "the published limit, for a ceiling less than a cent over it",
      { ...read, verifiedCeiling: PUBLISHED_LIMIT + DUST },
      PUBLISHED_LIMIT,
      false,
    ],
    [
      "the published limit, for a ceiling at it",
      { ...read, verifiedCeiling: PUBLISHED_LIMIT },
      PUBLISHED_LIMIT,
      false,
    ],
    ["the published limit with no ceiling, whatever is unread", {}, PUBLISHED_LIMIT, false],
    [
      "the published limit, for a ceiling less than a cent over it, whatever is unread",
      { verifiedCeiling: PUBLISHED_LIMIT + DUST },
      PUBLISHED_LIMIT,
      false,
    ],
  ])("is %s", (_case, reads, atomic, raised) => {
    expect(verifiedWithdrawalLimit(reads)).toEqual({ atomic, raised })
  })

  it.each([
    ["the network's maximum", { ...read, txAmountCap: undefined }],
    ["the capacity", { ...read, capacity: undefined }],
  ])("is unread under a higher ceiling until %s is read", (_case, reads) => {
    expect(verifiedWithdrawalLimit(reads)).toBe("unread")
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
})

describe("assertWithinWithdrawalLimit", () => {
  it.each([
    ["more than it", DEFAULT_DECIMALS, AMPLE],
    ["more than it in six decimals", 6, AMPLE],
    ["exactly it", DEFAULT_DECIMALS, EXACT],
  ])(
    "names the ceiling when a debit is over it and the messages carry %s",
    (_, decimals, capacity) => {
      const { networkMax, tier } = limitsIn(decimals)
      const assert = (debit: bigint) => () =>
        assertWithinWithdrawalLimit(debit, networkMax, "withdrawal", decimals, tier, capacity)
      expect(assert(tier)).not.toThrow()
      expect(assert(tier + 1n)).toThrow(
        expect.objectContaining({
          code: "withdraw.overPublicLimit",
          data: { limit: formatPublicLimit(formatUnits(tier, decimals)) },
        }),
      )
    },
  )

  it("names a ceiling with dust to the cent below it, and admits all of it", () => {
    const ceiling = TIER_LIMIT + DUST
    const assert = (debit: bigint) => () =>
      assertWithinWithdrawalLimit(
        debit,
        NETWORK_MAX,
        "withdrawal",
        DEFAULT_DECIMALS,
        ceiling,
        AMPLE,
      )
    expect(assert(ceiling)).not.toThrow()
    expect(assert(TIER_LIMIT + CENT)).toThrow(
      expect.objectContaining({
        code: "withdraw.overPublicLimit",
        data: { limit: formatPublicLimit(formatUnits(TIER_LIMIT, DEFAULT_DECIMALS)) },
      }),
    )
  })

  describe.each([
    ["a transaction's messages carry", SHORT, NETWORK_MAX * BigInt(SHORT)],
    ["one message carries", undefined, NETWORK_MAX],
  ])("with a ceiling above what %s", (_, capacity, carried) => {
    const assert = (debit: bigint) => () =>
      assertWithinWithdrawalLimit(
        debit,
        NETWORK_MAX,
        "withdrawal",
        DEFAULT_DECIMALS,
        TIER_LIMIT,
        capacity,
      )

    it("admits all of it", () => {
      expect(assert(carried)).not.toThrow()
    })

    it.each([
      ["one unit over it", carried + 1n],
      ["the ceiling", TIER_LIMIT],
      ["one unit over the ceiling", TIER_LIMIT + 1n],
    ])("refuses %s as over the network's maximum, with no figure", (_, debit) => {
      expect(assert(debit)).toThrow(
        expect.objectContaining({ code: "withdraw.overNetworkMax", data: undefined }),
      )
    })
  })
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
