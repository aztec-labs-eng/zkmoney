import { afterEach, describe, expect, it, vi } from "vitest"
import { recurringPeriodRequestId } from "@obsidion/sdk"

import {
  duePeriodRows,
  materializeDuePeriods,
  startRecurringRequestScheduler,
} from "../../src/core/paymentRequest/recurringPeriods"
import {
  RecurringRequestStorage,
  type RecurringRequest,
} from "../../src/core/storages/RecurringRequestStorage"
import { RequestStorage } from "../../src/core/storages/RequestStorage"
import type { TokenTransaction } from "../../src/types/transactions"
import { reconcileRequestFulfillments } from "../../src/xmtp/requestFulfillmentReconciler"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const SERIES = "0x" + "0a".repeat(31)
const TOKEN = "0x" + "aa".repeat(32)
const START = Date.UTC(2026, 0, 1)
const MARCH_2 = Date.UTC(2026, 2, 2)

function series(overrides: Partial<RecurringRequest> = {}): RecurringRequest {
  return {
    id: SERIES,
    direction: "outgoing",
    contactTag: "bob",
    amount: 1500,
    asset: "DAI",
    amountAtomic: "1500000000",
    tokenDecimals: 6,
    tokenAddress: TOKEN,
    networkId: "0x1234",
    interval: { unit: "month", every: 1 },
    startAt: START,
    status: "pending",
    createdAt: START,
    ...overrides,
  }
}

describe("duePeriodRows", () => {
  it("gives each due period its derived id, due time and series", () => {
    const rows = duePeriodRows(series({ note: "Retainer" }), MARCH_2)
    expect(rows.map((r) => r.id)).toEqual([0, 1, 2].map((i) => recurringPeriodRequestId(SERIES, i)))
    expect(rows[1]).toMatchObject({
      contactTag: "bob",
      direction: "outgoing",
      status: "pending",
      kind: "contact",
      createdAt: Date.UTC(2026, 1, 1),
      amountAtomic: "1500000000",
      note: "Retainer",
      seriesId: SERIES,
      periodIndex: 1,
    })
  })

  it("asks the payer for nothing until they subscribe", () => {
    expect(duePeriodRows(series({ direction: "incoming" }), MARCH_2)).toEqual([])
    const subscribed = series({ direction: "incoming", status: "active", subscribedAt: MARCH_2 })
    expect(duePeriodRows(subscribed, MARCH_2)).toHaveLength(3)
  })

  it("requests nothing that fell due after the series stopped", () => {
    const stopped = series({ status: "cancelled", stoppedAt: Date.UTC(2026, 1, 15) })
    expect(duePeriodRows(stopped, MARCH_2)).toHaveLength(2)
    const declinedUnsubscribed = series({
      direction: "incoming",
      status: "declined",
      stoppedAt: MARCH_2,
    })
    expect(duePeriodRows(declinedUnsubscribed, MARCH_2)).toEqual([])
  })
})

describe("materializeDuePeriods", () => {
  it("adds each period once and keeps a paid or cancelled one as it is", async () => {
    const recurring = new RecurringRequestStorage(new InMemoryStorageAdapter())
    const requests = new RequestStorage(new InMemoryStorageAdapter())
    await recurring.addIfAbsent(series())
    expect(await materializeDuePeriods(recurring, requests, START)).toHaveLength(1)
    await requests.applyStatus(recurringPeriodRequestId(SERIES, 0), "cancelled")
    const added = await materializeDuePeriods(recurring, requests, MARCH_2)
    expect(added.map((r) => r.periodIndex)).toEqual([1, 2])
    expect(await materializeDuePeriods(recurring, requests, MARCH_2)).toEqual([])
    const statuses = (await requests.list()).map((r) => r.status)
    expect(statuses).toEqual(["cancelled", "pending", "pending"])
  })

  it("lets the fulfillment reconciler mark each period paid by its own payment", async () => {
    const recurring = new RecurringRequestStorage(new InMemoryStorageAdapter())
    const requests = new RequestStorage(new InMemoryStorageAdapter())
    await recurring.addIfAbsent(series())
    await materializeDuePeriods(recurring, requests, MARCH_2)
    const payment = (index: number, from = "bob"): TokenTransaction => ({
      action: "receive",
      status: "success",
      timestamp: 0,
      txHash: `0x${String(index + 1).repeat(64)}`,
      from,
      requestId: recurringPeriodRequestId(SERIES, index),
      amountAtomic: "1500000000",
      token: {
        address: TOKEN,
        name: "DAI",
        symbol: "DAI",
        decimals: 6,
        logo: "",
        amount: 1500,
        price: 1,
      },
    })
    await reconcileRequestFulfillments(requests, payment(1))
    await reconcileRequestFulfillments(requests, payment(2, "mallory"))
    const byIndex = new Map((await requests.list()).map((r) => [r.periodIndex, r.status]))
    expect([...byIndex.entries()]).toEqual([
      [0, "pending"],
      [1, "fulfilled"],
      [2, "pending"],
    ])
  })
})

describe("startRecurringRequestScheduler", () => {
  afterEach(() => vi.useRealTimers())

  it("reports each newly due period at start, on series change and on its timer", async () => {
    vi.useFakeTimers()
    let now = START
    const recurring = new RecurringRequestStorage(new InMemoryStorageAdapter())
    const requests = new RequestStorage(new InMemoryStorageAdapter())
    const due: number[] = []
    const stop = startRecurringRequestScheduler({
      series: recurring,
      requests,
      now: () => now,
      intervalMs: 1000,
      onDue: (row) => due.push(row.periodIndex!),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(due).toEqual([])
    await recurring.addIfAbsent(series())
    await vi.advanceTimersByTimeAsync(0)
    expect(due).toEqual([0])
    now = MARCH_2
    await vi.advanceTimersByTimeAsync(1000)
    expect(due).toEqual([0, 1, 2])
    stop()
    now = Date.UTC(2026, 5, 1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(due).toEqual([0, 1, 2])
  })
})
