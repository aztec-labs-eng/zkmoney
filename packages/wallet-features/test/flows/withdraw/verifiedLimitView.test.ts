/** What a verified account's limit changes on the withdraw screen, and what it leaves alone. */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  GAS_CHIPS,
  selectWithdrawQuote,
  type WithdrawBalance,
} from "../../../src/flows/withdraw/withdrawQuoteView"
import {
  withdrawTransition,
  type WithdrawState,
} from "../../../src/flows/withdraw/withdrawTransition"
import { CENT, NETWORK_MAX, PUBLISHED_LIMIT, TIER_LIMIT } from "../../fixtures/limits"
import { BASE, EXECUTOR, L1, quoted, quotes, state, wallet } from "../../fixtures/withdrawQuotes"

/** What each message pays. */
const FEE = EXECUTOR.fee + WITHDRAW_RELAYER_TIP
/** A sponsor that carries more messages than the tier's limit takes, a test input. */
const AMPLE = Number(TIER_LIMIT / NETWORK_MAX) + 1

const unverified: WithdrawBalance = {
  wallet: wallet(true, TIER_LIMIT * 2n),
  txAmountCap: NETWORK_MAX,
  capacity: AMPLE,
}
const verified: WithdrawBalance = { ...unverified, verifiedCeiling: TIER_LIMIT }

const priced = quotes({ swap: quoted(formatUnits(FEE, DEFAULT_DECIMALS), 1n) })
const typed = (side: "from" | "to", atomic: bigint, over: Partial<WithdrawState> = {}) =>
  state({
    amount: { text: formatUnits(atomic, DEFAULT_DECIMALS), side, maxed: false },
    ...over,
  })
const maxed = (over: Partial<WithdrawState> = {}) =>
  withdrawTransition(state(over), { type: "max" })

describe("MAX and the limit notice", () => {
  it.each([
    ["a verified account", verified, TIER_LIMIT, TIER_LIMIT],
    [
      "a tier under the published limit",
      { ...verified, verifiedCeiling: PUBLISHED_LIMIT / 2n },
      PUBLISHED_LIMIT,
      PUBLISHED_LIMIT,
    ],
    [
      "the network's maximum unread",
      { ...verified, txAmountCap: undefined },
      PUBLISHED_LIMIT,
      PUBLISHED_LIMIT,
    ],
    ["a sponsor that carries one", { ...verified, capacity: 1 }, NETWORK_MAX, undefined],
    ["a sponsored rail not ready", { ...verified, capacity: undefined }, NETWORK_MAX, undefined],
    ["a sponsor that carries two", { ...verified, capacity: 2 }, NETWORK_MAX * 2n, undefined],
  ])("take the limit of %s", (_case, balance: WithdrawBalance, limit, named) => {
    const most = selectWithdrawQuote(maxed(), priced, balance)
    expect(most).toMatchObject({ fundsAtomic: limit, problem: undefined, valid: true })
    expect(most.plan()?.burnAtomic).toBe(limit)

    const over = selectWithdrawQuote(typed("from", limit + CENT), priced, balance)
    expect(over).toMatchObject({ problem: named ? "public" : "protocol", valid: false })
    expect(over.noticeMaxAtomic).toBe(named)
  })

  it.each<[string, WithdrawBalance, bigint]>([
    ["an unverified account", unverified, PUBLISHED_LIMIT],
    ["a verified account", verified, TIER_LIMIT],
    ["a tier between cents", { ...verified, verifiedCeiling: TIER_LIMIT + CENT - 1n }, TIER_LIMIT],
  ])("name the limit of %s while the balance is unread", (_case, balance, limit) => {
    const cached = { ...balance, wallet: wallet(false, TIER_LIMIT * 2n) }
    const over = selectWithdrawQuote(typed("from", limit + CENT), priced, cached)
    expect(over).toMatchObject({ problem: "public", noticeMaxAtomic: undefined })
    expect(over.accountLimitAtomic).toBe(limit)
  })
})

describe("a MAX under review", () => {
  const { reviewFeeAtomic: feeAtomic, maxAtomic } = selectWithdrawQuote(maxed(), priced, unverified)
  const review = withdrawTransition(maxed(), { type: "enterReview", feeAtomic, maxAtomic })

  it("is live again on going back", () => {
    expect(selectWithdrawQuote(review, priced, verified).fundsAtomic).toBe(PUBLISHED_LIMIT)
    const back = withdrawTransition(review, { type: "back" })
    expect(selectWithdrawQuote(back, priced, verified).fundsAtomic).toBe(TIER_LIMIT)
  })

  it("is refused once the balance no longer covers it", () => {
    const short = { ...unverified, wallet: wallet(true, PUBLISHED_LIMIT - 1n) }
    expect(selectWithdrawQuote(review, priced, short)).toMatchObject({
      burnAtomic: PUBLISHED_LIMIT,
      overspent: true,
      valid: false,
    })
  })
})

describe("a withdrawal that pays through a leg", () => {
  const SHARE = { history: ["amount", "gas", "review"] as const, gasAtomic: GAS_CHIPS[1]! }
  it.each([
    ["a swapped payout", { route: { chainId: L1, coin: "USDC" as const } }, 0n],
    ["a bridge-out", { route: { chainId: BASE, coin: "USDC" as const } }, 0n],
    ["a gas share", SHARE, SHARE.gasAtomic],
  ])("keeps the published limit: %s", (_case, route, share) => {
    const over = route as Partial<WithdrawState>
    const shared = { ...priced, gasless: priced.swap }
    expect(selectWithdrawQuote(maxed(over), shared, verified).maxAtomic).toBe(PUBLISHED_LIMIT)
    const at = selectWithdrawQuote(typed("from", PUBLISHED_LIMIT - share, over), shared, verified)
    expect(at.problem).toBeUndefined()
    const past = selectWithdrawQuote(
      typed("from", PUBLISHED_LIMIT - share + CENT, over),
      shared,
      verified,
    )
    expect(past.problem).toBe("public")
    expect(past.accountLimitAtomic).toBe(PUBLISHED_LIMIT)
  })
})

describe("the gas step", () => {
  const [, ONE, FIVE] = GAS_CHIPS as [bigint, bigint, bigint]
  const SHARES = GAS_CHIPS.filter((chip) => chip > 0n)
  const onGas = (gasAtomic = 0n) => ({
    history: ["address" as const, "amount" as const, "gas" as const],
    gasAtomic,
  })
  /** A To of several messages, whose solve started before the fee was read. */
  const staleTo = typed("to", NETWORK_MAX, { solve: { from: ONE, tries: 0 } })

  it.each([
    ["the tier's whole limit", verified, typed("from", TIER_LIMIT), 0n, []],
    ["a verified MAX", verified, maxed(), 0n, []],
    ["a typed To of several messages", verified, staleTo, 0n, []],
    ["a cent over the published limit", verified, typed("from", PUBLISHED_LIMIT + CENT), 0n, []],
    ["the published limit", unverified, typed("from", PUBLISHED_LIMIT), 0n, []],
    ["room for $1", verified, typed("from", PUBLISHED_LIMIT - ONE), ONE, [ONE]],
    ["room for every share", verified, typed("from", PUBLISHED_LIMIT / 2n), FIVE, SHARES],
  ])("offers what fits beside %s", (_case, balance, s, starts, offered) => {
    expect(selectWithdrawQuote(s, priced, balance).defaultGasAtomic).toBe(starts)
    const v = selectWithdrawQuote({ ...s, ...onGas() }, priced, balance)
    expect(SHARES.filter((share) => v.chipFits(share))).toEqual(offered)
  })

  describe.each([
    ["no ETH", { ...priced, hasEth: false }],
    ["ETH", { ...priced, hasEth: true }],
  ])("for an address with %s", (_eth, held) => {
    it.each([
      ["a cent over the published limit", typed("from", PUBLISHED_LIMIT + CENT), true],
      ["a verified MAX", maxed(), true],
      ["a typed To of several messages", staleTo, true],
      [
        "the published limit, beside which no share fits either",
        typed("from", PUBLISHED_LIMIT),
        false,
      ],
      ["an amount with room for a share", typed("from", PUBLISHED_LIMIT - ONE), false],
    ])("says whether the limit is what keeps a share out: %s", (_case, s, directOnly) => {
      const v = selectWithdrawQuote({ ...s, ...onGas() }, held, verified)
      expect(v.directOnly).toBe(directOnly)
    })

    it("does not say it where only the balance keeps a share out", () => {
      const spent = { ...verified, wallet: wallet(true, ONE + CENT) }
      const v = selectWithdrawQuote({ ...typed("from", ONE), ...onGas() }, held, spent)
      expect(SHARES.some((share) => v.chipFits(share))).toBe(false)
      expect(v.directOnly).toBe(false)
    })
  })

  it("drops a share that MAX leaves no room for, and takes the verified limit", () => {
    const shared = { ...priced, gasless: priced.swap }
    const some = selectWithdrawQuote(typed("from", ONE, onGas(FIVE)), shared, verified)
    expect(some).toMatchObject({ direct: false, gasAtomic: FIVE })
    const all = selectWithdrawQuote(maxed(onGas(FIVE)), shared, verified)
    const taken = { direct: true, gasAtomic: 0n, fundsAtomic: TIER_LIMIT, valid: true }
    expect(all).toMatchObject(taken)
    const { reviewFeeAtomic: feeAtomic, chipAtomic: gasAtomic } = all
    const entered = withdrawTransition(maxed(onGas(FIVE)), {
      type: "enterReview",
      feeAtomic,
      gasAtomic,
    })
    const review = selectWithdrawQuote(entered, shared, verified)
    expect(review).toMatchObject({ step: "review", ...taken })
    expect(review.plan()).toMatchObject({ burnAtomic: TIER_LIMIT, gasAtomic: 0n })
  })

  it("starts a swapped payout on its usual share", () => {
    const swapped = typed("from", PUBLISHED_LIMIT, { route: { chainId: L1, coin: "USDC" } })
    expect(selectWithdrawQuote(swapped, priced, verified).defaultGasAtomic).toBe(FIVE)
  })
})
