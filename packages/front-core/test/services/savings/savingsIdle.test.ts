import { describe, expect, it, vi } from "vitest"
import {
  KEY_SAVINGS_IDLE_WATCH,
  SAVINGS_IDLE_DWELL_MS,
  SavingsIdleWatchStorage,
  idleSavingsAmount,
  observeMainBalance,
  quoteSavingsRoundTrip,
} from "../../../src/core/services/savings/savingsIdle"
import { SHARE } from "../../../src/core/services/savings/savingsMath"
import type { SavingsQuote } from "../../../src/core/services/savings/types"
import type { IStorageAdapter } from "../../../src/core/storages/adapter"

const D = SHARE
const BUFFER = 100n * D

describe("observeMainBalance", () => {
  it("starts the watch above the buffer and keeps the lowest balance seen", () => {
    const start = observeMainBalance({}, 500n * D, BUFFER, 10)
    expect(start).toEqual({ aboveSince: 10, lowest: String(500n * D) })
    const higher = observeMainBalance(start, 900n * D, BUFFER, 20)
    expect(higher).toBe(start)
    expect(observeMainBalance(higher, 300n * D, BUFFER, 30)).toEqual({
      aboveSince: 10,
      lowest: String(300n * D),
    })
  })

  it("ends the watch at or below the buffer and keeps a snooze", () => {
    const watch = { aboveSince: 10, lowest: String(500n * D), snoozedUntil: 99 }
    expect(observeMainBalance(watch, BUFFER, BUFFER, 20)).toEqual({ snoozedUntil: 99 })
    const empty = {}
    expect(observeMainBalance(empty, 0n, BUFFER, 20)).toBe(empty)
  })
})

describe("idleSavingsAmount", () => {
  const watch = { aboveSince: 0, lowest: String(350n * D) }

  it("counts the funds that stayed above the buffer for the whole dwell", () => {
    expect(idleSavingsAmount(watch, BUFFER, SAVINGS_IDLE_DWELL_MS - 1)).toBeUndefined()
    expect(idleSavingsAmount(watch, BUFFER, SAVINGS_IDLE_DWELL_MS)).toBe(250n * D)
  })

  it("says nothing while snoozed, unwatched, or with the buffer raised past the lowest balance", () => {
    const now = SAVINGS_IDLE_DWELL_MS
    expect(idleSavingsAmount({ ...watch, snoozedUntil: now + 1 }, BUFFER, now)).toBeUndefined()
    expect(idleSavingsAmount({ ...watch, snoozedUntil: now }, BUFFER, now)).toBe(250n * D)
    expect(idleSavingsAmount({}, BUFFER, now)).toBeUndefined()
    expect(idleSavingsAmount(watch, 350n * D, now)).toBeUndefined()
  })
})

const quoted = (direction: "in" | "out", amount: bigint, value: bigint, fee: bigint) =>
  ({ direction, amount, value, net: value - fee, fee } as SavingsQuote)

describe("quoteSavingsRoundTrip", () => {
  it("prices the way back on the shares the move in lands, and nets both fees off the rate", async () => {
    const price = (105n * SHARE) / 100n
    const quote = vi.fn(async (direction: "in" | "out", amount: bigint) =>
      direction === "in"
        ? quoted("in", amount, amount, 2n * D)
        : quoted("out", amount, (amount * price) / SHARE, 1n * D),
    )
    const trip = await quoteSavingsRoundTrip(quote, 1000n * D, price, 0.05)
    expect(quote).toHaveBeenCalledWith("out", (998n * D * SHARE) / price)
    expect(trip.fee).toBe(3n * D)
    // 998 × (1.05^t) = 1001 ⇒ t ≈ 0.0617 years.
    expect(trip.breakEvenYears).toBeCloseTo(Math.log(1001 / 998) / Math.log(1.05), 6)
    // (998 × 1.05 − 1) / 1000 − 1 = 4.69%.
    expect(trip.netApy).toBeCloseTo(0.0469, 6)
  })

  it("has no net rate and no break-even without a rate", async () => {
    const quote = async (direction: "in" | "out", amount: bigint) =>
      quoted(direction, amount, amount, 1n * D)
    const trip = await quoteSavingsRoundTrip(quote, 10n * D, SHARE, undefined)
    expect(trip.netApy).toBeUndefined()
    expect(trip.breakEvenYears).toBe(Infinity)
  })
})

describe("SavingsIdleWatchStorage", () => {
  const memory = (): IStorageAdapter & { data: Map<string, string> } => {
    const data = new Map<string, string>()
    return {
      data,
      getItem: async (key) => data.get(key) ?? null,
      setItem: async (key, value) => void data.set(key, value),
      removeItem: async (key) => void data.delete(key),
      clear: async () => data.clear(),
    }
  }

  it("round-trips the watch and reads a missing or malformed entry as fresh", async () => {
    const storage = memory()
    const store = new SavingsIdleWatchStorage(storage)
    expect(await store.load()).toEqual({})
    await store.save({ aboveSince: 1, lowest: "2" })
    expect(await store.load()).toEqual({ aboveSince: 1, lowest: "2" })
    storage.data.set(KEY_SAVINGS_IDLE_WATCH, "{oops")
    expect(await store.load()).toEqual({})
    storage.data.set(KEY_SAVINGS_IDLE_WATCH, "7")
    expect(await store.load()).toEqual({})
  })
})
