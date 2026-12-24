/** What a withdrawal pays and lands on each route, and when it may continue. */
import { describe, expect, it } from "vitest"
import { formatUnits, getAddress, parseUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { BalanceView, WithdrawalQuoteState } from "@obsidion/front-core/headless"
import {
  openWithdrawFlow,
  withdrawInitial,
  type WithdrawFlowDeps,
  type WithdrawInputs,
} from "../../../src/flows/withdraw/withdrawScreenFlow"
import { donationWithdraw } from "../../../src/flows/donate/donateFlow"
import type { WithdrawState } from "../../../src/flows/withdraw/withdrawTransition"
import {
  bridgeOutDecimals,
  type BridgeOutChain,
  type BridgeOutPriced,
} from "../../../src/flows/withdraw/bridgeOutQuote"
import {
  bridgeKey,
  feeRoute,
  GAS_CHIPS,
  selectWithdrawQuote,
  type WithdrawBalance,
  type WithdrawQuotes,
} from "../../../src/flows/withdraw/withdrawQuoteView"
import { CENT, NETWORK_MAX, PUBLISHED_LIMIT, TIER_LIMIT } from "../../fixtures/limits"

const RECIPIENT = getAddress(`0x${"11".repeat(20)}`)
const L1 = 1
const BASE = 8453
const USDC_DECIMALS = bridgeOutDecimals("USDC", BASE)
const dai = (amount: string) => parseUnits(amount, 18)

const wallet = (readThisSession = true, main = dai("100")): BalanceView => ({
  main: { atomic: main },
  readThisSession,
  known: true,
  syncing: false,
  progress: null,
  readAt: undefined,
  token: null,
  anchor: undefined,
})

const ROUTE: BridgeOutChain = {
  provider: "across",
  l2Token: `0x${"0b".repeat(32)}`,
  chain: { chainId: BASE, name: "Base", etaMinutes: 3 },
  tokens: [{ symbol: "USDC", address: getAddress(`0x${"22".repeat(20)}`) }],
}

/** A route's quote: the executor's fee, the tips, and a swap's output when it has one. */
const quoted = (floor: string, amountOut?: bigint, decimals = 18): WithdrawalQuoteState => ({
  status: "ready",
  fee: {
    withdrawalFee: dai(floor) - WITHDRAW_RELAYER_TIP,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    swapRelayerTip: 0n,
    proverTip: 0n,
    floorAtomic: dai(floor),
  },
  ...(amountOut !== undefined && { estimate: { amountOut, decimals } }),
})

const quotes = (over: Partial<WithdrawQuotes> = {}): WithdrawQuotes => ({
  l1ChainId: L1,
  l1Name: "Ethereum",
  routes: [ROUTE],
  ethCoins: ["DAI", "USDC", "USDT", "ETH"],
  gasOffered: true,
  contract: false,
  hasEth: false,
  fresh: true,
  cleared: true,
  speedLoading: false,
  swap: quoted("0.1"),
  gasless: quoted("0.1"),
  bridge: { status: "idle" },
  ...over,
})

const state = (over: Partial<WithdrawState> = {}): WithdrawState => ({
  ...withdrawInitial({ recipient: RECIPIENT, atAmount: true }, L1),
  ...over,
})
const typed = (text: string, over: Partial<WithdrawState> = {}) =>
  state({ amount: { text, side: "from", maxed: false }, ...over })

const bridgeQuote = (landedUsdc: string, proverTip = 0n): BridgeOutPriced => ({
  acrossFee: parseUnits("0.05", 6),
  minReceived: parseUnits(landedUsdc, USDC_DECIMALS),
  tip: {
    relayerTip: dai("0.05"),
    minPayout: dai("0.04"),
    gasUsed: 180_000n,
    maxFeePerGas: 2_000_000_000n,
    tokenWeiPerEth: dai("3000"),
    baseFee: 1_500_000_000n,
    priorityFee: 500_000_000n,
  },
  withdrawalFee: dai("0.05"),
  proverTip,
})

/** Faster's offer, its tip a test input. */
const OFFER = {
  proverTip: CENT * 40n,
  standardEtaSeconds: 1800,
  tippedEtaSeconds: 480,
  worstSpeedupSeconds: 1320,
  measured: true,
}

describe("selectWithdrawQuote", () => {
  it("holds MAX and Continue until this session's balance read lands", () => {
    const priced = quotes({ swap: quoted("0.1", dai("20")) })
    const cached = selectWithdrawQuote(typed("20"), priced, { wallet: wallet(false) })
    expect(cached.canMax).toBe(false)
    expect(cached.valid).toBe(false)
    const live = selectWithdrawQuote(typed("20"), priced, { wallet: wallet(true) })
    expect(live.canMax).toBe(true)
    expect(live.valid).toBe(true)
  })

  it("takes the direct route's fee out of From, exactly", () => {
    const v = selectWithdrawQuote(typed("20"), quotes({ swap: quoted("0.1", dai("20")) }), {
      wallet: wallet(),
    })
    expect(v.direct).toBe(true)
    expect(v.feeAtomic).toBe(dai("0.1"))
    expect(v.receivedAtomic).toBe(dai("19.9"))
    expect(v.burnAtomic).toBe(dai("20"))
    expect(v.plan()).toMatchObject({
      amountAtomic: dai("20"),
      burnAtomic: dai("20"),
      receivedAtomic: dai("19.9"),
      gasAtomic: 0n,
      route: { kind: "direct" },
    })
  })

  it("lands a swap's no-gas output, and adds the gas share and what it costs to the burn", () => {
    const received = parseUnits("19.5", 6)
    const s = typed("20", { route: { chainId: L1, coin: "USDC" } })
    const plain = selectWithdrawQuote(s, quotes({ swap: quoted("0.3", received, 6) }), {
      wallet: wallet(),
    })
    expect(plain.feeAtomic).toBe(dai("0.3"))
    expect(plain.receivedAtomic).toBe(received)
    expect(plain.plan()?.route.kind).toBe("swap")

    const withGas = { ...s, history: [...s.history, "gas" as const], gasAtomic: dai("5") }
    // The main quote prices From and the gas share without the top-up, so its output falls short.
    const short = received - parseUnits("0.12", 6)
    const v = selectWithdrawQuote(
      withGas,
      quotes({ swap: quoted("0.42", short, 6), gasless: quoted("0.3", received, 6) }),
      { wallet: wallet() },
    )
    expect(v.gasAtomic).toBe(dai("5"))
    expect(v.topUp).toBe(dai("0.12"))
    expect(v.burnAtomic).toBe(dai("25.12"))
    expect(v.wholeAtomic).toBe(dai("0.42"))
    expect(v.receivedAtomic).toBe(received)
    expect(v.plan()).toMatchObject({
      gasAtomic: dai("5"),
      burnAtomic: dai("25.12"),
      receivedAtomic: received,
      route: { kind: "swap", quote: { amountOut: received, relayerTip: expect.anything() } },
      fresh: true,
    })
  })

  it("sends an unverified donation with the link's provenance and no name for its address", () => {
    const link = { recipient: RECIPIENT, title: "SEAL · Verified by zk.money" }
    const start = donationWithdraw(link, dai("20"), 18, L1)
    // From, so the plan needs no To solve.
    const s = { ...withdrawInitial(start.entry, L1, start), amount: typed("20").amount }
    const v = selectWithdrawQuote(s, quotes({ swap: quoted("0.1", dai("20")) }), {
      wallet: wallet(),
    })
    const plan = v.plan()
    expect(plan).toMatchObject({ recipient: RECIPIENT, provenance: "donation-link" })
    expect(plan?.name).toBeUndefined()
  })

  it("offers no gas step to ETH, which lands as gas itself", () => {
    const received = parseUnits("0.0065", 18)
    const s = typed("20", { route: { chainId: L1, coin: "ETH" } })
    const v = selectWithdrawQuote(s, quotes({ swap: quoted("0.3", received) }), {
      wallet: wallet(),
    })
    expect(v.gasStep).toBe(false)
    expect(v.burnAtomic).toBe(dai("20"))
    expect(v.plan()).toMatchObject({
      gasAtomic: 0n,
      route: { kind: "swap", quote: { amountOut: received } },
    })
  })

  it("prices a bridge from its kept answer: the fee is From less what lands", () => {
    const amount = dai("100")
    const ask = { chainId: BASE, token: "USDC" as const, amount }
    const quote = bridgeQuote("99.4")
    const s = typed("100", {
      route: { chainId: BASE, coin: "USDC" },
      bridge: { key: bridgeKey(ask), answer: { quote } },
    })
    const v = selectWithdrawQuote(s, quotes({ bridge: { status: "answered" } }), {
      wallet: wallet(),
    })
    expect(v.onL1).toBe(false)
    expect(v.feeAtomic).toBe(dai("0.6"))
    expect(v.receivedAtomic).toBe(quote.minReceived)
    expect(v.bridgeChoice).toEqual({ chain: ROUTE.chain, token: "USDC", quote, proverTip: 0n })
    expect(v.plan()?.route).toEqual({
      kind: "bridge",
      choice: { chain: ROUTE.chain, token: "USDC", quote },
    })
  })

  it("warns on a contract recipient on any route, and lets it through", () => {
    const amount = dai("100")
    const s = typed("100", {
      route: { chainId: BASE, coin: "USDC" },
      bridge: {
        key: bridgeKey({ chainId: BASE, token: "USDC", amount }),
        answer: { quote: bridgeQuote("99.4") },
      },
    })
    const answered = { bridge: { status: "answered" as const } }
    const toWallet = selectWithdrawQuote(s, quotes(answered), { wallet: wallet() })
    expect(toWallet.valid).toBe(true)
    const toContract = selectWithdrawQuote(s, quotes({ ...answered, contract: true }), {
      wallet: wallet(),
    })
    expect(toContract.onContract).toBe(true)
    expect(toContract.valid).toBe(true)

    const onL1 = selectWithdrawQuote(
      typed("20"),
      quotes({ contract: true, swap: quoted("0.1", dai("20")) }),
      { wallet: wallet() },
    )
    expect(onL1.onContract).toBe(true)
    expect(onL1.valid).toBe(true)
  })

  it("estimates the whole trip: the release, plus the bridge chain's time on a bridge-out", () => {
    const eta = { eta: { standardSeconds: 1800 } }
    const l1 = selectWithdrawQuote(
      typed("20"),
      quotes({ ...eta, swap: quoted("0.1", dai("20")) }),
      {
        wallet: wallet(),
      },
    )
    expect(l1.etaMinutes).toBe(30)
    expect(l1.plan()?.etaMinutes).toBe(30)

    const amount = dai("100")
    const s = typed("100", {
      route: { chainId: BASE, coin: "USDC" },
      bridge: {
        key: bridgeKey({ chainId: BASE, token: "USDC", amount }),
        answer: { quote: bridgeQuote("99.4") },
      },
    })
    const bridged = selectWithdrawQuote(s, quotes({ ...eta, bridge: { status: "answered" } }), {
      wallet: wallet(),
    })
    expect(bridged.etaMinutes).toBe(30 + ROUTE.chain.etaMinutes)
    expect(bridged.plan()?.etaMinutes).toBe(bridged.etaMinutes)
  })

  it("names no bridge choice until the answer is priced at the tip the burn carries", () => {
    const amount = dai("100")
    const quote = bridgeQuote("99.4")
    const s = typed("100", {
      route: { chainId: BASE, coin: "USDC" },
      bridge: { key: bridgeKey({ chainId: BASE, token: "USDC", amount }), answer: { quote } },
    })
    const v = selectWithdrawQuote(s, quotes({ offer: OFFER, bridge: { status: "waiting" } }), {
      wallet: wallet(),
    })
    expect(v.pricedTip).toBe(dai("0.4"))
    expect(v.bridgeChoice).toBeUndefined()
    expect(v.receivedAtomic).toBeUndefined()
    expect(v.valid).toBe(false)
  })

  it("keeps the route's last fee, faded, while a new amount is priced", () => {
    const s = typed("50", {
      route: { chainId: BASE, coin: "USDC" },
      bridge: {
        key: bridgeKey({ chainId: BASE, token: "USDC", amount: dai("100") }),
        answer: { quote: bridgeQuote("99.4") },
      },
      lastFee: { route: feeRoute(BASE, "USDC", 0n), fee: dai("0.6") },
    })
    const v = selectWithdrawQuote(s, quotes({ bridge: { status: "waiting" } }), {
      wallet: wallet(),
    })
    expect(v.feeAtomic).toBeUndefined()
    expect(v.pricing).toBe(true)
    expect(v.staleFeeAtomic).toBe(dai("0.6"))
  })

  it("counts an amount under the bridge's fixed fees as below the fee", () => {
    const v = selectWithdrawQuote(
      typed("0.05", { route: { chainId: BASE, coin: "USDC" } }),
      quotes(),
      { wallet: wallet() },
    )
    expect(v.bridgeAsk?.probe).toBe(true)
    expect(v.belowFee).toBe(true)
    expect(v.valid).toBe(false)
  })

  it("asks the bridge for a From over the balance, so its fee shows beside the shortfall", () => {
    const amount = dai("200")
    const s = typed("200", {
      route: { chainId: BASE, coin: "USDC" },
      bridge: {
        key: bridgeKey({ chainId: BASE, token: "USDC", amount }),
        answer: { quote: bridgeQuote("199.4") },
      },
    })
    const v = selectWithdrawQuote(s, quotes({ bridge: { status: "answered" } }), {
      wallet: wallet(),
    })
    expect(v.bridgeAsk?.amount).toBe(amount)
    expect(v.feeAtomic).toBe(dai("0.6"))
    expect(v.overspent).toBe(true)
    expect(v.valid).toBe(false)
  })

  it("starts a typed To's From at the route's last fee, only when priced at this speed", () => {
    const at = (proverTip: bigint) =>
      state({
        route: { chainId: BASE, coin: "USDC" },
        amount: { text: "10", side: "to", maxed: false },
        lastFee: { route: feeRoute(BASE, "USDC", proverTip), fee: dai("0.6") },
      })
    const to = parseUnits("10", USDC_DECIMALS)
    expect(selectWithdrawQuote(at(0n), quotes(), { wallet: wallet() }).guessFrom(to)).toBe(
      dai("10.6"),
    )
    // Fast's fee is no guide to Standard's: the fixed fees stand in.
    expect(selectWithdrawQuote(at(dai("0.4")), quotes(), { wallet: wallet() }).guessFrom(to)).toBe(
      dai("10.1"),
    )
  })

  it("guesses From for a typed To from its value and the fee", () => {
    const s = state({ amount: { text: "10", side: "to", maxed: false } })
    const v = selectWithdrawQuote(s, quotes(), { wallet: wallet() })
    expect(v.guessFrom(dai("10"))).toBe(dai("10.1"))
  })
})

describe("selectWithdrawQuote: a verified ceiling", () => {
  /** What one burn pays at each speed, from a test input for the executor's fee. */
  const EXECUTOR_FEE = CENT * 115n
  const FEE = EXECUTOR_FEE + WITHDRAW_RELAYER_TIP
  const FASTER_FEE = FEE + OFFER.proverTip
  /** Under the cent that MAX rounds a limit down to. */
  const DUST = CENT / 2n
  /** A network's maximum under the published limit. */
  const HALF_MAX = NETWORK_MAX / 2n
  /** A typed To that takes two parts at the network's maximum, and three at half of it. */
  const RECEIVED = NETWORK_MAX + CENT
  /** A typed To that lands in one part at Standard's fee, and takes two at Faster's. */
  const BETWEEN = NETWORK_MAX - FEE - OFFER.proverTip / 2n
  const SHARES = GAS_CHIPS.filter((chip) => chip > 0n)
  const LEAST_SHARE = SHARES[0]!
  /** Where an address without ETH starts. */
  const USUAL_SHARE = SHARES[1]!
  const MOST_SHARE = SHARES.at(-1)!

  const plain: WithdrawBalance = { wallet: wallet(true, TIER_LIMIT * 2n), txAmountCap: NETWORK_MAX }
  const under = (verifiedCeiling: bigint): WithdrawBalance => ({ ...plain, verifiedCeiling })
  const verified = under(TIER_LIMIT)
  const holding = (main: bigint): WithdrawBalance => ({ ...verified, wallet: wallet(true, main) })

  const text = (atomic: bigint) => formatUnits(atomic, DEFAULT_DECIMALS)
  /** The direct route's quote when one burn pays `fee`. */
  const burnAt = (fee: bigint, proverTip = 0n): WithdrawalQuoteState => {
    const quote = quoted(text(fee), 1n)
    return { ...quote, fee: { ...quote.fee!, proverTip } }
  }
  const standard = quotes({ swap: burnAt(FEE) })
  const faster = quotes({ offer: OFFER, swap: burnAt(FASTER_FEE, OFFER.proverTip) })

  const typedFrom = (atomic: bigint, over: Partial<WithdrawState> = {}) => typed(text(atomic), over)
  const typedTo = (atomic: bigint, over: Partial<WithdrawState> = {}) =>
    state({ amount: { text: text(atomic), side: "to", maxed: false }, ...over })
  const maxed = (over: Partial<WithdrawState> = {}) =>
    state({ amount: { text: "", side: "from", maxed: true }, ...over })
  const atGas = (gasAtomic: bigint) => ({
    history: ["address" as const, "amount" as const, "gas" as const],
    gasAtomic,
  })

  it.each<[string, WithdrawBalance, bigint]>([
    ["the published limit with no ceiling", plain, PUBLISHED_LIMIT],
    ["the ceiling", verified, TIER_LIMIT],
    ["a ceiling with dust, to the cent", under(TIER_LIMIT + DUST), TIER_LIMIT],
    ["a whole balance with dust", holding(TIER_LIMIT - DUST), TIER_LIMIT - DUST],
  ])("takes %s at MAX", (_, balance, max) => {
    const v = selectWithdrawQuote(maxed(), standard, balance)
    expect(v.maxAtomic).toBe(max)
    expect(v.fundsAtomic).toBe(max)
    expect(v.valid).toBe(true)
  })

  it.each<[string, WithdrawBalance, bigint, string | undefined]>([
    ["over the published limit with no ceiling", plain, PUBLISHED_LIMIT + CENT, "public"],
    ["over the network's maximum under a ceiling", verified, NETWORK_MAX + CENT, undefined],
    ["at the ceiling", verified, TIER_LIMIT, undefined],
    ["over the ceiling", verified, TIER_LIMIT + CENT, "public"],
  ])("checks an amount %s", (_, balance, amount, problem) => {
    const v = selectWithdrawQuote(typedFrom(amount), standard, balance)
    expect(v.problem).toBe(problem)
    expect(v.valid).toBe(problem === undefined)
  })

  /** Standard's quote for a user who passes on Faster's offer. */
  const passed = { ...standard, offer: OFFER }

  describe.each([
    { speed: "Standard", pick: "standard" as const, priced: passed, fee: FEE, between: 1n },
    { speed: "Faster", pick: undefined, priced: faster, fee: FASTER_FEE, between: 2n },
  ])("at $speed", ({ pick, priced, fee, between }) => {
    const proverTip = fee - FEE
    /** The most one part lands, and how many parts Faster lands it in. */
    const lands = NETWORK_MAX - fee
    const landsFaster = fee < FASTER_FEE ? 2n : 1n

    it("totals the fee, the tips and what lands over four parts", () => {
      const count = 4n
      // Each a cent under the maximum, so three could not carry the total.
      const part = NETWORK_MAX - CENT
      const total = part * count
      const received = total - fee * count
      const v = selectWithdrawQuote(typedFrom(total, { speed: pick }), priced, verified)
      expect(v.feeAtomic).toBe(fee * count)
      expect(v.wholeAtomic).toBe(fee * count)
      expect(v.reviewFeeAtomic).toBe(fee * count)
      expect(v.tipInFee).toBe(proverTip * count)
      expect(v.receivedAtomic).toBe(received)
      // The plan's totals, and one burn's own fee and tip.
      expect(v.plan()).toMatchObject({
        amountAtomic: total,
        burnAtomic: total,
        receivedAtomic: received,
        proverTip,
        route: { kind: "direct", quote: { amountOut: received, floorAtomic: fee, proverTip } },
        parts: { count, larger: part, largerCount: 0n, smaller: part },
      })
    })

    it.each([
      ["From at the maximum", typedFrom(NETWORK_MAX), NETWORK_MAX, 1n, 1n],
      ["From a cent over the maximum", typedFrom(NETWORK_MAX + CENT), NETWORK_MAX + CENT, 2n, 2n],
      ["To at the most one part lands", typedTo(lands), NETWORK_MAX, 1n, landsFaster],
      ["To a cent over that", typedTo(lands + CENT), lands + CENT + fee * 2n, 2n, 2n],
      ["To between the speeds' thresholds", typedTo(BETWEEN), BETWEEN + fee * between, between, 2n],
    ])("prices %s exactly", (_, s, from, count, fast) => {
      const v = selectWithdrawQuote({ ...s, speed: pick }, priced, verified)
      expect(v.valid).toBe(true)
      const plan = v.plan()
      expect(plan).toMatchObject({ amountAtomic: from, receivedAtomic: from - fee * count })
      expect(plan?.parts?.count).toBe(count > 1n ? count : undefined)
      expect(v.fastBurns).toBe(fast)
    })
  })

  it.each<[string, WithdrawQuotes, WithdrawBalance, bigint]>([
    ["the ceiling", standard, verified, FEE * 2n],
    ["a lower network maximum", standard, { ...verified, txAmountCap: HALF_MAX }, FEE * 3n],
    ["a higher fee", quotes({ swap: burnAt(FEE * 2n) }), verified, FEE * 2n * 2n],
  ])("follows %s that arrives under a typed To", (_, priced, balance, fee) => {
    // Solved as one burn, before any ceiling.
    const s = typedTo(RECEIVED, { solve: { from: RECEIVED + FEE, tries: 0, fee: FEE } })
    expect(selectWithdrawQuote(s, standard, plain).problem).toBe("public")
    const v = selectWithdrawQuote(s, priced, balance)
    expect(v.valid).toBe(true)
    expect(v.receivedAtomic).toBe(RECEIVED)
    expect(v.fundsAtomic).toBe(RECEIVED + fee)
  })

  it("has no plan over the published limit while the network's maximum is unread", () => {
    const unread = { ...verified, txAmountCap: undefined }
    const solve = { from: RECEIVED + FEE, tries: 0 }
    for (const s of [typedFrom(PUBLISHED_LIMIT + CENT), maxed(), typedTo(RECEIVED, { solve })]) {
      const v = selectWithdrawQuote(s, standard, unread)
      expect(v.valid).toBe(false)
      expect(v.plan()).toBeUndefined()
    }
    const within = selectWithdrawQuote(typedFrom(PUBLISHED_LIMIT), standard, unread)
    expect(within.valid).toBe(true)
    expect(within.plan()?.receivedAtomic).toBe(PUBLISHED_LIMIT - FEE)
  })

  it("refuses parts that do not all clear their own fee", () => {
    // Two parts: one lands a single unit, the other nothing.
    const low = { ...verified, txAmountCap: FEE + CENT }
    const v = selectWithdrawQuote(typedFrom(FEE * 2n + 1n), standard, low)
    expect(v.belowFee).toBe(true)
    expect(v.valid).toBe(false)
  })

  it.each<[string, Partial<WithdrawState>]>([
    ["a USDC payout", { route: { chainId: L1, coin: "USDC" } }],
    ["DAI with a gas share", atGas(USUAL_SHARE)],
  ])("keeps the published limit for %s", (_, over) => {
    const past = selectWithdrawQuote(typedFrom(PUBLISHED_LIMIT + CENT, over), standard, verified)
    expect(past.problem).toBe("public")
    expect(past.parts).toBeUndefined()
    expect(selectWithdrawQuote(maxed(over), standard, verified).maxAtomic).toBe(PUBLISHED_LIMIT)
  })

  it.each([
    ["the published limit", NETWORK_MAX, PUBLISHED_LIMIT, "public-limit", "public"],
    ["a lower network maximum", HALF_MAX, HALF_MAX, "protocol-ceiling", "protocol"],
  ])("leaves %s in place under a ceiling below it", (_, txAmountCap, limit, bound, problem) => {
    const balance = { ...under(limit / 2n), txAmountCap }
    const unlifted = { verifiedCeiling: undefined, parts: undefined }
    expect(selectWithdrawQuote(maxed(), standard, balance)).toMatchObject({
      ...unlifted,
      max: { atomic: limit, bound },
      maxAtomic: limit,
      fundsAtomic: limit,
      valid: true,
    })
    const at = selectWithdrawQuote(typedFrom(limit), standard, balance)
    expect(at).toMatchObject({ ...unlifted, problem: undefined, valid: true })
    const past = selectWithdrawQuote(typedFrom(limit + CENT), standard, balance)
    expect(past).toMatchObject({ ...unlifted, problem, valid: false })
  })

  it("keeps the ceiling through the gas step while no gas share is taken", () => {
    const none = selectWithdrawQuote(typedFrom(TIER_LIMIT, atGas(0n)), standard, verified)
    expect(none.valid).toBe(true)
    // A MAX that empties the balance leaves nothing for the share.
    const main = NETWORK_MAX * 2n
    const all = selectWithdrawQuote(maxed(atGas(USUAL_SHARE)), standard, holding(main))
    expect(all.gasAtomic).toBe(0n)
    expect(all.fundsAtomic).toBe(main)
  })

  /** What a gas share adds to the fee, a test input. */
  const TOP_UP = CENT * 12n
  const withShare = quotes({ swap: burnAt(FEE + TOP_UP), gasless: burnAt(FEE) })
  /** The most a withdrawal takes beside a gas share. */
  const beside = (share: bigint) => typedFrom(PUBLISHED_LIMIT - TOP_UP - share)

  it.each([
    ["an amount at the ceiling", typedFrom(TIER_LIMIT), 0n, "direct", []],
    ["a verified MAX", maxed(), 0n, "direct", []],
    ["the most beside the largest share", beside(MOST_SHARE), USUAL_SHARE, "swap", SHARES],
    ["a cent more than that", beside(MOST_SHARE - CENT), USUAL_SHARE, "swap", SHARES.slice(0, -1)],
    ["the most beside the least share", beside(LEAST_SHARE), LEAST_SHARE, "swap", [LEAST_SHARE]],
  ])("starts %s at a gas share its limit allows", (_, s, gas, kind, chips) => {
    expect(selectWithdrawQuote(s, withShare, verified).defaultGasAtomic).toBe(gas)
    const v = selectWithdrawQuote({ ...s, ...atGas(gas) }, withShare, verified)
    expect(v.valid).toBe(true)
    expect(v.plan()).toMatchObject({ gasAtomic: gas, route: { kind } })
    expect(SHARES.filter((share) => v.chipFits(share))).toEqual(chips)
  })

  it.each([
    ["two parts carry from the first guess", RECEIVED],
    ["one part's fee pushes into two", NETWORK_MAX],
  ])("solves a To that %s before the view has the fee", async (_, to) => {
    const deps = {
      initial: state(),
      executorTerms: { read: async () => ({ fee: EXECUTOR_FEE }) },
    } as unknown as WithdrawFlowDeps
    const unpriced = quotes({ swap: { status: "loading" } })
    const inputs = { quotes: unpriced, balance: verified } as WithdrawInputs
    const flow = openWithdrawFlow(deps, () => inputs)
    flow.typed(text(to), "to")
    await expect
      .poll(() => flow.state.get().solve)
      .toMatchObject({ from: to + FEE * 2n, fee: FEE * 2n })
  })
})
