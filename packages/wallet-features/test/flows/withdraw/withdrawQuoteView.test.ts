/** What a withdrawal pays and lands on each route, and when it may continue. */
import { describe, expect, it } from "vitest"
import { formatUnits, parseUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { withdrawInitial } from "../../../src/flows/withdraw/withdrawScreenFlow"
import { donationWithdraw } from "../../../src/flows/donate/donateFlow"
import {
  withdrawTransition,
  type WithdrawState,
} from "../../../src/flows/withdraw/withdrawTransition"
import { bridgeOutDecimals, type BridgeOutPriced } from "../../../src/flows/withdraw/bridgeOutQuote"
import {
  bridgeKey,
  feeRoute,
  selectWithdrawQuote,
  type WithdrawBalance,
  type WithdrawPlan,
  type WithdrawQuotes,
} from "../../../src/flows/withdraw/withdrawQuoteView"
import { CENT, NETWORK_MAX, PUBLISHED_LIMIT, TIER_LIMIT } from "../../fixtures/limits"
import {
  BASE,
  dai,
  EXECUTOR,
  L1,
  OFFER,
  quoted,
  quotes,
  RECIPIENT,
  ROUTE,
  state,
  typed,
  wallet,
} from "../../fixtures/withdrawQuotes"

const USDC_DECIMALS = bridgeOutDecimals("USDC", BASE)

/** What each message pays at either speed. */
const FEE = EXECUTOR.fee + WITHDRAW_RELAYER_TIP
/** How many messages the sponsor carries, a test input. */
const CAPACITY = 4
/** A direct withdrawal's quotes, answered. */
const direct = quotes({ swap: quoted(formatUnits(FEE, DEFAULT_DECIMALS), 1n) })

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

  /** What one transaction carries, where that binds before the published limit does. */
  const LOW_MAX = PUBLISHED_LIMIT / 2n
  const LOW_CAP = LOW_MAX / BigInt(CAPACITY)

  it.each([
    ["names the published limit", PUBLISHED_LIMIT, NETWORK_MAX, "public", PUBLISHED_LIMIT],
    ["names no figure for the network's lower maximum", LOW_MAX, LOW_CAP, "protocol", undefined],
  ])(
    "%s in the notice of an amount over it, and MAX takes it",
    (_, limit, txAmountCap, problem, named) => {
      const balance = { wallet: wallet(true, limit * 2n), txAmountCap, capacity: CAPACITY }
      const s = typed(formatUnits(limit + CENT, DEFAULT_DECIMALS))
      const over = selectWithdrawQuote(s, direct, balance)
      expect(over).toMatchObject({ problem, overspent: false, canMax: true, valid: false })
      expect(over.noticeMaxAtomic).toBe(named)
      const maxed = selectWithdrawQuote(withdrawTransition(s, { type: "max" }), direct, balance)
      expect(maxed).toMatchObject({ burnAtomic: limit, problem: undefined, valid: true })
    },
  )

  it.each([
    ["a swap", L1],
    ["a bridge-out", BASE],
  ])("holds a reviewed MAX as more funds land and its fee moves, for %s", (_case, chainId) => {
    const held = dai("20")
    const priced = quotes({
      swap: quoted("0.1", parseUnits("19.9", USDC_DECIMALS), USDC_DECIMALS),
      bridge: { status: "answered" },
    })
    const s = withdrawTransition(
      state({
        route: { chainId, coin: "USDC" },
        bridge: {
          key: bridgeKey({ chainId: BASE, token: "USDC", amount: held }),
          answer: { quote: bridgeQuote("19.4") },
        },
      }),
      { type: "max" },
    )
    const { maxAtomic } = selectWithdrawQuote(s, priced, { wallet: wallet(true, held) })
    const review = withdrawTransition(s, { type: "enterReview", maxAtomic })
    const moved = withdrawTransition(review, { type: "priced", fee: dai("0.2") })
    const more = selectWithdrawQuote(moved, priced, { wallet: wallet(true, dai("50")) })
    expect(more).toMatchObject({ direct: false, fundsAtomic: held, valid: true })
    expect(more.plan()).toMatchObject({ amountAtomic: held, burnAtomic: held })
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

  it("plans a direct withdrawal as one message on the terms it was priced with", () => {
    const priced = quotes({ swap: quoted("0.1", dai("20")) })
    const over = (more: Partial<WithdrawQuotes> = {}) =>
      selectWithdrawQuote(typed("20"), { ...priced, ...more }, { wallet: wallet() }).plan()
    const { route } = over()!
    if (route.kind !== "direct") throw new Error("not direct")
    expect(route.reviewed.terms).toMatchObject({
      portal: EXECUTOR.portal,
      executor: EXECUTOR.address,
      withdrawalFee: EXECUTOR.fee,
      withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    })
    expect(route.reviewed.messages.map((m) => m.amountAtomic)).toEqual([dai("20")])
    expect(over({ executor: undefined })).toBeUndefined()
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
    expect(v.pricedTip).toBe(OFFER.proverTip)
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

describe("selectWithdrawQuote: a direct withdrawal of several messages", () => {
  const CARRIED = BigInt(CAPACITY) * NETWORK_MAX
  const TIP = OFFER.proverTip

  const one: WithdrawBalance = { wallet: wallet(true, TIER_LIMIT), txAmountCap: NETWORK_MAX }
  const several: WithdrawBalance = { ...one, capacity: CAPACITY }

  const faster = { ...direct, offer: OFFER }
  const amount = (side: "from" | "to", atomic: bigint, over: Partial<WithdrawState> = {}) =>
    state({
      amount: { text: formatUnits(atomic, DEFAULT_DECIMALS), side, maxed: false },
      ...over,
    })
  const messagesOf = (plan: WithdrawPlan | undefined) =>
    plan?.route.kind === "direct" ? plan.route.reviewed.messages : undefined

  describe.each([
    { speed: "Standard", priced: direct, tip: 0n, between: 1n },
    { speed: "Faster", priced: faster, tip: TIP, between: 2n },
  ])("at $speed", ({ priced, tip, between }) => {
    /** The most one message lands. */
    const lands = NETWORK_MAX - FEE - tip
    /** Lands in one message at Standard, and takes two at Faster. */
    const threshold = NETWORK_MAX - FEE - TIP / 2n
    /** The most all that is carried lands. */
    const landsAll = CARRIED - BigInt(CAPACITY) * FEE - tip

    it.each([
      ["From at the network's maximum", amount("from", NETWORK_MAX), NETWORK_MAX, 1n],
      ["From a cent over it", amount("from", NETWORK_MAX + CENT), NETWORK_MAX + CENT, 2n],
      ["From at all that is carried", amount("from", CARRIED), CARRIED, BigInt(CAPACITY)],
      ["To at the most one message lands", amount("to", lands), NETWORK_MAX, 1n],
      ["To a cent over it", amount("to", lands + CENT), lands + CENT + 2n * FEE + tip, 2n],
      ["To between the speeds", amount("to", threshold), threshold + between * FEE + tip, between],
      ["To in three", amount("to", 2n * NETWORK_MAX), 2n * NETWORK_MAX + 3n * FEE + tip, 3n],
      ["To at the most it lands", amount("to", landsAll), CARRIED, BigInt(CAPACITY)],
    ])("takes one fee line and one tip out of %s", (_case, s, debit, count) => {
      const v = selectWithdrawQuote(s, priced, several)
      const fee = count * FEE + tip
      expect(v).toMatchObject({ feeAtomic: fee, wholeAtomic: fee, reviewFeeAtomic: fee })
      expect(v).toMatchObject({ fundsAtomic: debit, receivedAtomic: debit - fee, tipInFee: tip })

      const plan = v.plan()
      expect(plan).toMatchObject({ burnAtomic: debit, receivedAtomic: debit - fee, proverTip: tip })
      const messages = messagesOf(plan)!
      expect(messages).toHaveLength(Number(count))
      expect(messages.reduce((sum, m) => sum + m.amountAtomic, 0n)).toBe(debit)
      expect(messages.every((m) => m.amountAtomic <= NETWORK_MAX)).toBe(true)
      expect(messages.map((m) => m.proverTipAtomic)).toEqual(
        messages.map((_m, i) => (i === 0 ? tip : 0n)),
      )
    })

    it.each([
      ["the network's maximum", "over all that is carried", TIER_LIMIT, "protocol", undefined],
      ["the account's limit", "at all that is carried", CARRIED, "public", CARRIED],
    ])(
      "plans nothing for a To over the most it lands, and holds it to %s under a ceiling %s",
      (_bound, _case, verifiedCeiling, problem, noticeMaxAtomic) => {
        const s = amount("to", landsAll + CENT)
        const balance = { ...several, verifiedCeiling }
        const last = selectWithdrawQuote(amount("to", landsAll), priced, balance)
        expect(last).toMatchObject({ burnAtomic: CARRIED, problem: undefined, valid: true })
        const v = selectWithdrawQuote(s, priced, balance)
        expect(v).toMatchObject({ receivedAtomic: landsAll + CENT, priced: false, valid: false })
        expect(v).toMatchObject({ problem, noticeMaxAtomic, overspent: false, canMax: true })
        expect(v.plan()).toBeUndefined()
        const most = selectWithdrawQuote(withdrawTransition(s, { type: "max" }), priced, balance)
        expect(most).toMatchObject({ fundsAtomic: CARRIED, problem: undefined, valid: true })
      },
    )
  })

  it("names no more than MAX shows, for a balance with dust under the limit", () => {
    const main = CARRIED - CENT / 2n
    const balance = { ...several, wallet: wallet(true, main), verifiedCeiling: CARRIED }
    const over = amount("to", CARRIED - BigInt(CAPACITY) * FEE + CENT)
    const v = selectWithdrawQuote(over, direct, balance)
    expect(v).toMatchObject({ problem: "public", overspent: false, maxAtomic: main })
    expect(v.noticeMaxAtomic).toBe(CARRIED - CENT)
  })

  it("lands a typed To exactly when its solve started on what was read before", () => {
    const received = NETWORK_MAX + CENT
    const s = amount("to", received, { solve: { from: received + FEE, tries: 0, fee: FEE } })
    const before = selectWithdrawQuote(s, direct, one)
    expect(before.receivedAtomic).toBe(received)
    expect(before.plan()).toBeUndefined()
    const half = { ...several, txAmountCap: NETWORK_MAX / 2n }
    const dearer = { ...direct, executor: { ...EXECUTOR, fee: EXECUTOR.fee + FEE } }
    for (const [priced, balance, fee] of [
      [direct, several, 2n * FEE],
      [direct, half, 3n * FEE],
      [dearer, several, 2n * (2n * FEE)],
      [faster, several, 2n * FEE + TIP],
    ] as const) {
      const v = selectWithdrawQuote(s, priced, balance)
      expect(v).toMatchObject({ receivedAtomic: received, fundsAtomic: received + fee })
      expect(v.plan()?.receivedAtomic).toBe(received)
    }
  })

  it.each([
    ["on a sponsor that carries one", { ...one, capacity: 1 }, NETWORK_MAX],
    ["while the sponsored rail has not said", one, NETWORK_MAX],
    [
      "while the network's maximum is unread",
      { ...several, txAmountCap: undefined },
      PUBLISHED_LIMIT,
    ],
  ])("plans one message and no more %s", (_case, balance, most) => {
    const at = selectWithdrawQuote(amount("from", most), direct, balance)
    expect(messagesOf(at.plan())?.map((m) => m.amountAtomic)).toEqual([most])
    for (const s of [amount("from", most + CENT), amount("to", most)]) {
      const over = selectWithdrawQuote(s, direct, balance)
      expect(over.plan()).toBeUndefined()
      expect(over).toMatchObject({ feeAtomic: FEE, belowFee: false })
    }
  })

  it.each([
    ["one message no larger than its fee", FEE, NETWORK_MAX, direct, FEE],
    ["one message its tip leaves nothing of", FEE + TIP, NETWORK_MAX, faster, FEE + TIP],
    ["two messages, one of them no larger than its fee", 2n * FEE + 1n, FEE + CENT, direct, FEE],
  ])("lands nothing, and names the fee it is under, of %s", (_case, debit, max, priced, fee) => {
    const v = selectWithdrawQuote(amount("from", debit), priced, { ...several, txAmountCap: max })
    expect(v).toMatchObject({
      belowFee: true,
      floorFeeAtomic: fee,
      receivedAtomic: 0n,
      valid: false,
    })
    expect(v.plan()).toBeUndefined()
  })

  /** A network's maximum whose message has no room for the tip beside its fee. */
  const SMALL = FEE + TIP

  it.each([
    ["From in two messages", amount("from", 2n * SMALL), 2n, 2n * TIP],
    ["To in two messages", amount("to", 2n * TIP - CENT), 2n, 2n * TIP - CENT],
    ["To in the one Standard takes", amount("to", TIP), 1n, TIP],
  ])(
    "refuses Faster, whichever speed is picked, where no message has room for its tip: %s",
    (_case, s, count, received) => {
      const standard = withdrawTransition(s, { type: "speed", speed: "standard" })
      for (const picked of [s, standard]) {
        const v = selectWithdrawQuote(picked, faster, { ...several, txAmountCap: SMALL })
        const fee = count * FEE
        expect(v).toMatchObject({ blocked: true, belowFee: false, priced: true })
        expect(v).toMatchObject({ feeAtomic: fee, reviewFeeAtomic: fee })
        const plan = v.plan()
        expect(plan).toMatchObject({ burnAtomic: received + fee, receivedAtomic: received })
        expect(plan).toMatchObject({ speed: "standard", proverTip: 0n })
        expect(messagesOf(plan)?.map((m) => m.proverTipAtomic)).toEqual(
          Array(Number(count)).fill(0n),
        )
      }
    },
  )

  it("keeps Faster on offer while Standard is picked, where a message has room for its tip", () => {
    const s = amount("from", NETWORK_MAX, { speed: "standard" })
    expect(selectWithdrawQuote(s, faster, several)).toMatchObject({ blocked: false, proverTip: 0n })
  })

  /** One message's debit, a cent over what it may be. */
  const OVER = NETWORK_MAX + CENT
  const withGas: Partial<WithdrawState> = {
    history: ["amount", "gas", "review"],
    gasAtomic: dai("5"),
  }

  it.each([
    ["a swap", amount("from", OVER, { route: { chainId: L1, coin: "USDC" } })],
    ["a gas share", amount("from", OVER, withGas)],
    ["a gas share beside a typed To", amount("to", OVER - FEE, withGas)],
    ["a bridge-out", amount("from", OVER, { route: { chainId: BASE, coin: "USDC" } })],
  ])("prices %s the same whatever the sponsor carries", (_case, s) => {
    const priced = { ...direct, gasless: direct.swap }
    const figures = (balance: WithdrawBalance) => {
      const v = selectWithdrawQuote(s, priced, balance)
      const read = Object.entries(v).filter(([, value]) => typeof value !== "function")
      return { ...Object.fromEntries(read), plan: v.plan() }
    }
    expect(figures(one)).toMatchObject({ direct: false, fundsAtomic: OVER })
    expect(figures(several)).toEqual(figures(one))
  })
})
