/** The withdraw flow's commands: the burn and its cancel, and the To→From solve. */
import { testErrors } from "../../support/errors"
import { describe, expect, it } from "vitest"
import { getAddress, parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import {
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
  selectWithdrawQuote,
  type WithdrawPlan,
  type WithdrawQuotes,
} from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { openL1Wallet } from "../../../src/session/l1Wallet"
import { testPlatform, testWagmi } from "../../support/page"
import { answered, testQuery } from "../../support/query"
import { DISCONNECTED, fakeL1Wallet } from "../../support/fakeL1Wallet"

const RECIPIENT = getAddress(`0x${"11".repeat(20)}`)
const BASE = 8453
const USDC = bridgeOutDecimals("USDC", BASE)
const dai = (amount: string) => parseUnits(amount, 18)
/** What a bridge-out of any amount costs: 60 cents. */
const BRIDGE_COST = dai("0.6")

const WALLET: BalanceView = {
  main: { atomic: dai("500") },
  readThisSession: true,
  readTokens: new Set(),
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
          minDeposit: 0n,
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
          withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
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
  quotes: WithdrawQuotes = QUOTES,
) {
  const saved: WithdrawPlan[] = []
  const auth = fakeAuth()
  const bridge = bridgeQuotes()
  let closed = 0
  let wallet = 0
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
    executorTerms: answered({ fee: dai("0.1") - WITHDRAW_RELAYER_TIP }),
    ...over,
  }
  const balance = { wallet: WALLET }
  const inputs = (): WithdrawInputs => ({
    view: selectWithdrawQuote(flow.state.get(), quotes, balance),
    quotes,
    balance,
    screener: passThroughScreener,
    network: "Ethereum",
    etherfiCash: false,
    saved: [],
    outcome: { start() {}, updateStage() {}, finish() {}, cancel() {} },
    handOff: { current: null },
    onClose: () => void closed++,
    toWallet: () => void wallet++,
  })
  const flow = openWithdrawFlow(deps, inputs)
  const shown = new AbortController()
  flow.start(shown.signal)
  return { flow, saved, auth, bridge, closed: () => closed, wallet: () => wallet }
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
    const { flow, auth, closed, wallet } = harness(atReview(), { send: gateway.send })
    const submitting = flow.submit()
    expect(flow.state.get().stage).toBe("building")
    flow.close()
    release()
    await submitting
    expect(gateway.burned).toEqual([])
    expect(flow.state.get()).toMatchObject({ closed: true, stage: undefined })
    expect(closed()).toBe(1)
    expect(wallet()).toBe(0)
    expect(auth.open.size).toBe(0)
  })

  it("closes once the passkey is done, and the burn runs on", async () => {
    let release = () => {}
    const hold = new Promise<void>((resolve) => (release = resolve))
    const gateway = fakeGateway({ hold })
    const { flow, closed, wallet } = harness(atReview(), { send: gateway.send })
    const submitting = flow.submit()
    flow.beat("signing")
    expect(closed()).toBe(0)
    flow.beat("proving")
    expect(closed()).toBe(1)
    expect(wallet()).toBe(1)
    expect(flow.state.get().closed).toBe(true)
    release()
    await submitting
    expect(gateway.burned).toHaveLength(1)
    flow.beat("proving")
    expect(closed()).toBe(1)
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
      {
        ...QUOTES,
        offer: {
          proverTip: dai("0.4"),
          standardEtaSeconds: 1800,
          tippedEtaSeconds: 480,
          worstSpeedupSeconds: 1320,
          measured: true,
        },
      },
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

  it("solves a direct To whose first guess falls under the new speed's fee", async () => {
    const { flow } = atStandard()
    flow.typed("0.2", "to")
    await expect
      .poll(() => flow.state.get().solve)
      .toMatchObject({ from: dai("0.3"), fee: dai("0.1") })
    // The guess at Standard's fee is 0.3, under Fast's 0.5.
    flow.speed("faster")
    await expect
      .poll(() => flow.state.get().solve)
      .toMatchObject({ from: dai("0.7"), fee: dai("0.5") })
  })

  it("keeps a typed DAI To at the flat fee when a gas share's quote prices its own tip", async () => {
    const asked: SwapKey[] = []
    const swapQuote = testQuery()<[SwapKey], SwapQuote>("swapQuote", {
      load: async (key) => {
        asked.push(key)
        const { withdrawalFee } = DIRECT.fee!
        const swapRelayerTip = dai("0.9")
        return {
          fee: {
            withdrawalFee,
            withdrawalRelayerTip: 0n,
            swapRelayerTip,
            proverTip: 0n,
            floorAtomic: withdrawalFee + swapRelayerTip,
          },
          estimate: { amountOut: dai("20"), decimals: 18 },
        }
      },
    })
    const { flow } = harness(
      withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1),
      { swapQuote },
      { ...QUOTES, gasOffered: true },
    )
    flow.typed("20", "to")
    await expect.poll(() => flow.state.get().solve?.fee).toBe(dai("0.1"))
    flow.go("gas")
    const { gasAtomic } = flow.state.get()
    expect(gasAtomic).toBeGreaterThan(0n)
    const key: SwapKey = {
      source: "active",
      output: "DAI",
      amountAtomic: dai("20.1") + gasAtomic,
      recipient: RECIPIENT,
      proverTip: 0n,
      daiForGas: gasAtomic,
    }
    const quote = flow.swapQuote(key)
    const off = quote.subscribe(() => {})
    await expect.poll(() => quote.get().status).toBe("ready")
    // A new speed solves again with the gas share picked.
    flow.speed("faster")
    await new Promise((resolve) => setTimeout(resolve, 20))
    off()
    expect(flow.state.get().solve).toMatchObject({ from: dai("20.1"), fee: dai("0.1") })
    expect(asked).toEqual([key])
  })
})
