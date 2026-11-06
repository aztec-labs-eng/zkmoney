/**
 * The faster option is offered whenever a nonzero tip can be quoted, whatever it saves; it hides
 * when a quote fails, the tip is zero or the burn may land past the tip cutoff, and it re-quotes
 * while a view offers it.
 */
// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createCatchUp,
  createMilestones,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type Runtime,
  type WithdrawalSpeedupEstimate,
  type WithdrawalSpeedupNode,
} from "@obsidion/front-core"
import type { ProverTipQuote } from "@obsidion/sdk"
import { fasterOffers } from "../../../src/features/withdraw/fasterOffers"
import type { LoadFasterWithdrawal } from "../../../src/features/withdraw/useFasterWithdrawal"
import { SWAP_QUOTE_REFRESH_MS } from "../../../src/features/withdraw/withdrawQuote"

const NODE = {} as WithdrawalSpeedupNode
const TIP = 42n * 10n ** 16n
const speedup = (seconds: number, pastTipCutoff = false): WithdrawalSpeedupEstimate => ({
  epoch: 10 as WithdrawalSpeedupEstimate["epoch"],
  checkpointIndex: 3,
  standardEtaSeconds: 2_700,
  tippedEtaSeconds: 2_700 - seconds,
  worstSpeedupSeconds: seconds,
  speedupSeconds: seconds,
  confidence: "measured",
  pastTipCutoff,
})
const tipQuote = (proverTip: bigint): ProverTipQuote => ({
  proverTip,
  gasPriceWei: 10n ** 9n,
  usdPerEth: 2_500n * 10n ** 8n,
  subsidy: 0n,
})
const quotes =
  (seconds: number, tip = TIP, pastTipCutoff = false): LoadFasterWithdrawal =>
  async () => ({ estimate: speedup(seconds, pastTipCutoff), quote: tipQuote(tip) })

let runtime: Runtime
const flush = () => vi.advanceTimersByTimeAsync(0)
const open = () => {
  const offers = fasterOffers({} as never, {} as never)
  runtime = startRuntime([offers.task], {
    db: openDatabase(memoryBackend()),
    milestones: createMilestones({ catchUp: createCatchUp() }),
    visible: memoryStore(true).readonly,
    pace: createPace(),
  })
  return offers
}
const read = async (load: LoadFasterWithdrawal, answerWithinMs?: number) => {
  const state = open().read({ node: NODE, load }, answerWithinMs)
  state.subscribe(() => {})
  await flush()
  return state
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  runtime.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("fasterOffers", () => {
  it("offers a tip that saves nothing too, but none at zero or past the tip cutoff", async () => {
    expect((await read(quotes(0))).get().offer?.worstSpeedupSeconds).toBe(0)
    runtime.stop()
    expect((await read(quotes(1_200, 0n))).get()).toEqual({ offer: undefined, loading: false })
    runtime.stop()
    expect((await read(quotes(1_200, TIP, true))).get().offer).toBeUndefined()
  })

  it("is loading until the first quote answers, and not after a failure", async () => {
    const state = await read(async () => {
      throw new Error("rpc down")
    })
    expect(state.get()).toEqual({ offer: undefined, loading: false })
  })

  it("stops loading once its wait ends, and still takes a later answer", async () => {
    let answer!: () => void
    const state = await read(
      (node) => new Promise((resolve) => (answer = () => resolve(quotes(1_200)(node)))),
      5_000,
    )
    expect(state.get().loading).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(state.get()).toEqual({ offer: undefined, loading: false })
    answer()
    await flush()
    expect(state.get().offer?.proverTip).toBe(TIP)
  })

  it("re-quotes while read, since waiting moves the burn later in its epoch", async () => {
    let seconds = 1_200
    const state = await read(async () => ({ estimate: speedup(seconds), quote: tipQuote(TIP) }))
    expect(state.get().offer?.tippedEtaSeconds).toBe(1_500)
    seconds = 60
    await vi.advanceTimersByTimeAsync(SWAP_QUOTE_REFRESH_MS)
    expect(state.get().offer?.tippedEtaSeconds).toBe(2_640)
  })

  it("drops the offer when a re-quote runs past two refreshes", async () => {
    let calls = 0
    const state = await read((node) =>
      ++calls === 1 ? quotes(1_200)(node) : new Promise(() => {}),
    )
    expect(state.get().offer?.proverTip).toBe(TIP)
    await vi.advanceTimersByTimeAsync(SWAP_QUOTE_REFRESH_MS + 2 * SWAP_QUOTE_REFRESH_MS - 1)
    expect(state.get().offer?.proverTip).toBe(TIP)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.get().offer).toBeUndefined()
  })
})
