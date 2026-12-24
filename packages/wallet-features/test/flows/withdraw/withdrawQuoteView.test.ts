/** What a withdrawal pays and lands on each route, and when it may continue. */
import { describe, expect, it } from "vitest"
import { getAddress, parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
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

/** Faster's offer: 0.4 DAI a burn. */
const OFFER = {
  proverTip: dai("0.4"),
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
  const plain: WithdrawBalance = {
    wallet: wallet(true, dai("60000")),
    txAmountCap: dai("5166"),
  }
  const verified: WithdrawBalance = { ...plain, verifiedCeiling: dai("20000") }
  const holding = (main: string): WithdrawBalance => ({
    ...verified,
    wallet: wallet(true, dai(main)),
  })
  /** The direct route at each speed, for one burn. */
  const standard = quotes({ swap: quoted("1.25", 1n) })
  const tipped = quoted("1.65", 1n)
  const faster = quotes({
    offer: OFFER,
    swap: { ...tipped, fee: { ...tipped.fee!, proverTip: OFFER.proverTip } },
  })
  const typedTo = (text: string, over: Partial<WithdrawState> = {}) =>
    state({ amount: { text, side: "to", maxed: false }, ...over })
  const maxed = (over: Partial<WithdrawState> = {}) =>
    state({ amount: { text: "", side: "from", maxed: true }, ...over })
  const atGas = (gas: string) => ({
    history: ["address" as const, "amount" as const, "gas" as const],
    gasAtomic: dai(gas),
  })

  it.each<[string, WithdrawBalance, string]>([
    ["the published limit with no ceiling", plain, "5000"],
    ["the ceiling", verified, "20000"],
    ["the whole balance under the ceiling", holding("12000.5"), "12000.5"],
  ])("takes %s at MAX", (_, balance, max) => {
    const v = selectWithdrawQuote(maxed(), standard, balance)
    expect(v.maxAtomic).toBe(dai(max))
    expect(v.fundsAtomic).toBe(dai(max))
    expect(v.valid).toBe(true)
  })

  it.each<[string, WithdrawBalance, string, string | undefined]>([
    ["over the published limit with no ceiling", plain, "5000.01", "public"],
    ["over the network's maximum under a ceiling", verified, "5166.01", undefined],
    ["at the ceiling", verified, "20000", undefined],
    ["over the ceiling", verified, "20000.01", "public"],
  ])("checks an amount %s", (_, balance, amount, problem) => {
    const v = selectWithdrawQuote(typed(amount), standard, balance)
    expect(v.problem).toBe(problem)
    expect(v.valid).toBe(problem === undefined)
  })

  it.each([
    ["Standard", standard, { fee: "5", tips: "0", received: "19995", burnFee: "1.25", tip: "0" }],
    [
      "Faster",
      faster,
      { fee: "6.6", tips: "1.6", received: "19993.4", burnFee: "1.65", tip: "0.4" },
    ],
  ])("totals the fee, the tips and what lands over four parts at %s", (_, priced, want) => {
    const v = selectWithdrawQuote(typed("20000"), priced, verified)
    expect(v.feeAtomic).toBe(dai(want.fee))
    expect(v.wholeAtomic).toBe(dai(want.fee))
    expect(v.reviewFeeAtomic).toBe(dai(want.fee))
    expect(v.tipInFee).toBe(dai(want.tips))
    expect(v.receivedAtomic).toBe(dai(want.received))
    // The plan's totals, and one burn's own fee and tip.
    expect(v.plan()).toMatchObject({
      amountAtomic: dai("20000"),
      burnAtomic: dai("20000"),
      receivedAtomic: dai(want.received),
      proverTip: dai(want.tip),
      route: {
        kind: "direct",
        quote: {
          amountOut: dai(want.received),
          floorAtomic: dai(want.burnFee),
          proverTip: dai(want.tip),
        },
      },
      parts: { count: 4n, larger: dai("5000"), largerCount: 0n, smaller: dai("5000") },
    })
  })

  it.each<[string, WithdrawState, WithdrawQuotes, string, string, bigint | undefined, bigint?]>([
    ["From at one part's most", typed("5166"), standard, "5166", "5164.75", undefined],
    ["From just over it", typed("5166.01"), standard, "5166.01", "5163.51", 2n],
    ["To at the most one part lands", typedTo("5164.75"), standard, "5166", "5164.75", undefined],
    ["To the fee pushes to two parts", typedTo("5165"), standard, "5167.5", "5165", 2n],
    [
      "To at the most one Faster part lands",
      typedTo("5164.35"),
      faster,
      "5166",
      "5164.35",
      undefined,
    ],
    ["To in two Faster parts", typedTo("10000"), faster, "10003.3", "10000", 2n],
    [
      "To in one Standard part that Faster lands in two",
      typedTo("5164.5", { speed: "standard" }),
      { ...standard, offer: OFFER },
      "5165.75",
      "5164.5",
      undefined,
      2n,
    ],
  ])("prices %s exactly", (_, s, priced, from, to, count, fast = count ?? 1n) => {
    const v = selectWithdrawQuote(s, priced, verified)
    expect(v.valid).toBe(true)
    const plan = v.plan()
    expect(plan).toMatchObject({ amountAtomic: dai(from), receivedAtomic: dai(to) })
    expect(plan?.parts?.count).toBe(count)
    expect(v.fastBurns).toBe(fast)
  })

  it("follows the ceiling, the network's maximum and the fee under a typed To", () => {
    // Solved as one burn, before any ceiling.
    const s = typedTo("10000", { solve: { from: dai("10001.25"), tries: 0, fee: dai("1.25") } })
    const before = selectWithdrawQuote(s, standard, plain)
    expect(before.problem).toBe("public")
    const from = (priced: WithdrawQuotes, balance: WithdrawBalance) => {
      const v = selectWithdrawQuote(s, priced, balance)
      expect(v.valid).toBe(true)
      expect(v.receivedAtomic).toBe(dai("10000"))
      return v.fundsAtomic
    }
    expect(from(standard, verified)).toBe(dai("10002.5"))
    expect(from(standard, { ...verified, txAmountCap: dai("4000") })).toBe(dai("10003.75"))
    expect(from(quotes({ swap: quoted("2", 1n) }), verified)).toBe(dai("10004"))
  })

  it("has no plan over the published limit while the network's maximum is unread", () => {
    const unread = { ...verified, txAmountCap: undefined }
    const solve = { from: dai("10001.25"), tries: 0 }
    for (const s of [typed("5000.01"), maxed(), typedTo("10000", { solve })]) {
      const v = selectWithdrawQuote(s, standard, unread)
      expect(v.valid).toBe(false)
      expect(v.plan()).toBeUndefined()
    }
    const within = selectWithdrawQuote(typed("5000"), standard, unread)
    expect(within.valid).toBe(true)
    expect(within.plan()?.receivedAtomic).toBe(dai("4998.75"))
  })

  it("refuses parts that do not clear their own fee", () => {
    const v = selectWithdrawQuote(typed("2.1"), standard, { ...verified, txAmountCap: dai("2") })
    expect(v.belowFee).toBe(true)
    expect(v.valid).toBe(false)
  })

  it.each<[string, Partial<WithdrawState>]>([
    ["a USDC payout", { route: { chainId: L1, coin: "USDC" } }],
    ["DAI with a gas share", atGas("5")],
  ])("keeps the published limit for %s", (_, over) => {
    const over5000 = selectWithdrawQuote(typed("5000.01", over), standard, verified)
    expect(over5000.problem).toBe("public")
    expect(over5000.plan()?.parts).toBeUndefined()
    expect(selectWithdrawQuote(maxed(over), standard, verified).maxAtomic).toBe(dai("5000"))
  })

  it("changes nothing when it does not lift the published limit", () => {
    const shown = (s: WithdrawState, balance: WithdrawBalance) => {
      const v = selectWithdrawQuote(s, standard, balance)
      const { max, maxAtomic, fundsAtomic, problem, verifiedCeiling, parts, valid } = v
      return { max, maxAtomic, fundsAtomic, problem, verifiedCeiling, parts, valid }
    }
    const capped = { ...plain, txAmountCap: dai("4000") }
    for (const balance of [plain, capped])
      for (const s of [maxed(), typed("2000"), typed("4500"), typed("5000.01")])
        expect(shown(s, { ...balance, verifiedCeiling: dai("1000") })).toEqual(shown(s, balance))
  })

  it("keeps the ceiling through the gas step while no gas share is taken", () => {
    const none = selectWithdrawQuote(typed("20000", atGas("0")), standard, verified)
    expect(none.valid).toBe(true)
    // A MAX that empties the balance leaves nothing for the share.
    const all = selectWithdrawQuote(maxed(atGas("5")), standard, holding("12000"))
    expect(all.gasAtomic).toBe(0n)
    expect(all.fundsAtomic).toBe(dai("12000"))
  })

  it.each([
    ["a typed 20,000", typed("20000"), "0", "direct", []],
    ["a verified MAX", maxed(), "0", "direct", []],
    [
      "an amount well under the published limit",
      typed("4000"),
      "5",
      "swap",
      ["1", "5", "10", "15"],
    ],
    ["an amount $3 under it", typed("4997"), "1", "swap", ["1"]],
  ])("starts %s at a gas share its limit allows", (_, s, gas, kind, chips) => {
    expect(selectWithdrawQuote(s, standard, verified).defaultGasAtomic).toBe(dai(gas))
    const v = selectWithdrawQuote({ ...s, ...atGas(gas) }, standard, verified)
    expect(v.valid).toBe(true)
    expect(v.plan()).toMatchObject({ gasAtomic: dai(gas), route: { kind } })
    expect(GAS_CHIPS.filter((chip) => chip > 0n && v.chipFits(chip))).toEqual(chips.map(dai))
  })

  it("solves a typed To at a fee for each part before the view has the fee", async () => {
    const unpriced = quotes({ swap: { status: "loading" } })
    const deps = {
      initial: state(),
      executorTerms: { read: async () => ({ fee: dai("1.25") - WITHDRAW_RELAYER_TIP }) },
    } as unknown as WithdrawFlowDeps
    const inputs = { quotes: unpriced, balance: verified } as WithdrawInputs
    const flow = openWithdrawFlow(deps, () => inputs)
    flow.typed("10000", "to")
    await expect
      .poll(() => flow.state.get().solve)
      .toMatchObject({ from: dai("10002.5"), fee: dai("2.5") })
  })
})
