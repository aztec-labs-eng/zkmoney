/**
 * Bridge-ins are followed in the background: the tracker asks the provider about every pending
 * record and saves where it ends, whether or not a view is open.
 */
import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import type {
  BridgeInProvider,
  BridgeInRecord,
  BridgeInStatus,
} from "../../src/core/services/crossChain/types"
import {
  bridgeInSentAs,
  createBridgeIns,
  KEY_BRIDGE_INS,
  type BridgeIns,
} from "../../src/engine/bridgeIns"
import { bridgeInTracker, readBridgeIn, type OriginChain } from "../../src/engine/bridgeInTracker"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { startRuntime, type Runtime } from "../../src/engine/runtime"
import { memoryStore } from "../../src/engine/store"

const TX_1 = `0x${"ab".repeat(32)}` as Hex
const TX_2 = `0x${"cd".repeat(32)}` as Hex
const FILL = `0x${"ef".repeat(32)}` as Hex
const SPED_UP = `0x${"5e".repeat(32)}` as Hex
const CANCEL = `0x${"cc".repeat(32)}` as Hex
const DEPOSITOR = `0x${"a1".repeat(20)}` as Address
const SPOKE_POOL = `0x${"b5".repeat(20)}` as Address
const CALL = { to: SPOKE_POOL, data: "0xb0b0" as Hex }

interface ChainTx {
  hash: Hex
  from: Address
  nonce: number
  to: Address
  input: Hex
  status: "success" | "reverted"
}

/**
 * The origin chain's RPC: blocks of mined transactions, and what its mempool holds. `time` is the
 * head's timestamp in ms; `fail` makes every read throw.
 */
function fakeChain() {
  const blocks: ChainTx[][] = [[]]
  const mempool = new Map<string, number>()
  const state = { fail: undefined as Error | undefined, time: 0 }
  const all = () => blocks.flat()
  const read = <A extends unknown[], R>(fn: (...args: A) => R) =>
    vi.fn(async (...args: A) => {
      if (state.fail) throw state.fail
      return fn(...args)
    })
  const origin = {
    receipt: read((_: number, hash: Hex) => all().find((tx) => tx.hash === hash)?.status),
    nonce: read(
      (_: number, hash: Hex) => mempool.get(hash) ?? all().find((tx) => tx.hash === hash)?.nonce,
    ),
    head: read(() => ({ number: BigInt(blocks.length - 1), time: state.time })),
    minedCount: read(
      (_: number, from: Address, block?: bigint) =>
        blocks
          .slice(0, block === undefined ? undefined : Number(block) + 1)
          .flat()
          .filter((tx) => tx.from === from).length,
    ),
    minedIn: read((_: number, block: bigint, from: Address, nonce: number) => {
      const tx = blocks[Number(block)]?.find((t) => t.from === from && t.nonce === nonce)
      return tx && { hash: tx.hash, to: tx.to, input: tx.input }
    }),
    token: read(() => ({ symbol: "USDC", decimals: 6 })),
  } satisfies OriginChain
  return {
    origin,
    state,
    /** Broadcasts `hash` with `nonce`; the RPC sees it unless `unseen`. */
    send(hash: Hex, nonce: number, unseen = false) {
      if (!unseen) mempool.set(hash, nonce)
    },
    /** Mines `txs` in a new block, after `empty` empty blocks. */
    mine(txs: Partial<ChainTx>[], empty = 0) {
      for (let i = 0; i < empty; i++) blocks.push([])
      blocks.push(
        txs.map((tx) => ({
          hash: CANCEL,
          from: DEPOSITOR,
          nonce: 0,
          to: SPOKE_POOL,
          input: CALL.data,
          status: "success",
          ...tx,
        })),
      )
      for (const tx of txs) if (tx.hash) mempool.delete(tx.hash)
    },
    /** `from`'s earlier transactions, each in its own block. */
    history(count: number, from = DEPOSITOR) {
      for (let nonce = 0; nonce < count; nonce++)
        this.mine([{ hash: `0x${nonce.toString(16).padStart(64, "0")}` as Hex, from, nonce }])
    },
  }
}

const record = (originTxHash: Hex, over: Partial<BridgeInRecord> = {}): BridgeInRecord => ({
  originTxHash,
  originChainId: 8453,
  depositor: DEPOSITOR,
  recipient: `0x${"f0".repeat(20)}`,
  symbol: "USDC",
  inputAmount: "20500000",
  outputAmount: "20000000000000000000",
  fee: "500000",
  status: "pending",
  startTime: 1,
  ...over,
})

const providerOf = (status: BridgeInProvider["status"]): BridgeInProvider => ({
  quote: vi.fn(),
  status,
})

describe("bridge-in store", () => {
  it("saves a report once, stamps its ending, and leaves an ended record alone", async () => {
    const store = createBridgeIns({ db: openDatabase(memoryBackend()) })
    await store.create(record(TX_1))
    const filled: BridgeInStatus = { status: "filled", fillTxHash: FILL }

    expect(await store.report(TX_1.toUpperCase(), filled, 99)).toMatchObject({
      status: "filled",
      fillTxHash: FILL,
      endTime: 99,
    })
    expect(await store.report(TX_1, { status: "refunded" }, 120)).toBeUndefined()
    expect(await store.get(TX_1)).toMatchObject({ status: "filled", endTime: 99 })
    expect(store.checkedAt.get().get(TX_1)).toBe(120)
  })

  it("carries over the records earlier builds kept in one blob", async () => {
    const backend = memoryBackend()
    const db = openDatabase(backend)
    await db.write(async (w) =>
      w.put(KEY_BRIDGE_INS, JSON.stringify({ [TX_1]: record(TX_1), bad: { status: "pending" } })),
    )
    const store = createBridgeIns({ db })
    expect((await store.all()).map((r) => r.originTxHash)).toEqual([TX_1])
  })
})

describe("bridgeInTracker task", () => {
  const runtimes: Runtime[] = []
  afterEach(() => {
    for (const runtime of runtimes.splice(0)) runtime.stop()
    vi.useRealTimers()
  })

  function harness(status: BridgeInProvider["status"], store?: BridgeIns, chain = fakeChain()) {
    const db = openDatabase(memoryBackend())
    const bridgeIns = store ?? createBridgeIns({ db })
    const visible = memoryStore(true)
    const provider = providerOf(vi.fn(status))
    const tracker = bridgeInTracker({
      store: bridgeIns,
      provider: () => provider,
      origin: chain.origin,
      now: () => 50,
    })
    const runtime = startRuntime([tracker], {
      db,
      milestones: { after: async () => true, reached: () => false },
      visible: visible.readonly,
      pace: createPace(),
      now: () => Date.now(),
    })
    runtimes.push(runtime)
    return { store: bridgeIns, provider, chain, tracker, runtime, visible }
  }

  it("asks only about pending records and saves each one's ending", async () => {
    const store = createBridgeIns({ db: openDatabase(memoryBackend()) })
    await store.create(record(TX_1))
    await store.create(record(TX_2, { status: "refunded", endTime: 5 }))
    const h = harness(async () => ({ status: "expired" }), store)
    await h.runtime.wake(h.tracker)

    expect(h.provider.status).toHaveBeenCalledTimes(1)
    expect(h.provider.status).toHaveBeenCalledWith(8453, TX_1)
    expect(await store.get(TX_1)).toMatchObject({ status: "expired", endTime: 50 })
    expect((await store.get(TX_2))?.endTime).toBe(5)
  })

  it("asks nothing while no bridge-in is pending", async () => {
    const h = harness(async () => ({ status: "pending" }))
    await h.runtime.wake(h.tracker)
    expect(h.provider.status).not.toHaveBeenCalled()
  })

  it("keeps asking every 10 s, every minute hidden, until the bridge fills", async () => {
    vi.useFakeTimers()
    const store = createBridgeIns({ db: openDatabase(memoryBackend()) })
    await store.create(record(TX_1))
    const reply: { status?: BridgeInStatus } = {}
    const h = harness(async () => reply.status, store)
    const reads = () => (h.provider.status as ReturnType<typeof vi.fn>).mock.calls.length
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(1)
    // Unknown to the provider yet: still pending, and the read is noted.
    expect(store.checkedAt.get().get(TX_1)).toBe(50)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads()).toBe(2)
    h.visible.set(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads()).toBe(3)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(reads()).toBe(3)
    reply.status = { status: "filled", fillTxHash: FILL }
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toBe(4)
    expect((await store.get(TX_1))?.status).toBe("filled")
    await vi.advanceTimersByTimeAsync(120_000)
    expect(reads()).toBe(4)
  })

  it("fails a bridge-in whose origin call reverted, and keeps it pending when the receipt read fails", async () => {
    vi.useFakeTimers()
    const store = createBridgeIns({ db: openDatabase(memoryBackend()) })
    await store.create(record(TX_1))
    const chain = fakeChain()
    chain.state.fail = new Error("rpc down")
    const h = harness(async () => undefined, store, chain)
    await vi.advanceTimersByTimeAsync(0)
    expect(chain.origin.receipt).toHaveBeenCalledWith(8453, TX_1)
    expect((await store.get(TX_1))?.status).toBe("pending")
    chain.state.fail = undefined
    chain.mine([{ hash: TX_1, status: "reverted" }])
    // A failed pass backs off before the next.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await store.get(TX_1)).toMatchObject({ status: "failed", endTime: 50 })
    expect(h.provider.status).toHaveBeenCalledTimes(2)
  })

  it("follows a sped-up resend to its hash, and fills it from the provider's word on that hash", async () => {
    vi.useFakeTimers()
    const store = createBridgeIns({ db: openDatabase(memoryBackend()) })
    await store.create(record(TX_1, { call: CALL }))
    const chain = fakeChain()
    chain.history(3)
    chain.send(TX_1, 3)
    const filled = { status: "filled" as const, fillTxHash: FILL }
    const h = harness(async (_, hash) => (hash === SPED_UP ? filled : undefined), store, chain)
    const shown: number[] = []
    store.list.subscribe(() => {
      const { records, hydrated } = store.list.get()
      if (hydrated) shown.push(records.length)
    })
    await vi.advanceTimersByTimeAsync(0)
    // The tracker learns the call's nonce while it waits.
    expect(await store.get(TX_1)).toMatchObject({ status: "pending", nonce: 3 })
    expect(store.checkedAt.get().get(TX_1)).toBe(50)

    chain.mine([{ hash: SPED_UP, nonce: 3, ...CALL }], 40)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await store.get(TX_1)).toBeUndefined()
    const moved = await store.get(SPED_UP)
    expect(moved).toMatchObject({
      originTxHash: SPED_UP,
      replacedHashes: [TX_1],
      nonce: 3,
      status: "filled",
      fillTxHash: FILL,
      endTime: 50,
    })
    expect(h.provider.status).toHaveBeenLastCalledWith(8453, SPED_UP)
    expect(bridgeInSentAs(moved!, TX_1.toUpperCase())).toBe(true)
    expect([...store.checkedAt.get().keys()]).toEqual([SPED_UP])
    // The move is one write: the list never shows both hashes, or neither.
    expect(new Set(shown)).toEqual(new Set([1]))
  })

  it("says a bridge-in another call replaced didn't go through", async () => {
    vi.useFakeTimers()
    const store = createBridgeIns({ db: openDatabase(memoryBackend()) })
    await store.create(record(TX_1, { call: CALL, nonce: 0 }))
    const chain = fakeChain()
    chain.mine([{ hash: CANCEL, nonce: 0, to: DEPOSITOR, input: "0x" }])
    harness(async () => undefined, store, chain)
    await vi.advanceTimersByTimeAsync(0)
    expect(await store.get(TX_1)).toMatchObject({ status: "failed", endTime: 50 })
  })

  it("leaves a record pending when its read fails, and backs off when every read does", async () => {
    vi.useFakeTimers()
    const store = createBridgeIns({ db: openDatabase(memoryBackend()) })
    await store.create(record(TX_1))
    const h = harness(async () => Promise.reject(new Error("down")), store)
    const reads = () => (h.provider.status as ReturnType<typeof vi.fn>).mock.calls.length
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(1)
    expect((await store.get(TX_1))?.status).toBe("pending")
    // The first retry waits the base backoff, the next twice that.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads()).toBe(2)
    await vi.advanceTimersByTimeAsync(19_999)
    expect(reads()).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toBe(3)
  })
})

describe("readBridgeIn", () => {
  const read = (
    chain: ReturnType<typeof fakeChain>,
    over: Partial<BridgeInRecord> = { call: CALL },
    status: BridgeInStatus | undefined = undefined,
  ) =>
    readBridgeIn(record(TX_1, over), {
      provider: providerOf(async () => status),
      origin: chain.origin,
    })

  it("takes the provider's word over the origin chain's", async () => {
    const chain = fakeChain()
    chain.mine([{ hash: TX_1, status: "reverted" }])
    expect((await read(chain, {}, { status: "filled", fillTxHash: FILL })).status).toEqual({
      status: "filled",
      fillTxHash: FILL,
    })
    expect(chain.origin.receipt).not.toHaveBeenCalled()
  })

  it("fails a bridge-in whose origin call reverted, and keeps one that landed pending", async () => {
    const chain = fakeChain()
    chain.mine([{ hash: TX_1, status: "reverted" }])
    expect((await read(chain)).status).toEqual({ status: "failed" })
    const landed = fakeChain()
    landed.mine([{ hash: TX_1 }])
    expect((await read(landed)).status).toEqual({ status: "pending" })
    expect(landed.origin.minedCount).not.toHaveBeenCalled()
  })

  it("keeps an unmined call pending however long its nonce stays unused", async () => {
    const chain = fakeChain()
    chain.history(2)
    chain.send(TX_1, 2)
    // Other senders' blocks go by.
    chain.mine([{ from: `0x${"99".repeat(20)}`, nonce: 0 }], 10_000)
    const { record: known, status } = await read(chain)
    expect(status).toEqual({ status: "pending" })
    expect(known.nonce).toBe(2)
    // A known nonce is not read again: one count a pass.
    chain.origin.nonce.mockClear()
    await read(chain, { call: CALL, nonce: 2 })
    expect(chain.origin.nonce).not.toHaveBeenCalled()
    expect(chain.origin.minedCount).toHaveBeenCalledTimes(2)
  })

  it("keeps a call the RPC never saw pending, with no hint to find it by", async () => {
    const chain = fakeChain()
    chain.mine([{ hash: CANCEL, nonce: 0, to: DEPOSITOR, input: "0x" }])
    expect(await read(chain)).toMatchObject({ status: { status: "pending" } })
    expect(chain.origin.minedCount).not.toHaveBeenCalled()
  })

  it("moves a bridge-in to the hash of the same call resent with its nonce", async () => {
    const chain = fakeChain()
    chain.history(5)
    chain.send(TX_1, 5)
    chain.mine([{ hash: SPED_UP, nonce: 5, ...CALL }], 3_000)
    chain.mine([{ nonce: 6, hash: CANCEL }], 500)
    const { record: moved, status } = await read(chain, { call: CALL, replacedHashes: [TX_2] })
    expect(moved).toMatchObject({ originTxHash: SPED_UP, nonce: 5, replacedHashes: [TX_2, TX_1] })
    expect(status).toEqual({ status: "pending" })
    // Found by bisecting from the head, not by walking every block.
    expect(chain.origin.minedCount.mock.calls.length).toBeLessThan(40)
    expect(chain.origin.minedIn).toHaveBeenCalledTimes(1)
  })

  it("fails a bridge-in whose nonce another call took", async () => {
    const chain = fakeChain()
    chain.send(TX_1, 0)
    chain.mine([{ hash: CANCEL, nonce: 0, to: DEPOSITOR, input: "0x" }])
    expect((await read(chain)).status).toEqual({ status: "failed" })
    // Another call's data to the same contract is not a resend.
    const other = fakeChain()
    other.mine([{ hash: CANCEL, nonce: 0, input: "0xdead" }])
    expect((await read(other, { call: CALL, nonce: 0 })).status).toEqual({ status: "failed" })
  })

  it("trusts a send-time nonce hint only to find a resend", async () => {
    const resent = fakeChain()
    resent.mine([{ hash: SPED_UP, nonce: 0, ...CALL }])
    const found = await read(resent, { call: CALL, nonceHint: 0 })
    expect(found.record).toMatchObject({ originTxHash: SPED_UP, nonce: 0 })
    expect(found.record).not.toHaveProperty("nonceHint")

    // The hint was off: another call at it says nothing about ours.
    const off = fakeChain()
    off.mine([{ hash: CANCEL, nonce: 0, to: DEPOSITOR, input: "0x" }])
    const missed = await read(off, { call: CALL, nonceHint: 0 })
    expect(missed.status).toEqual({ status: "pending" })
    // With no expiry to end the search, the hint is dropped.
    expect(missed.record).not.toHaveProperty("nonceHint")
  })

  it("follows a resend just past a missed hint", async () => {
    const chain = fakeChain()
    chain.mine([{ hash: CANCEL, nonce: 0, to: DEPOSITOR, input: "0x" }])
    chain.mine([{ hash: SPED_UP, nonce: 1, ...CALL }], 20)
    const found = await read(chain, { call: CALL, nonceHint: 0, quoteExpiresAt: 1_000 })
    expect(found.record).toMatchObject({ originTxHash: SPED_UP, nonce: 1, replacedHashes: [TX_1] })
    expect(found.record).not.toHaveProperty("nonceHint")
    expect(found.status).toEqual({ status: "pending" })
  })

  it("fails a missed hint with no resend near it once the quote expired", async () => {
    const chain = fakeChain()
    chain.mine([{ hash: CANCEL, nonce: 0, to: DEPOSITOR, input: "0x" }])
    chain.mine([{ hash: TX_2, nonce: 1, input: "0xdead" }])
    chain.state.time = 1_000
    const over = { call: CALL, nonceHint: 0, quoteExpiresAt: 1_000 }
    // Not yet past expiry: the hint is kept for the next read.
    const early = await read(chain, over)
    expect(early.status).toEqual({ status: "pending" })
    expect(early.record.nonceHint).toBe(0)
    chain.state.time = 1_001
    expect((await read(chain, over)).status).toEqual({ status: "failed" })
  })

  it("fails a call nothing mined in place of once its quote expired", async () => {
    const chain = fakeChain()
    chain.history(2)
    chain.state.time = 5_000
    // Unknown to the RPC, its nonce learned on an earlier read and still unused.
    expect((await read(chain, { call: CALL, nonce: 2, quoteExpiresAt: 4_999 })).status).toEqual({
      status: "failed",
    })
    expect((await read(chain, { call: CALL, nonce: 2, quoteExpiresAt: 5_000 })).status).toEqual({
      status: "pending",
    })
    expect((await read(chain, { call: CALL, nonce: 2 })).status).toEqual({ status: "pending" })
    // The RPC still holds it: it either mines and reverts, or is dropped.
    chain.send(TX_1, 2)
    expect((await read(chain, { call: CALL, nonce: 2, quoteExpiresAt: 4_999 })).status).toEqual({
      status: "pending",
    })
    // A send-time hint the chain has not reached counts the same.
    const hinted = fakeChain()
    hinted.history(2)
    hinted.state.time = 5_000
    expect(
      (await read(hinted, { call: CALL, nonceHint: 2, quoteExpiresAt: 4_999 })).status,
    ).toEqual({ status: "failed" })
  })

  it("keeps the provider's word over an expired quote", async () => {
    const chain = fakeChain()
    chain.state.time = 5_000
    const filled: BridgeInStatus = { status: "filled", fillTxHash: FILL }
    expect((await read(chain, { call: CALL, nonce: 0, quoteExpiresAt: 1 }, filled)).status).toBe(
      filled,
    )
  })

  it("keeps an earlier record with no call pending once its nonce passes", async () => {
    const chain = fakeChain()
    chain.mine([{ hash: CANCEL, nonce: 0, to: DEPOSITOR, input: "0x" }])
    expect((await read(chain, { nonce: 0 })).status).toEqual({ status: "pending" })
  })

  it("never fails a bridge-in on a read error", async () => {
    const down = new Error("rpc down")
    const chain = fakeChain()
    chain.send(TX_1, 0)
    chain.mine([{ hash: CANCEL, nonce: 0, to: DEPOSITOR, input: "0x" }])
    chain.origin.minedIn.mockRejectedValueOnce(down)
    await expect(read(chain)).rejects.toBe(down)
  })
})
