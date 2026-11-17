/**
 * How long a withdrawal takes on this phone, and how fast it goes. The account's speed quote is
 * timed by its own burns, kept on its database. A flow reads the quote once past the address, holds
 * the review until it answers, opens on Faster when the quote offers a tip, and keeps each mined
 * burn's time from confirm to its block.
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
import type { WithdrawSpeedView } from "../src/protocol"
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

describe("a withdraw flow's ETA and speed", () => {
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
    expect({ asked, eta: page.flow()?.view.etaMinutes, speed: page.flow()?.view.speed }).toEqual({
      asked: 0,
      eta: undefined,
      speed: undefined,
    })
    page.withdraws.event(flowId, { type: "choose", recipient: RECIPIENT, then: "amount" })
    page.withdraws.event(flowId, { type: "typed", text: "12.5", side: "from" })
    page.withdraws.event(flowId, { type: "review" })
    await vi.waitFor(() => expect(page.flow()?.recipient?.screening.status).toBe("compliant"))
    const { valid, etaMinutes, speed } = page.flow()?.view ?? {}
    expect({ asked, valid, etaMinutes, speed }).toEqual({
      asked: 1,
      valid: false,
      etaMinutes: undefined,
      speed: { loading: true, settled: false, chosen: "standard" },
    })
    answer.settle(quoted(600))
    await vi.waitFor(() => expect(page.flow()?.view).toMatchObject({ etaMinutes: 10, valid: true }))
    expect(page.flow()?.view.speed).toEqual({
      loading: false,
      standardEtaSeconds: 600,
      settled: false,
      chosen: "standard",
    })
  })

  const tenMinutesSaved = () => Promise.resolve(quoted(1_200, DAI / 10n))
  const offer = (tippedEtaSeconds: number) => ({ tipAtomic: `${DAI / 10n}`, tippedEtaSeconds })
  it.each<{
    quote: string
    load: LoadFasterWithdrawal
    pick?: "standard" | "faster"
    speed: WithdrawSpeedView
    plan: Pick<WithdrawPlan, "speed" | "proverTip" | "etaMinutes">
  }>([
    {
      quote: "a tip that saves ten minutes",
      load: tenMinutesSaved,
      speed: {
        loading: false,
        standardEtaSeconds: 1_200,
        offer: offer(600),
        settled: false,
        chosen: "faster",
      },
      plan: { speed: "faster", proverTip: DAI / 10n, etaMinutes: 10 },
    },
    {
      quote: "a tip that saves ten minutes, with Standard picked",
      load: tenMinutesSaved,
      pick: "standard",
      speed: {
        loading: false,
        standardEtaSeconds: 1_200,
        offer: offer(600),
        settled: false,
        chosen: "standard",
      },
      plan: { speed: "standard", proverTip: 0n, etaMinutes: 20 },
    },
    {
      quote: "a tip that saves under a minute",
      load: () => Promise.resolve(quoted(100, DAI / 10n)),
      speed: {
        loading: false,
        standardEtaSeconds: 100,
        offer: offer(50),
        settled: true,
        chosen: "faster",
      },
      plan: { speed: "faster", proverTip: 0n, etaMinutes: 1 },
    },
    {
      quote: "a failed quote",
      load: () => Promise.reject(new WalletError("timeout")),
      speed: { loading: false, settled: false, chosen: "standard" },
      plan: { speed: "standard", proverTip: 0n, etaMinutes: undefined },
    },
    {
      quote: "a failed quote, with Faster picked",
      load: () => Promise.reject(new WalletError("timeout")),
      pick: "faster",
      speed: { loading: false, settled: false, chosen: "standard" },
      plan: { speed: "standard", proverTip: 0n, etaMinutes: undefined },
    },
  ])("burns the speed the review shows on $quote", async ({ load, pick, speed, plan }) => {
    const page = flowsOver(speedOf({ load }))
    const flowId = await reviewed(page)
    if (pick) page.withdraws.event(flowId, { type: "speed", speed: pick })
    await vi.waitFor(() =>
      expect(page.flow()?.view).toMatchObject({ valid: true, speed: { chosen: speed.chosen } }),
    )
    const shown = page.flow()?.view
    await page.withdraws.withdraw(flowId)
    const [burned] = page.burned
    expect({
      speed: shown?.speed,
      etaMinutes: shown?.etaMinutes,
      plan: { speed: burned?.speed, proverTip: burned?.proverTip, etaMinutes: burned?.etaMinutes },
    }).toEqual({ speed, etaMinutes: plan.etaMinutes, plan })
  })

  it("prices the Faster tip into the fee", async () => {
    const page = flowsOver(speedOf({ load: tenMinutesSaved }))
    const flowId = await reviewed(page)
    const feeOn = async (chosen: "faster" | "standard") => {
      await vi.waitFor(() =>
        expect(page.flow()?.view).toMatchObject({ valid: true, speed: { chosen } }),
      )
      return BigInt(page.flow()?.view.feeAtomic ?? "")
    }
    const faster = await feeOn("faster")
    page.withdraws.event(flowId, { type: "speed", speed: "standard" })
    expect(faster - (await feeOn("standard"))).toBe(DAI / 10n)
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
