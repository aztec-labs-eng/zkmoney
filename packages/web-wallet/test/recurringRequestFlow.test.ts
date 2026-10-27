import { describe, expect, it, vi } from "vitest"
import {
  RecurringRequestStorage,
  type IStorageAdapter,
  type RecurringRequest,
} from "@obsidion/front-core"
import {
  announceSeries,
  answerSeries,
  newOutgoingSeries,
  parsePaymentCount,
  startAtFor,
} from "../src/features/requests/recurring/recurringRequestFlow"

function memStorage(): IStorageAdapter {
  const m = new Map<string, string>()
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
    clear: async () => m.clear(),
  }
}

const MONTHLY = { unit: "month", every: 1 } as const
const TOKEN = { address: "0x" + "1".repeat(64), symbol: "DAI", decimals: 18 }

function stored(overrides: Partial<RecurringRequest> = {}): RecurringRequest {
  return {
    ...newOutgoingSeries("bob", "1500", 18, { interval: MONTHLY, startAt: 1, networkId: "0x99" })!,
    ...overrides,
  }
}

describe("newOutgoingSeries", () => {
  it("keeps exact base units and the schedule", () => {
    const series = newOutgoingSeries("bob", "0.1", 18, {
      interval: MONTHLY,
      startAt: 5,
      count: 12,
      note: "  Retainer ",
      tokenAddress: TOKEN.address,
    })!
    expect(series).toMatchObject({
      direction: "outgoing",
      contactTag: "bob",
      amount: 0.1,
      amountAtomic: "100000000000000000",
      status: "pending",
      startAt: 5,
      count: 12,
      note: "Retainer",
      tokenAddress: TOKEN.address,
    })
    expect(series.id).toMatch(/^0x[0-9a-f]{64}$/)
  })

  it("refuses a zero or unparseable amount", () => {
    expect(newOutgoingSeries("bob", "0", 18, { interval: MONTHLY, startAt: 1 })).toBeNull()
    expect(newOutgoingSeries("bob", "abc", 18, { interval: MONTHLY, startAt: 1 })).toBeNull()
    expect(newOutgoingSeries("bob", "0.0000001", 6, { interval: MONTHLY, startAt: 1 })).toBeNull()
  })
})

describe("form parsing", () => {
  it("reads a blank count as until stopped and refuses a bad one", () => {
    expect(parsePaymentCount("")).toBeUndefined()
    expect(parsePaymentCount(" 12 ")).toBe(12)
    expect(parsePaymentCount("0")).toBeNull()
    expect(parsePaymentCount("1.5")).toBeNull()
    expect(parsePaymentCount("100000")).toBeNull()
  })

  it("starts today now, a later day at local noon, and refuses a past day", () => {
    const now = new Date(2026, 9, 27, 8, 15)
    expect(startAtFor("2026-10-27", now)).toBe(now.getTime())
    expect(startAtFor("2026-11-01", now)).toBe(new Date(2026, 10, 1, 12).getTime())
    expect(startAtFor("2026-10-26", now)).toBeNull()
    expect(startAtFor("not a day", now)).toBeNull()
  })
})

describe("announceSeries", () => {
  it("sends the stored series to the payer's messaging address", async () => {
    const announceRecurring = vi.fn().mockResolvedValue({ status: "sent", messageId: "m" })
    const series = stored({ count: 3, note: "Rent" })
    const ok = await announceSeries(series, {
      broadcaster: { announceRecurring },
      resolveXmtpAddress: async () => "0xpayer",
      requesterTag: "alice",
      networkId: "0x99",
      token: TOKEN,
    })
    expect(ok).toBe(true)
    expect(announceRecurring).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientXmtpAddress: "0xpayer",
        seriesId: series.id,
        requesterTag: "alice",
        amountAtomic: series.amountAtomic,
        interval: MONTHLY,
        count: 3,
        note: "Rent",
      }),
    )
  })

  it("reports an unreachable payer without throwing", async () => {
    const announceRecurring = vi.fn()
    const ok = await announceSeries(stored(), {
      broadcaster: { announceRecurring },
      resolveXmtpAddress: async () => null,
      requesterTag: "alice",
      networkId: "0x99",
      token: TOKEN,
    })
    expect(ok).toBe(false)
    expect(announceRecurring).not.toHaveBeenCalled()
  })
})

describe("answerSeries", () => {
  async function setup(series: RecurringRequest) {
    const store = new RecurringRequestStorage(memStorage())
    await store.addIfAbsent(series)
    const signalRecurringStatus = vi.fn().mockResolvedValue({ status: "sent", messageId: "m" })
    const deps = {
      store,
      broadcaster: { signalRecurringStatus },
      resolveXmtpAddress: async () => "0xpeer",
      networkId: "0x99",
    }
    return { store, signalRecurringStatus, deps }
  }

  it("subscribes the payer locally and tells the requester", async () => {
    const series = stored({ direction: "incoming", contactTag: "alice" })
    const { store, signalRecurringStatus, deps } = await setup(series)
    expect(await answerSeries(series.id, "subscribed", deps)).toBe(true)
    expect((await store.findById(series.id))?.status).toBe("active")
    expect(signalRecurringStatus).toHaveBeenCalledWith({
      recipientXmtpAddress: "0xpeer",
      seriesId: series.id,
      networkId: "0x99",
      status: "subscribed",
    })
  })

  it("lets only the requester cancel and only the payer subscribe", async () => {
    const outgoing = stored()
    const { store, signalRecurringStatus, deps } = await setup(outgoing)
    expect(await answerSeries(outgoing.id, "subscribed", deps)).toBe(false)
    expect(await answerSeries(outgoing.id, "cancelled", deps)).toBe(true)
    expect((await store.findById(outgoing.id))?.status).toBe("cancelled")
    expect(signalRecurringStatus).toHaveBeenCalledTimes(1)
  })

  it("applies locally with no messaging client", async () => {
    const series = stored({ direction: "incoming" })
    const { store, deps } = await setup(series)
    expect(await answerSeries(series.id, "declined", { ...deps, broadcaster: null })).toBe(true)
    expect((await store.findById(series.id))?.status).toBe("declined")
  })
})
