// @vitest-environment node
/**
 * The withdraw Coordinator on fakes, as a platform with no L1 wallet and no analytics runs it: open,
 * address, amount, review, then submit.
 */
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { getAddress, parseUnits } from "viem"
import { describe, expect, it } from "vitest"
import { passThroughScreener } from "../../src/core/services/screening/PredicateScreeningService"
import type { BalanceView } from "../../src/engine/balances"
import {
  openWithdrawFlow,
  withdrawInitial,
  type SentRecord,
  type WithdrawFlowDeps,
  type WithdrawInputs,
} from "../../src/engine/withdrawFlow"
import type { WithdrawalQuoteState } from "../../src/engine/withdrawQuote"
import {
  selectWithdrawQuote,
  type WithdrawPlan,
  type WithdrawQuotes,
} from "../../src/engine/withdrawQuoteView"

const RECIPIENT = getAddress(`0x${"11".repeat(20)}`)
const dai = (amount: string) => parseUnits(amount, 18)
const BURN_MS = 1500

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

/** DAI straight to the recipient for a 10 cent fee. */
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
  routes: [],
  ethCoins: ["DAI"],
  gasOffered: false,
  contract: false,
  hasEth: false,
  fresh: false,
  cleared: true,
  speedLoading: false,
  limitProblem: () => undefined,
  swap: DIRECT,
  gasless: DIRECT,
  bridge: { status: "idle" },
}

function harness() {
  const burned: WithdrawPlan[] = []
  const saved: string[] = []
  const recorded: number[] = []
  const reported: (number | undefined)[] = []
  const windows = new Set<AbortController>()
  const deps: WithdrawFlowDeps = {
    initial: withdrawInitial({}, 1),
    async send(plan, _screener, onStage): Promise<SentRecord> {
      onStage("building")
      onStage("proving")
      burned.push(plan)
      onStage("submitting")
      return {
        localId: "w1",
        phase: "l2_mined",
        rawAmount: plan.burnAtomic.toString(),
        tokenDecimals: 18,
      }
    },
    auth: {
      beginSigning() {
        const window = new AbortController()
        windows.add(window)
        return window
      },
      endSigning: (window) => void windows.delete(window),
    },
    saveRecipient: async (plan) => void saved.push(plan.recipient),
    recordBurn: async (ms) => void recorded.push(ms),
    bridgeOutQuote: () => {
      throw new Error("no bridge-out on this route")
    },
    swapQuote: () => {
      throw new Error("no swap on this route")
    },
    stopwatch: () => () => BURN_MS,
    analytics: {
      confirmed() {},
      submitted: (_record, durationMs) => void reported.push(durationMs),
      failed() {},
    },
    reportError() {},
  }
  const balance = { wallet: WALLET }
  const inputs = (): WithdrawInputs => ({
    view: selectWithdrawQuote(flow.state.get(), QUOTES, balance),
    quotes: QUOTES,
    balance,
    screener: passThroughScreener,
    network: "Ethereum",
    etherfiCash: false,
    saved: [],
    outcome: { start() {}, updateStage() {}, finish() {}, cancel() {} },
    handOff: { current: null },
    openPicker: () => {},
    pickerShown: () => false,
    onClose: () => {},
  })
  const flow = openWithdrawFlow(deps, inputs)
  flow.start(new AbortController().signal)
  return { flow, burned, saved, recorded, reported, windows }
}

describe("openWithdrawFlow on fakes", () => {
  it("walks open, address, amount and review, then burns the plan and lands on its status", async () => {
    const { flow, burned, saved, recorded, reported, windows } = harness()
    expect(flow.state.get().history).toEqual(["address"])

    flow.choose({ recipient: RECIPIENT }, "amount")
    flow.typed("20", "from")
    flow.enterReview()
    expect(flow.state.get()).toMatchObject({
      history: ["address", "amount", "review"],
      chosen: { recipient: RECIPIENT },
      amount: { text: "20", side: "from" },
      review: { feeAtomic: dai("0.1"), changed: false },
    })

    await flow.submit()
    const s = flow.state.get()
    expect(burned).toEqual([
      expect.objectContaining({
        recipient: RECIPIENT,
        amountAtomic: dai("20"),
        burnAtomic: dai("20"),
        receivedAtomic: dai("19.9"),
        route: expect.objectContaining({ kind: "direct" }),
      }),
    ])
    expect(s.history.at(-1)).toBe("status")
    expect(s.sent?.localId).toBe("w1")
    expect(s.stage).toBeUndefined()
    expect(saved).toEqual([RECIPIENT])
    expect(recorded).toEqual([BURN_MS])
    expect(reported).toEqual([BURN_MS])
    expect(windows.size).toBe(0)
  })

  it("connects no wallet and keeps the recipient when the platform has none", async () => {
    const { flow } = harness()
    flow.choose({ recipient: RECIPIENT }, "amount")
    await expect(flow.connectWallet()).resolves.toBeUndefined()
    flow.walletPicked()
    expect(flow.state.get().chosen).toEqual({ recipient: RECIPIENT })
  })
})
