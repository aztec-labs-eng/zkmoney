import { describe, expect, it } from "vitest"
import {
  deposit,
  EARN_STORAGE_KEY,
  EMPTY_EARN,
  liveBalance,
  loadEarn,
  saveEarn,
  setIncludeCents,
  setMonthlyTopUp,
  settle,
  tick,
  totalRewards,
  withdraw,
} from "../src/features/earn/earnLedger"

const DAY = 24 * 3600 * 1000
const T0 = Date.UTC(2026, 8, 29, 12)

const memoryStore = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  }
}

describe("earnLedger", () => {
  it("records a deposit and grows it until the next event", () => {
    const funded = deposit(EMPTY_EARN, 1000, T0)
    expect(funded.balance).toBe(1000)
    expect(funded.entries).toEqual([
      expect.objectContaining({ kind: "transfer-in", amount: 1000, at: T0 }),
    ])
    const later = T0 + 30 * DAY
    expect(liveBalance(funded, later)).toBeGreaterThan(1000)
    expect(totalRewards(funded, later)).toBeCloseTo(liveBalance(funded, later) - 1000, 9)
  })

  it("books growth as a reward row when settled and keeps counting it in total rewards", () => {
    const funded = deposit(EMPTY_EARN, 1000, T0)
    const settled = settle(funded, T0 + 30 * DAY)
    expect(settled.entries[0].kind).toBe("reward")
    expect(settled.balance).toBeCloseTo(1000 + settled.entries[0].amount, 9)
    expect(totalRewards(settled, T0 + 30 * DAY)).toBeCloseTo(settled.entries[0].amount, 9)
    // Nothing accrued: no empty reward row.
    expect(settle(settled, T0 + 30 * DAY).entries).toHaveLength(settled.entries.length)
    // A few seconds of growth is carried, not shown as a "+$0.00" row, and still counts.
    const soon = settle(funded, T0 + 5000)
    expect(soon.entries).toHaveLength(1)
    expect(soon.pendingReward).toBeGreaterThan(0)
    expect(totalRewards(soon, T0 + 5000)).toBeCloseTo(soon.pendingReward, 12)
  })

  it("withdraws at most the balance, yield included, and books the yield first", () => {
    const funded = deposit(EMPTY_EARN, 1000, T0)
    const at = T0 + 365.25 * DAY
    const out = withdraw(funded, 5000, at)
    expect(out.balance).toBe(0)
    expect(out.entries.map((e) => e.kind)).toEqual(["transfer-out", "reward", "transfer-in"])
    expect(out.entries[0].amount).toBeCloseTo(1055, 6)
    expect(withdraw(EMPTY_EARN, 10, T0)).toEqual(EMPTY_EARN)
  })

  it("sweeps Home's cents in and returns them when the toggle goes off", () => {
    const on = setIncludeCents(EMPTY_EARN, true, 0.02, T0)
    expect(on.includeCents).toBe(true)
    expect(on.sweptCents).toBe(0.02)
    expect(on.balance).toBe(0.02)
    const off = setIncludeCents(on, false, 0.5, T0 + 1000)
    expect(off.includeCents).toBe(false)
    expect(off.sweptCents).toBe(0)
    expect(off.balance).toBeCloseTo(0, 6)
    expect(setIncludeCents(off, false, 0.5, T0)).toBe(off)
  })

  it("runs a monthly top-up once per month when Home can cover it, and books a daily reward", () => {
    const scheduled = setMonthlyTopUp(deposit(EMPTY_EARN, 100, T0), 50, T0)
    // Same month: nothing due; under a day: nothing to book.
    expect(tick(scheduled, T0 + 3600 * 1000, 500)).toBe(scheduled)
    const nextMonth = Date.UTC(2026, 9, 1, 12)
    const short = tick(scheduled, nextMonth, 20)
    expect(short.entries.filter((e) => e.kind === "transfer-in")).toHaveLength(1)
    expect(short.entries[0].kind).toBe("reward")
    const topped = tick(scheduled, nextMonth, 500)
    expect(topped.entries.filter((e) => e.kind === "transfer-in")).toHaveLength(2)
    expect(topped.monthlyAppliedKey).toBe("2026-10")
    expect(tick(topped, nextMonth + 3600 * 1000, 500)).toBe(topped)
  })

  it("stores one ledger per address and survives garbage", () => {
    const store = memoryStore()
    saveEarn(store, "0xa", deposit(EMPTY_EARN, 10, T0))
    saveEarn(store, "0xb", deposit(EMPTY_EARN, 20, T0))
    expect(loadEarn(store, "0xa").balance).toBe(10)
    expect(loadEarn(store, "0xb").balance).toBe(20)
    expect(loadEarn(store, "0xc")).toEqual(EMPTY_EARN)
    store.setItem(EARN_STORAGE_KEY, "{not json")
    expect(loadEarn(store, "0xa")).toEqual(EMPTY_EARN)
    saveEarn(store, "0xa", EMPTY_EARN)
    expect(loadEarn(store, "0xa")).toEqual(EMPTY_EARN)
  })
})
