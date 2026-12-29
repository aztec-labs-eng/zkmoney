/** The withdraw flow's commands: the burn and its cancel, and the To→From solve. */
import { testErrors } from "../../support/errors"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getAddress, parseUnits, toFunctionSelector, toHex } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import type { WithdrawalExecutor } from "@obsidion/sdk"
import {
  directQuote,
  passThroughScreener,
  type BalanceView,
  type SwapQuote,
  type WithdrawalQuoteState,
  type SwapKey,
} from "@obsidion/front-core"
import {
  openWithdrawFlow,
  withdrawInitial,
  type SentRecord,
  type WithdrawFlowDeps,
  type WithdrawInputs,
} from "@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow"
import type { WithdrawState } from "@obsidion/wallet-features/flows/withdraw/withdrawTransition"
import {
  bridgeOutDecimals,
  type BridgeOutAnswer,
  type BridgeOutAsk,
  type BridgeOutChain,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import type { WithdrawStage } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import {
  GAS_CHIPS,
  selectWithdrawQuote,
  type WithdrawBalance,
  type WithdrawPlan,
  type WithdrawQuotes,
} from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { DEMO_OXIDE_DEPLOYMENT, DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { createL1RpcHandler, installL1RpcStub } from "../../../src/dev/fakeL1Rpc"
import { openL1Wallet } from "../../../src/session/l1Wallet"
import { defaultConfig, testPlatform, testWagmi } from "../../support/page"
import { testPageChain } from "../../support/pageChain"
import { answered, testChain, testQuery } from "../../support/query"
import { DISCONNECTED, fakeL1Wallet } from "../../support/fakeL1Wallet"
import { LIMIT } from "../../support/publicLimit"

const RECIPIENT = getAddress(`0x${"11".repeat(20)}`)
const BASE = 8453
const USDC = bridgeOutDecimals("USDC", BASE)
const dai = (amount: string) => parseUnits(amount, 18)
/** What a bridge-out of any amount costs: 60 cents. */
const BRIDGE_COST = dai("0.6")

const WALLET: BalanceView = {
  main: { atomic: dai("500") },
  readThisSession: true,
  known: true,
  syncing: false,
  progress: null,
  readAt: undefined,
  token: null,
  anchor: undefined,
}
const ROUTE: BridgeOutChain = {
  provider: "across",
  l2Token: `0x${"0b".repeat(32)}`,
  chain: { chainId: BASE, name: "Base", etaMinutes: 3 },
  tokens: [{ symbol: "USDC", address: getAddress(`0x${"22".repeat(20)}`) }],
}
const DIRECT: WithdrawalQuoteState = {
  status: "ready",
  fee: {
    withdrawalFee: dai("0.1") - WITHDRAW_RELAYER_TIP,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    swapRelayerTip: 0n,
    proverTip: 0n,
    floorAtomic: dai("0.1"),
  },
  estimate: { amountOut: dai("20"), decimals: 18 },
}
const EXECUTOR = {
  kind: "plain" as const,
  address: getAddress(`0x${"e7".repeat(20)}`),
  portal: getAddress(`0x${"70".repeat(20)}`),
  fee: dai("0.1") - WITHDRAW_RELAYER_TIP,
} satisfies WithdrawalExecutor
const QUOTES: WithdrawQuotes = {
  l1ChainId: 1,
  l1Name: "Ethereum",
  routes: [ROUTE],
  ethCoins: ["DAI"],
  gasOffered: false,
  contract: false,
  hasEth: false,
  fresh: false,
  cleared: true,
  speedLoading: false,
  swap: DIRECT,
  gasless: DIRECT,
  bridge: { status: "idle" },
  executor: EXECUTOR,
}

const OFFER = {
  proverTip: dai("0.4"),
  standardEtaSeconds: 1800,
  tippedEtaSeconds: 480,
  worstSpeedupSeconds: 1320,
  measured: true,
}

/** The bridge quote: what lands is the amount less {@link BRIDGE_COST}, in USDC. */
const bridgeQuotes = () => {
  const asked: bigint[] = []
  /** What the next quote costs. */
  const market = { cost: BRIDGE_COST }
  const query = testQuery()<[BridgeOutAsk], BridgeOutAnswer>("bridgeOutQuote", {
    load: async (ask) => {
      asked.push(ask.amount)
      return {
        quote: {
          acrossFee: 0n,
          minReceived: (ask.amount - market.cost) / 10n ** BigInt(18 - USDC),
          tip: {
            relayerTip: 0n,
            minPayout: 0n,
            gasUsed: 0n,
            maxFeePerGas: 0n,
            tokenWeiPerEth: 0n,
            baseFee: 0n,
            priorityFee: 0n,
          },
          withdrawalFee: dai("0.05"),
          proverTip: ask.proverTip,
        },
      }
    },
    stale: 0,
  })
  return { query, asked, market }
}

/** A gateway that records what it burned once past `proving`, or throws what `fail` names. */
function fakeGateway(opts: { fail?: unknown; hold?: Promise<void> } = {}) {
  const burned: WithdrawPlan[] = []
  const send = async (
    plan: WithdrawPlan,
    _screener: unknown,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<SentRecord> => {
    onStage("building")
    await opts.hold
    if (opts.fail) throw opts.fail
    onStage("proving")
    burned.push(plan)
    onStage("submitting")
    return {
      localId: "w1",
      phase: "l2_mined",
      rawAmount: plan.burnAtomic.toString(),
      tokenDecimals: 18,
    }
  }
  return { send, burned }
}

/** Signing windows the flow holds open. */
function fakeAuth() {
  const open = new Set<AbortController>()
  return {
    open,
    beginSigning() {
      const window = new AbortController()
      open.add(window)
      return window
    },
    endSigning(window: AbortController) {
      open.delete(window)
    },
  }
}

function harness(
  initial: WithdrawState,
  over: Partial<WithdrawFlowDeps> = {},
  quotes: () => WithdrawQuotes = () => QUOTES,
  balance: () => WithdrawBalance = () => ({ wallet: WALLET }),
) {
  const saved: WithdrawPlan[] = []
  const auth = fakeAuth()
  const bridge = bridgeQuotes()
  let closed = 0
  const deps: WithdrawFlowDeps = {
    initial,
    send: fakeGateway().send,
    auth,
    passkey: { isCancelled: isPasskeyCancelled },
    platform: testPlatform(),
    now: () => 0,
    saveRecipient: async (plan) => void saved.push(plan),
    recordBurn: async () => {},
    l1Wallet: openL1Wallet({ wagmi: testWagmi, report: testErrors().report }),
    bridgeOutQuote: bridge.query,
    swapQuote: testQuery()<[SwapKey], SwapQuote>("swapQuote", {
      load: async () => {
        throw new WalletError("unknown", "no swap here")
      },
    }),
    executorTerms: answered(EXECUTOR),
    capacity: null,
    ...over,
  }
  const inputs = (): WithdrawInputs => ({
    view: selectWithdrawQuote(flow.state.get(), quotes(), balance()),
    quotes: quotes(),
    balance: balance(),
    screener: passThroughScreener,
    network: "Ethereum",
    etherfiCash: false,
    saved: [],
    outcome: { start() {}, updateStage() {}, finish() {}, cancel() {} },
    handOff: { current: null },
    onClose: () => void closed++,
  })
  const flow = openWithdrawFlow(deps, inputs)
  const shown = new AbortController()
  flow.start(shown.signal)
  return { flow, saved, auth, bridge, view: () => inputs().view, closed: () => closed }
}

/** At the review with 20 DAI typed to RECIPIENT on the direct route. */
const atReview = (): WithdrawState => ({
  ...withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1),
  history: ["address", "amount", "review"],
  amount: { text: "20", side: "from", maxed: false },
  review: { feeAtomic: dai("0.1"), changed: false },
})

describe("openWithdrawFlow: a wallet the picker connects", () => {
  const ANOTHER = getAddress(`0x${"33".repeat(20)}`)
  /** At the amount step for RECIPIENT, with the picker up for another wallet. */
  function picking() {
    const l1 = fakeL1Wallet()
    const { flow } = harness(withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1), {
      l1Wallet: l1.wallet,
    })
    l1.view.set({ ...DISCONNECTED, pickerOpen: true })
    flow.walletPicked()
    return { flow, l1 }
  }

  it("becomes the recipient when it connects while the picker is up", () => {
    const { flow, l1 } = picking()
    l1.connect(ANOTHER)
    expect(flow.state.get().chosen?.recipient).toBe(ANOTHER)
  })

  it("is not the recipient once the picker closed before it connected", () => {
    const { flow, l1 } = picking()
    l1.set({ pickerOpen: false })
    l1.connect(ANOTHER)
    expect(flow.state.get().chosen?.recipient).toBe(RECIPIENT)
  })
})

describe("openWithdrawFlow: submit", () => {
  it("burns the review's plan, lands on the status with its record, and saves the recipient", async () => {
    const gateway = fakeGateway()
    const { flow, saved, auth } = harness(atReview(), { send: gateway.send })
    await flow.submit()
    const s = flow.state.get()
    expect(gateway.burned).toHaveLength(1)
    expect(gateway.burned[0]).toMatchObject({ amountAtomic: dai("20"), burnAtomic: dai("20") })
    expect(s.history.at(-1)).toBe("status")
    expect(s.sent?.localId).toBe("w1")
    expect(s.stage).toBeUndefined()
    expect(saved.map((p) => p.recipient)).toEqual([RECIPIENT])
    expect(auth.open.size).toBe(0)
  })

  it("returns to the review with the failure's code, the signing window closed", async () => {
    const gateway = fakeGateway({ fail: new WalletError("withdrawal.failed", "test") })
    const { flow, saved, auth } = harness(atReview(), { send: gateway.send })
    await flow.submit()
    const s = flow.state.get()
    expect(s.history.at(-1)).toBe("review")
    expect(s.failure).toBe("withdrawal.failed")
    expect(saved).toEqual([])
    expect(auth.open.size).toBe(0)
  })

  it("returns to the review with no failure when the passkey prompt is dismissed", async () => {
    const dismissed = new DOMException("dismissed", "NotAllowedError")
    const { flow } = harness(atReview(), { send: fakeGateway({ fail: dismissed }).send })
    await flow.submit()
    const s = flow.state.get()
    expect(s.history.at(-1)).toBe("review")
    expect(s.failure).toBeUndefined()
  })

  it("cancels a burn closed while it builds, before anything is burned", async () => {
    let release = () => {}
    const hold = new Promise<void>((resolve) => (release = resolve))
    const gateway = fakeGateway({ hold })
    const { flow, auth, closed } = harness(atReview(), { send: gateway.send })
    const submitting = flow.submit()
    expect(flow.state.get().stage).toBe("building")
    flow.close()
    release()
    await submitting
    expect(gateway.burned).toEqual([])
    expect(flow.state.get()).toMatchObject({ closed: true, stage: undefined })
    expect(closed()).toBe(1)
    expect(auth.open.size).toBe(0)
  })

  /** A burn whose passkey prompt was answered, held before it proves. */
  function signed() {
    let release = () => {}
    const hold = new Promise<void>((resolve) => (release = resolve))
    const gateway = fakeGateway({ hold })
    const h = harness(atReview(), { send: gateway.send })
    const submitting = h.flow.submit()
    h.flow.beat("signing")
    h.flow.beat("proving")
    const proven = () => {
      release()
      return submitting
    }
    return { ...h, gateway, proven }
  }

  it("closes once the passkey is done and the burn proves, and the burn runs on", async () => {
    const { flow, closed, gateway, proven } = signed()
    expect(closed()).toBe(0)
    await proven()
    expect(closed()).toBe(1)
    expect(flow.state.get().closed).toBe(true)
    expect(gateway.burned).toHaveLength(1)
    flow.beat("proving")
    expect(closed()).toBe(1)
  })
})

describe("openWithdrawFlow: a review on an executor fee L1 no longer takes", () => {
  afterEach(() => vi.unstubAllGlobals())

  const feeOf = ({ route }: WithdrawPlan) =>
    route.kind === "direct" ? route.reviewed.terms.withdrawalFee : undefined

  /** The review of a direct 20 DAI over the page's own chain; a send on another fee than L1's is refused. */
  async function reviewed(l1: { fee: bigint }, refusal: ErrorCode) {
    const answer = createL1RpcHandler(defaultConfig.l1ChainId, Date.now)
    // The stub below replaces fetch: this has it put back after the test.
    vi.stubGlobal("fetch", globalThis.fetch)
    installL1RpcStub(defaultConfig.l1RpcUrl, async (method, params) => {
      const { data } = (params?.[0] ?? {}) as { data?: string }
      return data === toFunctionSelector("FEE()")
        ? toHex(l1.fee, { size: 32 })
        : answer(method, params)
    })
    const { activeWithdrawalExecutor: executorTerms } = testPageChain(defaultConfig, testChain(), {
      tuple: { ...DEMO_OXIDE_TUPLE, stablecoinWithdrawalExecutor: EXECUTOR.address },
      deployment: DEMO_OXIDE_DEPLOYMENT,
    })
    await executorTerms.read()
    const gateway = fakeGateway()
    const send: WithdrawFlowDeps["send"] = async (plan, ...rest) => {
      if (feeOf(plan) !== l1.fee) throw new WalletError(refusal)
      return gateway.send(plan, ...rest)
    }
    const quotes = (): WithdrawQuotes => {
      const read = executorTerms.get()
      const direct = directQuote(read, 0n, dai("20"))
      const executor = read.status === "ready" ? read.value : undefined
      return { ...QUOTES, executor, swap: direct, gasless: direct }
    }
    return { ...harness(atReview(), { executorTerms, send }, quotes), ...gateway, executorTerms }
  }

  it.each([
    ["the withdrawal changed", "deposit.feeChanged", EXECUTOR.fee + 1n, [EXECUTOR.fee + 1n]],
    ["the fee outgrew its amount", "withdraw.bridgeBelowFloor", dai("20"), []],
  ] as const)(
    "reads the fee again when %s, and the next try is made on it",
    async (_case, code, fee, sent) => {
      const l1 = { fee: EXECUTOR.fee }
      const { flow, burned, executorTerms } = await reviewed(l1, code)
      l1.fee = fee
      await flow.submit()
      expect(flow.state.get()).toMatchObject({ failure: code, closed: false })
      expect((await executorTerms.read()).fee).toBe(fee)
      await flow.submit()
      expect(burned.map(feeOf)).toEqual(sent)
    },
  )

  it("reads again how many messages a withdrawal carries when L1 would refuse one", async () => {
    const carries = [2, 1]
    const capacity = testQuery()<[], number>("withdrawalCapacity", {
      load: async () => carries.shift()!,
    })()
    expect(await capacity.read()).toBe(2)
    const send = async () => {
      throw new WalletError("withdraw.overNetworkMax")
    }
    await harness(atReview(), { capacity, send }).flow.submit()
    await expect.poll(() => capacity.get()).toMatchObject({ status: "ready", value: 1 })
  })
})

/** At the review of 20 DAI to RECIPIENT on Base in USDC, its bridge quote read. */
async function atBridgeReview(over: Partial<WithdrawFlowDeps> = {}) {
  const initial: WithdrawState = {
    ...atReview(),
    route: { chainId: BASE, coin: "USDC" },
    review: { feeAtomic: undefined, changed: false },
  }
  const h = harness(initial, over)
  const ask = selectWithdrawQuote(initial, QUOTES, { wallet: WALLET }).bridgeAsk!
  const reviewed = await h.flow.bridgeQuote(ask).read()
  return { ...h, reviewed: reviewed.quote! }
}

/** What lands in USDC when `cost` DAI of 20 goes to the bridge. */
const landed = (cost: bigint) => (dai("20") - cost) / 10n ** BigInt(18 - USDC)

describe("openWithdrawFlow: bridge-out send", () => {
  it("burns the quote read at the send when it lands within the tolerance", async () => {
    const gateway = fakeGateway()
    const { flow, bridge, reviewed } = await atBridgeReview({ send: gateway.send })
    expect(reviewed.minReceived).toBe(landed(BRIDGE_COST))
    bridge.market.cost = dai("0.65")
    await flow.submit()
    const burned = gateway.burned[0]?.route
    expect(burned?.kind === "bridge" && burned.choice.quote.minReceived).toBe(landed(dai("0.65")))
    expect(flow.state.get().history.at(-1)).toBe("status")
  })

  it("burns nothing when the send's quote lands worse, and the review shows it as a changed fee", async () => {
    const gateway = fakeGateway()
    const { flow, bridge, auth } = await atBridgeReview({ send: gateway.send })
    bridge.market.cost = dai("1")
    await flow.submit()
    const s = flow.state.get()
    expect(gateway.burned).toEqual([])
    expect(s.history.at(-1)).toBe("review")
    expect(s.review).toMatchObject({ feeAtomic: dai("1"), changed: true })
    expect(s.bridge?.answer.quote?.minReceived).toBe(landed(dai("1")))
    expect(s.failure).toBeUndefined()
    expect(auth.open.size).toBe(0)
  })
})

describe("openWithdrawFlow: the gas share the review keeps", () => {
  const TO = "10"
  const [NONE, ONE_DOLLAR, SHARE] = GAS_CHIPS as [bigint, bigint, bigint]
  /** Covers To, its fee at Standard and the share. */
  const COVERED = { ...WALLET, main: { atomic: dai(TO) + DIRECT.fee!.floorAtomic + SHARE } }

  it.each([
    ["has ETH", true, NONE],
    ["has none", false, ONE_DOLLAR],
  ])("is the one the gas step fell back to, for a recipient who %s", (_case, hasEth, kept) => {
    let priced: WithdrawQuotes = { ...QUOTES, gasOffered: true, hasEth }
    const { flow, view } = harness(
      {
        ...withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1),
        history: ["address", "amount", "gas"],
        amount: { text: TO, side: "to", maxed: false },
        gasAtomic: SHARE,
      },
      {},
      () => priced,
      () => ({ wallet: COVERED }),
    )
    expect(view()).toMatchObject({ chipAtomic: SHARE, overspent: false })
    priced = { ...priced, offer: OFFER }
    expect(view()).toMatchObject({ chipAtomic: kept, overspent: false })
    flow.enterReview()
    expect(view()).toMatchObject({ step: "review", gasAtomic: kept, overspent: false })
  })
})

describe("openWithdrawFlow: MAX under the review", () => {
  const holding = (atomic: bigint) => ({ ...WALLET, main: { atomic } })
  const PUBLISHED = parseUnits(String(LIMIT), DEFAULT_DECIMALS)
  const TIER = 4n * PUBLISHED
  const UNVERIFIED = { wallet: holding(2n * TIER), txAmountCap: PUBLISHED, capacity: 4 }
  const VERIFIED = { ...UNVERIFIED, verifiedCeiling: TIER }

  /** The review of MAX as `opened` gives it; `reads` changes what the screen has read since. */
  function reviewed(opened: WithdrawBalance) {
    let read = opened
    const { send, burned } = fakeGateway()
    const amount = withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1)
    const { flow, view } = harness(amount, { send }, undefined, () => read)
    flow.max()
    flow.enterReview()
    return { flow, view, burned, reads: (moved: WithdrawBalance) => void (read = moved) }
  }

  it.each([
    ["a verified limit lands", VERIFIED],
    ["more funds land", { wallet: holding(dai("50")) }, { wallet: holding(dai("20")) }],
  ])(
    "sends the amount shown when %s",
    async (_case, moved, opened: WithdrawBalance = UNVERIFIED) => {
      const { flow, view, burned, reads } = reviewed(opened)
      const { fundsAtomic: amountAtomic, burnAtomic, receivedAtomic } = view()
      reads(moved)
      expect(view()).toMatchObject({ fundsAtomic: amountAtomic, burnAtomic, receivedAtomic })
      expect(view().valid).toBe(true)
      await flow.submit()
      expect(burned).toMatchObject([{ amountAtomic, burnAtomic, receivedAtomic }])
    },
  )

  it("is live again on going back", () => {
    const { flow, view, reads } = reviewed(UNVERIFIED)
    reads(VERIFIED)
    flow.back()
    expect(view().fundsAtomic).toBe(TIER)
  })

  it("is refused once the balance no longer covers it", () => {
    const { view, reads } = reviewed(UNVERIFIED)
    reads({ ...UNVERIFIED, wallet: holding(PUBLISHED - 1n) })
    expect(view()).toMatchObject({ burnAtomic: PUBLISHED, overspent: true, valid: false })
  })

  it("is refused over a lower limit, and the maximum taken there instead is held too", () => {
    const { flow, view, reads } = reviewed(VERIFIED)
    reads(UNVERIFIED)
    expect(view()).toMatchObject({ burnAtomic: TIER, problem: "public", valid: false })
    flow.max()
    for (const read of [UNVERIFIED, VERIFIED]) {
      reads(read)
      expect(view()).toMatchObject({ burnAtomic: PUBLISHED, problem: undefined, valid: true })
    }
  })
})

describe("openWithdrawFlow: solve", () => {
  it("solves From for a typed To by pricing each guess on the bridge", async () => {
    const initial: WithdrawState = {
      ...withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1),
      route: { chainId: BASE, coin: "USDC" },
    }
    const { flow, bridge } = harness(initial)
    flow.typed("99.4", "to")
    await expect.poll(() => flow.state.get().solve?.tries).toBe(1)
    await expect.poll(() => bridge.asked.length).toBe(2)
    // The first guess is To plus the fixed fee; the second lands within a cent of To.
    expect(bridge.asked[0]).toBe(dai("99.5"))
    expect(flow.state.get().solve?.from).toBe(dai("100"))
  })

  const atStandard = () =>
    harness(
      { ...withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1), speed: "standard" },
      {},
      () => ({ ...QUOTES, offer: OFFER }),
    )

  it("solves a typed To again at the speed picked, pricing the direct fee at its tip", async () => {
    const { flow } = atStandard()
    flow.typed("20", "to")
    await expect
      .poll(() => flow.state.get().solve)
      .toMatchObject({ from: dai("20.1"), fee: dai("0.1") })
    // The last render's quote was priced without the tip; the solve prices Fast's own.
    flow.speed("faster")
    await expect
      .poll(() => flow.state.get().solve)
      .toMatchObject({ from: dai("20.5"), fee: dai("0.5") })
  })

  it("solves a direct To typed before the screen has its fee", async () => {
    const { flow } = harness(
      withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1),
      {},
      () => ({
        ...QUOTES,
        swap: { status: "loading" },
        gasless: { status: "loading" },
        executor: undefined,
      }),
    )
    flow.typed("20", "to")
    await expect
      .poll(() => flow.state.get().solve)
      .toMatchObject({ from: dai("20.1"), fee: dai("0.1") })
  })
})
