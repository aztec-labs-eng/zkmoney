/**
 * The pool proves a new deposit address in the background only once the registration SIPA is out,
 * nothing is queued, and the user has been idle for a minute.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { OperationStore, PendingRegistrationStore } from "@obsidion/front-core"
import {
  fillPool,
  POOL_FILL_ALLOWANCE_RESERVE,
  POOL_FILL_IDLE_MS,
  poolFillAffordable,
  poolFillReady,
} from "../src/features/deposit/sipaGateway"
import { getPendingStore } from "../src/features/onboarding/webRegistration"
import { getOperationStore } from "../src/features/operations/operations"
import { runUserFlow } from "../src/features/provingGate"
import { getActiveStorageId } from "../src/platform/storage/activeStorage"

const L2 = `0x${"aa".repeat(32)}`
const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const idle = () => Date.now() + POOL_FILL_IDLE_MS

async function seedUnbroadcastRegistration() {
  await getPendingStore().upsert(
    ACCOUNT,
    {},
    {
      tag: "alice",
      nameHash: `0x${"77".repeat(32)}` as Hex,
      l2Address: L2 as Hex,
      l1ChainId: 11155111,
      sipaAddress: "0x000000000000000000000000000000000000d0d0",
      depositToken: "0x00000000000000000000000000000000000000d4" as Hex,
      broadcast: false,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
    },
  )
}

describe("poolFillReady", () => {
  afterEach(() => {
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
    localStorage.clear()
  })

  it("fills once idle for a minute with nothing queued", () => {
    expect(poolFillReady(L2, idle())).toBe(true)
  })

  it("waits for a minute without input", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 })
    try {
      window.dispatchEvent(new Event("pointerdown"))
      expect(poolFillReady(L2)).toBe(false)
      expect(poolFillReady(L2, 1_000_000 + POOL_FILL_IDLE_MS - 1)).toBe(false)
      expect(poolFillReady(L2, 1_000_000 + POOL_FILL_IDLE_MS)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("waits for the registration SIPA's broadcast", async () => {
    await seedUnbroadcastRegistration()
    expect(poolFillReady(L2, idle())).toBe(false)
    await getPendingStore().upsert(ACCOUNT, { broadcast: true })
    expect(poolFillReady(L2, idle())).toBe(true)
  })

  it("waits while an operation is queued or unsettled", async () => {
    const store = getOperationStore()
    const scope = getActiveStorageId()
    await store.begin({ operationId: "op", flow: "send", summary: "$1 to @bob", scope })
    await store.markSent("op", `0x${"ab".repeat(32)}`)
    store.release("op")
    expect(poolFillReady(L2, idle())).toBe(false)
    await store.settle("op")
    expect(poolFillReady(L2, idle())).toBe(true)
  })

  it("waits on an operation an earlier page left unsettled, once the store has loaded", async () => {
    const scope = getActiveStorageId()
    const earlier = getOperationStore()
    await earlier.begin({ operationId: "old", flow: "send", summary: "$1 to @bob", scope })
    await earlier.markSent("old", `0x${"cd".repeat(32)}`)
    OperationStore.reset()
    await getOperationStore().load()
    expect(poolFillReady(L2, idle())).toBe(false)
    await getOperationStore().settle("old")
    expect(poolFillReady(L2, idle())).toBe(true)
  })

  it("waits while a user flow runs", async () => {
    let release!: () => void
    const flow = runUserFlow(() => new Promise<void>((r) => (release = r)))
    await new Promise((r) => setTimeout(r, 0))
    expect(poolFillReady(L2, idle())).toBe(false)
    release()
    await flow
    expect(poolFillReady(L2, idle())).toBe(true)
  })
})

describe("fillPool", () => {
  it("derives and publishes until the pool is full", async () => {
    const pool: number[] = []
    let n = 0
    await fillPool({
      ready: () => true,
      full: () => pool.length >= 2,
      derive: async () => ++n,
      publish: async (entry) => void pool.push(entry),
    })
    expect(pool).toEqual([1, 2])
  })

  it("publishes nothing when the gate closes during the derive", async () => {
    let ready = true
    const publish = vi.fn(async () => {})
    await fillPool({
      ready: () => ready,
      full: () => false,
      derive: async () => {
        ready = false
        return "entry"
      },
      publish,
    })
    expect(publish).not.toHaveBeenCalled()
  })

  it("ends the fill before any proof when the derive declines", async () => {
    const publish = vi.fn(async () => {})
    await fillPool({ ready: () => true, full: () => false, derive: async () => null, publish })
    expect(publish).not.toHaveBeenCalled()
  })
})

describe("poolFillAffordable", () => {
  const allowance = (over: Partial<Parameters<typeof poolFillAffordable>[0]>) => ({
    subscribed: true,
    uses: 10,
    maxTx: 10,
    refillPeriod: 86_400,
    ...over,
  })

  it("fills only while the fill leaves the user's reserve", () => {
    expect(poolFillAffordable(allowance({ uses: POOL_FILL_ALLOWANCE_RESERVE + 1 }))).toBe(true)
    expect(poolFillAffordable(allowance({ uses: POOL_FILL_ALLOWANCE_RESERVE }))).toBe(false)
  })

  it("counts a first subscribe against the allowance it opens", () => {
    expect(poolFillAffordable(allowance({ subscribed: false, uses: 0, maxTx: 3 }))).toBe(true)
    expect(poolFillAffordable(allowance({ subscribed: false, uses: 0, maxTx: 2 }))).toBe(false)
  })

  it("does not fill on an allowance whose renewal it cannot confirm", () => {
    expect(poolFillAffordable(allowance({ uses: 0 }))).toBe(false)
  })
})
