/**
 * How long a withdrawal takes on this phone. The account's speed quote is timed by its own burns,
 * kept on its database. A flow reads the quote once past the address, shows its standard ETA,
 * holds the review until it answers, offers no Faster tip, and keeps each mined burn's time from
 * confirm to its block.
 */
import { createPace } from "@obsidion/core/cadence"
import { l1ChainIdForNetwork, Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  DEFAULT_BURN_LANDING,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type BurnLanding,
  type FasterWithdrawalQuote,
  type LoadFasterWithdrawal,
  type WithdrawalRecord,
  type WithdrawalSpeedupEstimate,
  type WithdrawPlan,
} from "@obsidion/front-core"
import type { ProverTipQuote } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { failureOf } from "../src/app/failure"
import { openWithdrawFlows, type WithdrawAccount } from "../src/app/withdraw"
import { openWithdrawSpeed, type WithdrawSpeed } from "../src/app/withdrawSpeed"
import { recipientsOf } from "./support/recipients"
import { quotesOf, speedOf } from "./support/withdrawQuotes"

const DAI = 10n ** 18n
const RECIPIENT = "0x00000000000000000000000000000000000000aa"
const L1 = l1ChainIdForNetwork(Network.SANDBOX)

const estimate = (standardEtaSeconds: number): WithdrawalSpeedupEstimate => ({
  epoch: 10 as WithdrawalSpeedupEstimate["epoch"],
  checkpointIndex: 3,
  standardEtaSeconds,
  tippedEtaSeconds: standardEtaSeconds / 2,
  speedupSeconds: standardEtaSeconds / 2,
  worstSpeedupSeconds: standardEtaSeconds / 2,
  confidence: "measured",
  pastTipCutoff: false,
})
const tipQuote = (proverTip: bigint): ProverTipQuote => ({
  proverTip,
  gasPriceWei: 10n ** 9n,
  usdPerEth: 2_500n * 10n ** 8n,
  subsidy: 0n,
})
const quoted = (standardEtaSeconds: number, tip = 0n): FasterWithdrawalQuote => ({
  estimate: estimate(standardEtaSeconds),
  quote: tipQuote(tip),
})

function later<T = void>() {
  let settle!: (value: T) => void
  const promise = new Promise<T>((resolve) => (settle = resolve))
  return { promise, settle }
}

describe("the account's speed quote", () => {
  it("times the next quote by the account's own burns, kept across a relaunch", async () => {
    const db = openDatabase(memoryBackend())
    const landings: BurnLanding[] = []
    const launch = () =>
      openWithdrawSpeed({
        db,
        query: queries({ pace: createPace(), visible: memoryStore(true), now: Date.now }),
        now: Date.now,
        oxideTuple: { read: () => Promise.resolve({} as OxideEnvTuple) },
        speedupEstimator: fixed("speedupEstimator", {
          estimate: (landing: BurnLanding) => {
            landings.push(landing)
            return Promise.resolve(estimate(600))
          },
        }),
        publicClient: {} as never,
        l1ChainId: L1,
        quoteTip: () => Promise.resolve(tipQuote(0n)),
      })
    const first = launch()
    expect((await first.quote.read()).eta).toEqual({ standardSeconds: 600 })
    await first.record(120_000)
    await launch().quote.read()
    expect(landings).toEqual([
      DEFAULT_BURN_LANDING,
      expect.objectContaining({ expected: 120, earliest: 120 }),
    ])
  })
})

let stop = () => {}
afterEach(() => {
  stop()
  stop = () => {}
})

/** A flow over `speed` on 10,000 DAI, whose burn mines after `mining` runs. */
function flowsOver(speed: WithdrawSpeed, now: () => number = Date.now, mining = () => {}) {
  const burned: WithdrawPlan[] = []
  const withdraws = openWithdrawFlows({
    facts: fixed("withdrawFacts", {
      l1ChainId: L1,
      fresh: false,
      routes: [],
      sponsored: true,
      txAmountCap: 1_000_000n * DAI,
    }),
    balance: memoryStore<{ atomic: bigint } | undefined>({ atomic: 10_000n * DAI }).readonly,
    failure: failureOf,
    recipients: () => recipientsOf(),
    now,
  })
  stop = withdraws.state.subscribe(() => {})
  const account: WithdrawAccount = {
    quotes: quotesOf({
      executor: () => Promise.resolve({ fee: DAI / 2n, beneficiary: undefined }),
    }),
    speed,
    prompting: memoryStore(false).readonly,
    async burn(plan, _screener, _onStage, onSent) {
      burned.push(plan)
      onSent({ localId: "wdraw_1" })
      mining()
      return {
        localId: "wdraw_1",
        recipient: plan.recipient,
        phase: "l2_mined",
      } as WithdrawalRecord
    },
  }
  const flow = () => withdraws.state.get()?.flow
  return { withdraws, account, flow, burned }
}

/** The flow on its review of 12.5 DAI to RECIPIENT, once the recipient has cleared. */
async function reviewed({ withdraws, account, flow }: ReturnType<typeof flowsOver>) {
  const { flowId } = await withdraws.open({ recipient: RECIPIENT, atAmount: true }, account)
  await vi.waitFor(() => expect(flow()?.view.canMax).toBe(true))
  withdraws.event(flowId, { type: "typed", text: "12.5", side: "from" })
  withdraws.event(flowId, { type: "review" })
  await vi.waitFor(() => expect(flow()?.recipient?.screening.status).toBe("compliant"))
  return flowId
}

describe("a withdraw flow's ETA", () => {
  it("reads the speed quote once past the address, and holds the review until it answers", async () => {
    const answer = later<FasterWithdrawalQuote>()
    let asked = 0
    const page = flowsOver(
      speedOf({
        load: () => {
          asked += 1
          return answer.promise
        },
      }),
    )
    const { flowId } = await page.withdraws.open({}, page.account)
    await vi.waitFor(() => expect(page.flow()?.view.canMax).toBe(true))
    expect({ asked, eta: page.flow()?.view.etaMinutes }).toEqual({ asked: 0, eta: undefined })
    page.withdraws.event(flowId, { type: "choose", recipient: RECIPIENT, then: "amount" })
    page.withdraws.event(flowId, { type: "typed", text: "12.5", side: "from" })
    page.withdraws.event(flowId, { type: "review" })
    await vi.waitFor(() => expect(page.flow()?.recipient?.screening.status).toBe("compliant"))
    expect({ asked, valid: page.flow()?.view.valid, eta: page.flow()?.view.etaMinutes }).toEqual({
      asked: 1,
      valid: false,
      eta: undefined,
    })
    answer.settle(quoted(600))
    await vi.waitFor(() => expect(page.flow()?.view).toMatchObject({ etaMinutes: 10, valid: true }))
  })

  it.each<{ quote: string; load: LoadFasterWithdrawal; etaMinutes?: number }>([
    {
      quote: "a quote with a Faster tip",
      load: () => Promise.resolve(quoted(1_200, DAI / 10n)),
      etaMinutes: 20,
    },
    { quote: "a failed quote", load: () => Promise.reject(new WalletError("timeout")) },
  ])("burns a Standard plan at the standard ETA on $quote", async ({ load, etaMinutes }) => {
    const page = flowsOver(speedOf({ load }))
    const flowId = await reviewed(page)
    await vi.waitFor(() => expect(page.flow()?.view.valid).toBe(true))
    await page.withdraws.withdraw(flowId)
    const [plan] = page.burned
    expect({
      shown: page.flow()?.view.etaMinutes,
      speed: plan?.speed,
      proverTip: plan?.proverTip,
      etaMinutes: plan?.etaMinutes,
    }).toEqual({ shown: etaMinutes, speed: "standard", proverTip: 0n, etaMinutes })
  })

  it("drops an ETA two refreshes old and holds the review again, with nothing else moving", async () => {
    let at = 1_800_000_000_000
    const now = () => at
    const load = () => Promise.resolve(quoted(600))
    const speed = speedOf({ load, page: { pace: createPace(), visible: memoryStore(true), now } })
    const page = flowsOver(speed, now)
    await reviewed(page)
    await vi.waitFor(() => expect(page.flow()?.view).toMatchObject({ etaMinutes: 10, valid: true }))
    at += 61_000
    await vi.waitFor(() => expect(page.flow()?.view.valid).toBe(false), { timeout: 3_000 })
    expect(page.flow()?.view.etaMinutes).toBeUndefined()
  })

  it("keeps how long a mined burn took from confirm to its block", async () => {
    let at = 1_800_000_000_000
    const now = () => at
    const kept: number[] = []
    const speed = speedOf({ kept, page: { pace: createPace(), visible: memoryStore(true), now } })
    const page = flowsOver(speed, now, () => (at += 150_000))
    const flowId = await reviewed(page)
    await vi.waitFor(() => expect(page.flow()?.view.valid).toBe(true))
    await page.withdraws.withdraw(flowId)
    await vi.waitFor(() => expect(kept).toEqual([150_000]))
  })
})
