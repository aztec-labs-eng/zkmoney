// @vitest-environment node
/** A reorg of a landed broadcast: the pass reopens it with its Operation, and the Task decides it. */
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import type { BroadcastRelay } from "../../../src/engine/deposits/broadcastRelays"
import {
  broadcastJob,
  sipaBroadcasts,
  type BroadcastExecutor,
} from "../../../src/engine/deposits/sipaBroadcasts"
import { createSipaDeposits } from "../../../src/engine/deposits/sipaDeposits"
import { createOperations } from "../../../src/engine/operations/operations"
import { reorgPass } from "../../../src/engine/runtime/reorgPass"
import { startRuntime, type Runtime } from "../../../src/engine/runtime/runtime"
import { fixed } from "../../../src/engine/runtime/service"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"

const SIPA = "0x00000000000000000000000000000000000000a1" as Address
const DAI = "0x00000000000000000000000000000000000000da" as Address
const relay = (attempt: number): BroadcastRelay => ({
  token: DAI,
  requestId: `0x${String(attempt).padStart(64, "0")}` as Hex,
  deadline: 9_000,
  attempt,
})

const runtimes: Runtime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
})

/** A session whose address published once, in `0x1`. Each send asks one sweep request. */
async function published() {
  const db = openDatabase(memoryBackend())
  let clock = 1_000_000
  const now = () => clock
  const operations = createOperations({ db, now })
  const store = createSipaDeposits({ db, account: true, now })
  /** What the node says of each hash. One it does not know reads as dropped. */
  const txs = new Map<string, TxStatus>()
  /** Whether the executor finds the broadcast on chain, by a landing it recorded or another tx's. */
  let seen = false
  const sent: string[] = []
  const executor: BroadcastExecutor = {
    landed: async () => seen,
    send: async (_job, { onTxHash }) => {
      const txHash = `0x${sent.length + 1}`
      await onTxHash(txHash, [DAI], [relay(sent.length)])
      sent.push(txHash)
      txs.set(txHash, TxStatus.PROPOSED)
      return txHash
    },
    onLanded: () => void (seen = true),
    onDropped: async () => void (seen = false),
  }
  const { task } = sipaBroadcasts<object>({
    wallet: fixed("wallet", {}),
    db,
    store,
    operations,
    executors: () => ({ slot: executor, registration: executor, rotation: executor }),
    txState: async (_wallet, txHash) =>
      txs.get(txHash) === TxStatus.PENDING ? "pending" : txs.has(txHash) ? "included" : "dropped",
    runExclusive: (attempt) => attempt(),
    describe: () => ({ flow: "deposit", summary: "Deposit address" }),
    now,
  })
  const runtime = startRuntime([task], {
    db: openDatabase(memoryBackend()),
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  runtimes.push(runtime)
  const pass = reorgPass({
    operationStorage: operations,
    broadcasts: { db, store, operations },
    now,
  })
  const node = {
    getTxReceipt: async (txHash: string) => ({ status: txs.get(txHash) ?? TxStatus.DROPPED }),
  }
  await store.oweBroadcast(SIPA, { kind: "deposit", source: { type: "slot" } })
  const job = () => broadcastJob(store.view.get().records, SIPA)
  const operation = () =>
    operations.view.get().records.find((op) => op.operationId === job()?.operationId)
  const run = () => runtime.wake(task)
  await run()
  return {
    operations,
    txs,
    sent,
    job,
    operation,
    /** The reorg pass reads every receipt once. */
    reorg: () => pass({ node, networkId: "0xnet" }),
    run,
    /** Time passes until the job may be tried again. */
    wait: () => void (clock = job()?.retryAt ?? clock),
    /** The broadcast is found on chain, in a tx this wallet did not save. */
    find: () => void (seen = true),
  }
}

describe("a landed broadcast whose tx leaves the chain", () => {
  it("is sent again once the tx is dropped for good, without the requests that went with it", async () => {
    const p = await published()
    expect(p.job()).toMatchObject({ state: "landed", relays: [relay(0)] })
    p.txs.delete("0x1")

    await p.reorg()
    expect(p.job()).toMatchObject({ state: "sent", relays: [], sentRelays: [relay(0)] })
    expect(p.operation()).toMatchObject({ state: "sent", txHash: "0x1" })
    const reopened = p.operations.offChain.get()

    await p.run()
    expect(p.job()).toMatchObject({
      state: "queued",
      failure: { code: "deposit.broadcastDropped" },
      relays: [],
    })
    // An allowance the tx opened, read again since the pass, is gone with it.
    expect(p.operations.offChain.get()).toBeGreaterThan(reopened)
    p.wait()
    await p.run()
    expect(p.sent).toEqual(["0x1", "0x2"])
    expect(p.job()).toMatchObject({ state: "landed", relays: [relay(1)] })
    expect(p.operation()).toMatchObject({ state: "settled", txHash: "0x2" })
  })

  it("waits for the tx while a node holds it, and is not sent twice once it is included again", async () => {
    const p = await published()
    p.txs.set("0x1", TxStatus.PENDING)

    await p.reorg()
    await p.run()
    expect(p.job()?.state).toBe("sent")
    p.txs.set("0x1", TxStatus.PROPOSED)
    await p.run()
    expect(p.job()).toMatchObject({ state: "landed", relays: [relay(0)] })
    expect(p.operation()).toMatchObject({ state: "settled", txHash: "0x1" })
    expect(p.sent).toEqual(["0x1"])
  })

  it("stays landed once found on chain, however often the pass reads the tx that dropped", async () => {
    const p = await published()
    p.txs.delete("0x1")
    await p.reorg()
    await p.run()
    p.find()
    p.wait()
    await p.run()
    expect(p.job()?.state).toBe("landed")

    await p.reorg()
    expect(p.job()?.state).toBe("landed")
    expect(p.sent).toEqual(["0x1"])
  })

  it("is left alone once its tx is final", async () => {
    const p = await published()
    p.txs.set("0x1", TxStatus.FINALIZED)
    await p.reorg()
    p.txs.delete("0x1")

    await p.reorg()
    expect(p.job()?.state).toBe("landed")
    expect(p.operation()).toMatchObject({ state: "settled", finalized: true })
  })

  it("reopens with its Operation in one write, or neither does", async () => {
    const p = await published()
    p.txs.delete("0x1")
    const { apply } = p.operations
    p.operations.apply = async (id, event, w) => {
      if (event.type === "demoted") throw new Error("storage full")
      return apply(id, event, w)
    }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await p.reorg()
    warn.mockRestore()
    expect(p.job()).toMatchObject({ state: "landed", relays: [relay(0)] })
    expect(p.operation()?.state).toBe("settled")

    p.operations.apply = apply
    await p.reorg()
    expect(p.job()?.state).toBe("sent")
  })
})
