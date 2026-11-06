/**
 * The swap simulation is the only source of the tip a swap withdrawal commits to, so its cadence
 * is pinned: the debounce, the 30 s refresh while a view prices the route, and a failed one closing
 * the route.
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
} from "@obsidion/front-core"
import { swapQuotes, type SwapQuoteQuery } from "../../../src/features/withdraw/swapQuotes"
import {
  SWAP_QUOTE_REFRESH_MS,
  type SimulateSwap,
  type SwapQuote,
} from "../../../src/features/withdraw/withdrawQuote"

const QUOTE = { fee: { floorAtomic: 1n } } as SwapQuote
let runtime: Runtime
const flush = () => vi.advanceTimersByTimeAsync(0)
const query = (simulate: SimulateSwap, key = "a"): SwapQuoteQuery => ({
  key,
  scope: "s",
  route: "USDC:plain",
  args: { output: "USDC", amountAtomic: 10n },
  simulate,
})
const open = () => {
  const quotes = swapQuotes({} as never)
  runtime = startRuntime([quotes.task], {
    db: openDatabase(memoryBackend()),
    milestones: createMilestones({ catchUp: createCatchUp() }),
    visible: memoryStore(true).readonly,
    pace: createPace(),
  })
  return quotes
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

describe("swapQuotes", () => {
  it("simulates only the key typing settles on, then again every 30 s", async () => {
    const simulate = vi.fn(async () => QUOTE)
    const quotes = open()
    const offA = quotes.read(query(simulate, "a")).subscribe(() => {})
    await vi.advanceTimersByTimeAsync(200)
    const b = quotes.read(query(simulate, "b"))
    const offB = b.subscribe(() => {})
    offA()
    await vi.advanceTimersByTimeAsync(299)
    expect(simulate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(b.get()?.value).toEqual({ scope: "s", route: "USDC:plain", quote: QUOTE })

    await vi.advanceTimersByTimeAsync(SWAP_QUOTE_REFRESH_MS)
    expect(simulate).toHaveBeenCalledTimes(2)
    offB()
  })

  it("marks a failed simulation, so the route closes rather than keeps a stale tip", async () => {
    const quotes = open()
    const answer = quotes.read(
      query(async () => {
        throw new Error("simulation reverted")
      }),
    )
    answer.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(300)
    await flush()
    expect(answer.get()?.failed).toBe(true)
  })
})
