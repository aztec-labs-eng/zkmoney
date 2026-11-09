// @vitest-environment node
/**
 * A request payment's bridge status is followed in session memory: read at once when the payment
 * is added and on each change, then on the runtime's cadence, until it ends.
 */
import { createPace } from "@obsidion/core/cadence"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import {
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type BridgeInProvider,
  type BridgeInRecord,
  type BridgeInStatus,
  type OriginChain,
} from "@obsidion/front-core"
import {
  createPaymentBridgeIns,
  paymentBridgeInTracker,
} from "../../../src/features/deposit/paymentBridgeIns"

const TX = `0x${"ab".repeat(32)}` as Hex
const OTHER = `0x${"cd".repeat(32)}` as Hex
const FILL = `0x${"ef".repeat(32)}` as Hex
const ADDRESS = `0x${"a1".repeat(20)}` as Address

const payment = (originTxHash: Hex): BridgeInRecord => ({
  originTxHash,
  originChainId: 8453,
  depositor: ADDRESS,
  recipient: ADDRESS,
  symbol: "USDC",
  inputAmount: "20500000",
  outputAmount: "20000000",
  fee: "500000",
  status: "pending",
  startTime: 0,
})

// With no call on the record, a status the provider has not reported reads as pending.
const origin = { receipt: async () => undefined } as unknown as OriginChain

const stops: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The provider's word per hash, a throw where `fail` names it, and the reads it was asked. */
function fakeProvider() {
  const reported = new Map<Hex, BridgeInStatus>()
  const fail = new Set<Hex>()
  const asked: Hex[] = []
  const provider: BridgeInProvider = {
    quote: () => Promise.reject(new Error("no quotes")),
    async status(_, hash) {
      asked.push(hash)
      if (fail.has(hash)) throw new Error("status read failed")
      return reported.get(hash)
    },
  }
  return { provider, reported, fail, asked }
}

function start() {
  const store = createPaymentBridgeIns()
  const tracker = paymentBridgeInTracker({ store, origin, now: () => 1_000 })
  const runtime = startRuntime([tracker], {
    db: openDatabase(memoryBackend()),
    milestones: { after: async () => true, reached: () => false },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
  })
  const off = store.list.subscribe(() => void runtime.wake(tracker))
  stops.push(off, () => runtime.stop())
  const status = (hash: Hex) => store.list.get().find((p) => p.record.originTxHash === hash)?.record
  return { store, status }
}

describe("paymentBridgeInTracker", () => {
  it("reads a payment once added, writes each status, and stops reading it once it ends", async () => {
    const { store, status } = start()
    const bridge = fakeProvider()
    await vi.advanceTimersByTimeAsync(0)

    store.add(payment(TX), bridge.provider)
    await vi.advanceTimersByTimeAsync(0)
    expect(bridge.asked).toEqual([TX])
    expect(status(TX)?.status).toBe("pending")

    bridge.reported.set(TX, { status: "filled", fillTxHash: FILL })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(status(TX)).toMatchObject({ status: "filled", fillTxHash: FILL, endTime: 1_000 })

    const reads = bridge.asked.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(bridge.asked).toHaveLength(reads)
  })

  it("keeps a payment's record when its hash is added again", async () => {
    const { store, status } = start()
    const bridge = fakeProvider()
    bridge.reported.set(TX, { status: "filled", fillTxHash: FILL })
    store.add(payment(TX), bridge.provider)
    await vi.advanceTimersByTimeAsync(0)

    store.add(payment(TX), bridge.provider)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.list.get()).toHaveLength(1)
    expect(status(TX)?.status).toBe("filled")
  })

  it("leaves a payment whose read failed pending, and still reads the others", async () => {
    const { store, status } = start()
    const bridge = fakeProvider()
    bridge.fail.add(TX)
    bridge.reported.set(OTHER, { status: "refunded" })
    store.add(payment(TX), bridge.provider)
    store.add(payment(OTHER), bridge.provider)
    await vi.advanceTimersByTimeAsync(0)
    expect(status(TX)?.status).toBe("pending")
    expect(status(OTHER)?.status).toBe("refunded")

    bridge.fail.delete(TX)
    bridge.reported.set(TX, { status: "filled", fillTxHash: FILL })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(status(TX)?.status).toBe("filled")
  })
})
