/**
 * Disposal is terminal: every arming path returns once disposed, re-checked after its awaits, and the
 * active pass is awaited so nothing writes on a node the session no longer trusts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TxStatus } from "@aztec/stdlib/tx"
import type { Address, Hex } from "viem"
import type { WithdrawalFinalizationReader, WithdrawalPortalContext } from "@obsidion/sdk"

import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import {
  WithdrawalTrackingService,
  type WithdrawalTrackerNode,
} from "../../../src/core/services/bridge/WithdrawalTrackingService"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"

const mockFetch = vi.hoisted(() => vi.fn())
vi.mock("@obsidion/sdk", () => ({
  fetchWithdrawalsWithIds: mockFetch,
  swapRouteForOutput: () => 0,
}))

const RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const L2TX = ("0x" + "11".repeat(32)) as Hex
const PORTAL_CONTEXT: WithdrawalPortalContext = {
  l1Portal: ("0x" + "aa".repeat(20)) as Hex,
  l2Portal: "0x" + "bb".repeat(32),
  rollupVersion: 1n,
  l1ChainId: 11155111n,
}

function minedRecord(): WithdrawalRecord {
  return {
    localId: "wd-1",
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "1.0",
    tokenSymbol: "DAI",
    phase: "l2_mined",
    startTime: 1_700_000_000_000,
    l2TxHash: L2TX,
    phaseEnteredAt: 1_700_000_000_000,
  }
}

const deferred = <T>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function scheduler() {
  const timers: (() => void)[] = []
  return {
    timers,
    setInterval: vi.fn((cb: () => void) => {
      timers.push(cb)
      return timers.length
    }),
    clearInterval: vi.fn(),
  }
}

describe("WithdrawalTrackingService.dispose", () => {
  let store: WithdrawalStorage
  beforeEach(async () => {
    resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
    WithdrawalTrackingService.reset()
    store = WithdrawalStorage.get(new InMemoryStorageAdapter())
    await store.load()
    mockFetch.mockReset()
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => {
    WithdrawalTrackingService.reset()
    vi.restoreAllMocks()
  })

  function tracker(node: WithdrawalTrackerNode, sched = scheduler()) {
    const reader: WithdrawalFinalizationReader = {
      isSpent: vi.fn(async () => false),
      resolveL1TxHash: vi.fn(async () => undefined),
    }
    const service = WithdrawalTrackingService.get({
      store,
      node,
      finalizationReader: reader,
      portalContext: PORTAL_CONTEXT,
      scheduler: sched,
    })
    return { service, sched }
  }

  it("a watch suspended before its loop arms does not start the loop once disposal lands", async () => {
    const load = deferred<void>()
    const original = store.load.bind(store)
    vi.spyOn(store, "load").mockImplementationOnce(async () => {
      await load.promise
      return original()
    })
    const { service, sched } = tracker({
      getTxReceipt: vi.fn(),
    } as unknown as WithdrawalTrackerNode)
    const watching = service.watch(minedRecord())
    await service.dispose()
    load.resolve()
    await watching
    expect(sched.setInterval).not.toHaveBeenCalled()
    expect(service.isDisposed()).toBe(true)
  })

  it("resumeAll and retry arm nothing after disposal", async () => {
    await store.create(minedRecord())
    const { service, sched } = tracker({
      getTxReceipt: vi.fn(),
    } as unknown as WithdrawalTrackerNode)
    await service.dispose()
    await service.resumeAll()
    await service.retry(L2TX)
    expect(sched.setInterval).not.toHaveBeenCalled()
  })

  it("dispose clears the loop and awaits the active pass", async () => {
    await store.create(minedRecord())
    // A mined record's step derives its withdrawal id first: that read is the pass in flight.
    const derive = deferred<{ withdrawals: unknown[]; anchorBlockHash: object }>()
    mockFetch.mockImplementation(() => derive.promise)
    const node = {
      getTxReceipt: vi.fn(async () => ({ status: TxStatus.PENDING })),
    } as unknown as WithdrawalTrackerNode
    const { service, sched } = tracker(node)
    await service.resumeAll()
    expect(sched.setInterval).toHaveBeenCalledTimes(1)

    const pass = service.syncOnce()
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1))
    let disposed = false
    const disposing = service.dispose().then(() => {
      disposed = true
    })
    await Promise.resolve()
    expect(sched.clearInterval).toHaveBeenCalledTimes(1)
    expect(disposed).toBe(false)
    derive.resolve({ withdrawals: [], anchorBlockHash: {} })
    await pass
    await disposing
    expect(disposed).toBe(true)
    // Nothing runs after disposal, the scheduler's tick included.
    await sched.timers[0]?.()
    await service.syncOnce()
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it("a mined record's store write finishing after the disposal is its last", async () => {
    await store.create({ ...minedRecord(), phase: "submitting", phaseEnteredAt: undefined })
    mockFetch.mockResolvedValue({
      withdrawals: [
        { withdrawalId: { toString: () => "0x" + "cc".repeat(32) }, amount: 1n, relayerTip: 0n },
      ],
      anchorBlockHash: {},
    })
    const node = {
      getTxReceipt: vi.fn(async () => ({ status: TxStatus.PENDING, blockNumber: 7 })),
    } as unknown as WithdrawalTrackerNode
    const mined = deferred<void>()
    const original = store.markMined.bind(store)
    vi.spyOn(store, "markMined").mockImplementationOnce(async (...args) => {
      await mined.promise
      return original(...args)
    })
    const { service } = tracker(node)
    const pass = service.syncOnce()
    await vi.waitFor(() => expect(store.markMined).toHaveBeenCalledTimes(1))
    const disposing = service.dispose()
    mined.resolve()
    await pass
    await disposing
    expect(store.get("wd-1")?.withdrawalId).toBeUndefined()
  })

  it("a watch suspended in its store write backfills and arms nothing once disposal lands", async () => {
    const create = deferred<void>()
    const original = store.create.bind(store)
    vi.spyOn(store, "create").mockImplementationOnce(async (record) => {
      await create.promise
      return original(record)
    })
    const { service, sched } = tracker({
      getTxReceipt: vi.fn(),
    } as unknown as WithdrawalTrackerNode)
    const watching = service.watch({ ...minedRecord(), phaseEnteredAt: undefined })
    await vi.waitFor(() => expect(store.create).toHaveBeenCalledTimes(1))
    await service.dispose()
    create.resolve()
    await watching
    expect(store.get("wd-1")?.phaseEnteredAt).toBeUndefined()
    expect(sched.setInterval).not.toHaveBeenCalled()
  })
})
