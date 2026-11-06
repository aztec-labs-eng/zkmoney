// The Savings share price is a session task over the source: read after the first balance, then
// every minute while shown. A failed read keeps the last price, and a first failure answers null.
import { afterEach, describe, expect, it, vi } from "vitest"
import { startRuntime, type SavingsPrice, type SavingsSource } from "@obsidion/front-core"
import { savingsPrice } from "../../../src/features/savings/savingsTasks"
import {
  fakeClock,
  flush,
  later,
  periodicSteps,
  sessions,
  table,
} from "../../../../front-core/test/engine/taskTable"

const ONE = 10n ** 18n
const MINUTE = 60_000
const ends: (() => void)[] = []
fakeClock()
afterEach(() => ends.splice(0).forEach((end) => end()))

function harness(after = async () => true) {
  const h = sessions(startRuntime, { after, reached: () => false })
  ends.push(h.end)
  const savings = later<SavingsSource | null>("savings")
  const readPrice = vi.fn(async (): Promise<SavingsPrice> => ({ sharePrice: ONE, readAt: 0 }))
  const { price, task } = savingsPrice(savings.resource)
  h.tasks.push(task)
  return { h, savings, readPrice, price, ready: () => savings.ready({ readPrice } as never) }
}

describe("savingsPrice", () => {
  it("reads every minute while shown, pauses while hidden, and once per start", async () => {
    const p = harness()
    await table(periodicSteps(p.h, p.ready, MINUTE), () => p.readPrice.mock.calls.length)
  })

  it("waits for the first balance before its first read", async () => {
    let reached!: (ok: boolean) => void
    const p = harness(() => new Promise((resolve) => (reached = resolve)))
    p.ready()
    p.h.start()
    await flush()
    expect(p.readPrice).not.toHaveBeenCalled()
    expect(p.price.get()).toBeUndefined()
    reached(true)
    await flush()
    expect(p.price.get()?.sharePrice).toBe(ONE)
  })

  it("answers null after a failed first read, keeps the last price after a later one", async () => {
    const p = harness()
    p.readPrice.mockRejectedValueOnce(new Error("rpc down"))
    p.ready()
    p.h.start()
    await flush()
    expect(p.price.get()).toBeNull()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(p.price.get()?.sharePrice).toBe(ONE)
    p.readPrice.mockRejectedValueOnce(new Error("rpc down"))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(p.price.get()?.sharePrice).toBe(ONE)
  })

  it("answers null without reading where the profile has no Savings", async () => {
    const p = harness()
    p.savings.ready(null)
    p.h.start()
    await flush()
    expect(p.price.get()).toBeNull()
  })
})
