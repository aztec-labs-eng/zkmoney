/**
 * The Task that requests a burn's release again: once for a request that expired unrun, as the next
 * attempt, and once for a proven burn whose record keeps no request. It builds a request from the
 * finalization data on record, else from the burn's recovery events. It asks nothing while a
 * request can still run or a batch may still land, asks again for one whose batch failed or a prune
 * dropped, leaves a released burn alone and one the allowance does not cover waiting, and reads a
 * fixed number of things a pass, taking the burns in turn. The Operations store and the reorg pass
 * are real.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import {
  MAX_SPONSORED_CALLS,
  RELAY_EXPIRY_MARGIN_MS,
  type WithdrawalFinalizationReader,
} from "@obsidion/sdk"
import {
  encodeFinalizationData,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import type { Address, Hex } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { UNRECORDED_REQUEST_WAIT_MS } from "../../../src/engine/deposits/broadcastRelays"
import { WalletError } from "../../../src/engine/errors"
import { createOperations, type Operations } from "../../../src/engine/operations/operations"
import { reorgPass } from "../../../src/engine/runtime/reorgPass"
import { startRuntime, type Runtime } from "../../../src/engine/runtime/runtime"
import { fixed } from "../../../src/engine/runtime/service"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { releaseRequests, type OwedRelease } from "../../../src/engine/withdrawals/releaseRequests"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  FINALIZATION_DATA,
  FINALIZATION_REQUEST,
  L2_TOKEN,
  MINUTE,
  OTHER_PORTAL,
  PORTAL,
  PROVEN_AT,
  deploymentOf,
  provenBurn,
  requestId,
  txHash,
} from "./releaseFixtures"

/** A request's deadline, in seconds: two hours after the proof. */
const DEADLINE = (PROVEN_AT + 120 * MINUTE) / 1000
/** The first moment a request with `DEADLINE` counts as expired. */
const EXPIRED = DEADLINE * 1000 + RELAY_EXPIRY_MARGIN_MS + 1
/** A portal the page's deployment lists no release contracts for. */
const UNSERVED_PORTAL = `0x${"72".repeat(20)}` as Address

/** What the recovery events hold of a rebuilt burn: other data than the fixture's records keep. */
const RECOVERED: WithdrawalFinalizationData = { ...FINALIZATION_DATA, randomness: new Fr(0x5eedn) }
/** Finalization data as a record keeps it. */
const encoded = (data: WithdrawalFinalizationData) =>
  `0x${encodeFinalizationData(data).toString("hex")}` as Hex

/** The Operation and the tx of the `n`th batch planned. */
const batchId = (n: number) => `batch${n}`
const batchHash = (n: number) => `0x${(0xba7c0000 + n).toString(16).padStart(64, "0")}` as Hex

/** What the node answers for a tx. */
const RECEIPTS = {
  pending: { status: TxStatus.PENDING },
  included: {
    status: TxStatus.PROPOSED,
    blockNumber: 7,
    executionResult: TxExecutionResult.SUCCESS,
  },
  dropped: { status: TxStatus.DROPPED },
} as const

/** A burn whose own tx requested its release, at `DEADLINE`. */
const requested = (n: number, over: Partial<WithdrawalRecord> = {}) =>
  provenBurn(n, { relay: { requestId: requestId(n), deadline: DEADLINE, attempt: 0 }, ...over })
/** What a rescan's record of a burn lacks: its finalization data. This device saw it proven at `PROVEN_AT`. */
const REBUILT = { rebuilt: true, finalizationRequest: undefined } as const
const on = (portal: Address) => ({ portal, l2Token: L2_TOKEN.toString() })

let backend: MemoryBackend
let clock: number
/** How far the device's clock runs ahead of L1's, in ms. */
let ahead: number
const runtimes: Runtime[] = []

beforeEach(() => {
  backend = memoryBackend()
  clock = EXPIRED
  ahead = 0
})
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
  vi.restoreAllMocks()
})

/** The account's withdrawals and Operations over the shared database. */
function open() {
  const db = openDatabase(backend)
  const deps = { db, now: () => clock }
  return { db, store: createWithdrawals(deps), operations: createOperations(deps) }
}

/** The request of burn `n`, and where the batch that made it stands. */
async function requestOf({ store, operations }: ReturnType<typeof open>, n: number) {
  const relay = (await store.get(`w${n}`))?.relay
  const batch = relay?.operationId ? await operations.get(relay.operationId) : undefined
  return { ...relay, state: batch?.state, txHash: batch?.txHash }
}

/** One page: its stores and Task over the shared database, the chain it reads and the sponsor that plans its batches. */
async function page(records: readonly ReturnType<typeof provenBurn>[]) {
  const stores = open()
  const { db, store, operations } = stores
  await store.ready
  for (const record of records) await store.create(record)

  const chain = {
    /** Every tx the sponsor sent, and what became of it. */
    txs: new Map<string, keyof typeof RECEIPTS>(),
    /** The withdrawals L1 reads as released, on the live portal and on another. */
    spent: new Set<Hex>(),
    spentElsewhere: new Set<Hex>(),
    /** The finalization data the account's recovery events hold, by burn tx. */
    recovered: new Map<string, WithdrawalFinalizationData>(),
  }
  const reads = {
    rails: 0,
    l1Time: 0,
    deployments: [] as Address[],
    spent: [] as Hex[],
    /** The burn txs whose recovery events were read. */
    recovered: [] as string[],
  }
  const sponsor = {
    /** The burns of each batch asked for, with the attempt each request is. */
    planned: [] as { localId: string; attempt: number }[][],
    /** The finalization data each burn's request was last built from, as a record keeps it. */
    data: new Map<string, Hex>(),
    sent: [] as string[],
    /** What a fresh page read of the first burn's request when `onTxHash` resolved, per send. */
    durable: [] as Awaited<ReturnType<typeof requestOf>>[],
    /** The records whose requests the allowance does not cover. */
    uncovered: new Set<string>(),
    /** Why the rail makes no batch, if it does not. */
    refusal: undefined as Error | undefined,
    /** What happens while a batch is proven. */
    whileProven: async () => {},
  }
  const state = { busy: false, rails: true }
  const reader = (spent: ReadonlySet<Hex>) =>
    ({
      isSpent: async (withdrawalId: Hex) => {
        reads.spent.push(withdrawalId)
        return spent.has(withdrawalId)
      },
    } as unknown as WithdrawalFinalizationReader)

  const requests = releaseRequests({
    needs: { wallet: fixed("wallet", {}) },
    db,
    store,
    operations,
    rails: async () => {
      reads.rails++
      return state.rails
        ? {
            finalizationReader: reader(chain.spent),
            deployment: on(PORTAL),
            readerForDeployment: () => reader(chain.spentElsewhere),
          }
        : null
    },
    releaseDeployment: async (portal) => {
      reads.deployments.push(portal)
      return portal === UNSERVED_PORTAL ? undefined : deploymentOf(portal)
    },
    l1: () => ({
      getBlock: async () => {
        reads.l1Time++
        return { timestamp: BigInt(Math.ceil((clock - ahead) / 1000)) } as never
      },
    }),
    recoveredData: async (_services, { record }) => {
      reads.recovered.push(record.l2TxHash)
      return chain.recovered.get(record.l2TxHash)
    },
    busy: () => state.busy,
    plan: async (_services, burns: readonly OwedRelease[]) => {
      sponsor.planned.push(
        burns.map(({ record, attempt }) => ({ localId: record.localId, attempt })),
      )
      for (const { record, finalizationData } of burns)
        sponsor.data.set(record.localId, encoded(finalizationData))
      if (sponsor.refusal) throw sponsor.refusal
      const covered = burns.filter(({ record }) => !sponsor.uncovered.has(record.localId))
      if (covered.length === 0) return undefined
      const batch = sponsor.planned.length
      const operationId = batchId(batch)
      const hash = batchHash(batch)
      return {
        operationId,
        burns: covered,
        requests: covered.map((_, i) => ({
          requestId: requestId(batch * 100 + i),
          deadline: BigInt(DEADLINE) + 86_400n * BigInt(batch),
          maxCost: 1n,
        })),
        // The wait for the tx ends before the chain includes it, so the chain settles the Operation.
        send: async (onTxHash) => {
          const input = { operationId, flow: "withdraw", summary: "", background: true }
          await operations.begin(input)
          try {
            await sponsor.whileProven()
            await onTxHash(hash)
          } catch (err) {
            await operations.apply(operationId, { type: "failed", at: clock })
            throw err
          }
          sponsor.durable.push(await requestOf(open(), Number(covered[0]!.record.localId.slice(1))))
          chain.txs.set(hash, "pending")
          sponsor.sent.push(hash)
          operations.release(operationId)
        },
      }
    },
    now: () => clock,
  })
  /** Where the Runtime keeps the backoff of a Task whose run failed. */
  const backoffs = memoryBackend()
  const runtime = startRuntime([requests], {
    db: openDatabase(backoffs),
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => clock,
    sinceLoad: () => performance.now(),
  })
  runtimes.push(runtime)
  const record = async (n: number) => (await store.get(`w${n}`))!
  const request = (n: number) => requestOf(stores, n)
  const pass = () => runtime.wake(requests)
  const node = {
    getTxReceipt: async (hash: unknown) => RECEIPTS[chain.txs.get(String(hash)) ?? "dropped"],
  }
  const reorg = reorgPass({ operationStorage: operations, now: () => clock })
  /** The chain answers `state` for a batch's tx, and the session settles its Operation from it. */
  const settle = async (batch: number, state: keyof typeof RECEIPTS) => {
    chain.txs.set(batchHash(batch), state)
    await operations.resolveSent(node as Parameters<Operations["resolveSent"]>[0])
  }
  /** A prune drops a batch's tx, and the reorg pass sees it. */
  const prune = async (batch: number) => {
    chain.txs.set(batchHash(batch), "dropped")
    await reorg({ node, networkId: "0xnet" })
  }
  return { ...stores, chain, reads, sponsor, state, record, request, backoffs, pass, settle, prune }
}

describe("releaseRequests", () => {
  it("asks once for an expired request, as the next attempt, and nothing more once its batch lands", async () => {
    const p = await page([requested(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 1 }]])
    expect(p.sponsor.sent).toEqual([batchHash(1)])
    // Built from the data its record keeps: no recovery event is read.
    expect(p.sponsor.data.get("w1")).toBe(FINALIZATION_REQUEST)
    expect(p.reads.recovered).toEqual([])
    const request = { requestId: requestId(100), deadline: DEADLINE + 86_400, attempt: 1 }
    expect(await p.request(1)).toEqual({
      ...request,
      operationId: batchId(1),
      state: "sent",
      txHash: batchHash(1),
    })

    // While its tx is pending, a pass asks nothing more.
    await p.settle(1, "pending")
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    await p.settle(1, "included")
    expect(await p.request(1)).toMatchObject({ ...request, state: "settled" })
    // The request that landed can still run.
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)
  })

  it("saves a batch's hash and all its requests in one write, before the node takes its tx", async () => {
    const p = await page([requested(1), requested(2)])
    const commits: string[][] = []
    p.db.onCommit((ops) =>
      commits.push(ops.flatMap(([key, value]) => (value?.includes(batchId(1)) ? [key] : []))),
    )
    await p.pass()
    // The Operation begins on its own; its hash and the two requests commit together.
    expect(commits.map((keys) => keys.length)).toEqual([1, 3])
    const saved = { requestId: requestId(100), state: "sent", txHash: batchHash(1) }
    expect(p.sponsor.durable).toMatchObject([saved])
  })

  it("asks nothing, and reads nothing, while every request can still run", async () => {
    clock = EXPIRED - 1
    const second = { requestId: requestId(2), deadline: DEADLINE, attempt: 1 }
    const p = await page([requested(1), requested(2, { relay: second })])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads).toEqual({ rails: 0, l1Time: 0, deployments: [], spent: [], recovered: [] })
  })

  it("asks once for each request that L1 let expire, on a device whose clock is days ahead", async () => {
    ahead = 2 * 86_400_000
    clock = PROVEN_AT + ahead
    const p = await page([requested(1)])
    await p.pass()
    clock += 60 * MINUTE
    await p.pass()
    expect(p.sponsor.planned).toEqual([])

    clock = EXPIRED + ahead
    await p.pass()
    await p.settle(1, "included")
    await p.pass()
    clock += 60 * MINUTE
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 1 }]])
  })

  it("asks a proven burn no tx requested for its first request, once a relayer has had its time", async () => {
    clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS - 1
    const p = await page([provenBurn(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])

    clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 0 }]])
    expect(await p.request(1)).toMatchObject({ attempt: 0, txHash: batchHash(1) })
  })

  it("asks a rebuilt burn's first request from its recovery events, once this device has seen it proven for a relayer's time", async () => {
    clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS - 1
    const p = await page([provenBurn(1, REBUILT)])
    p.chain.recovered.set(txHash(1), RECOVERED)
    await p.pass()
    // The burn is older than the wait, but its own request may still run.
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads.recovered).toEqual([])

    clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 0 }]])
    expect(p.sponsor.data.get("w1")).toBe(encoded(RECOVERED))
    expect(await p.request(1)).toMatchObject({ attempt: 0, txHash: batchHash(1) })
  })

  it("asks nothing for a rebuilt burn while the recovery events do not hold it, and asks for the rest", async () => {
    const p = await page([provenBurn(1, REBUILT), requested(2)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w2", attempt: 1 }]])
    expect((await p.record(1)).relay).toBeUndefined()

    // The PXE has synced the burn by a later pass.
    await p.settle(1, "included")
    p.chain.recovered.set(txHash(1), RECOVERED)
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 0 }])
  })

  it("asks again as the same attempt once its batch failed", async () => {
    const p = await page([requested(1)])
    await p.pass()
    await p.settle(1, "dropped")
    await p.pass()
    expect(p.sponsor.planned).toEqual([
      [{ localId: "w1", attempt: 1 }],
      [{ localId: "w1", attempt: 1 }],
    ])
    expect(await p.request(1)).toMatchObject({
      requestId: requestId(200),
      attempt: 1,
      state: "sent",
      txHash: batchHash(2),
    })
  })

  it("asks again as the same attempt once a prune drops the tx it was included in", async () => {
    const p = await page([requested(1)])
    await p.pass()
    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    // The pruned tx may be included again until the chain says it dropped.
    await p.prune(1)
    expect(await p.request(1)).toMatchObject({ attempt: 1, state: "sent" })
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    await p.settle(1, "dropped")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 1 }])
  })

  it("asks for another burn only once the batch in flight is included, final or not", async () => {
    const p = await page([requested(1), requested(2, { relay: undefined, phaseEnteredAt: clock })])
    await p.pass()
    clock += UNRECORDED_REQUEST_WAIT_MS
    await p.settle(1, "pending")
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w2", attempt: 0 }])
    expect(await p.request(1)).toMatchObject({ txHash: batchHash(1) })
  })

  it("asks again for an included request that expired before its tx was final", async () => {
    const p = await page([requested(1)])
    await p.pass()
    await p.settle(1, "included")
    clock = EXPIRED + 86_400_000
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 2 }])
  })

  it("starts no second batch while one is being proven", async () => {
    const p = await page([requested(1), requested(2, { relay: undefined, phaseEnteredAt: clock })])
    let proven!: () => void
    p.sponsor.whileProven = () => new Promise((resolve) => (proven = resolve))
    const first = p.pass()
    await vi.waitFor(() => expect(proven).toBeDefined())
    expect((await p.operations.get(batchId(1)))?.state).toBe("local")
    clock += UNRECORDED_REQUEST_WAIT_MS
    const second = p.pass()
    proven()
    await Promise.all([first, second])
    expect(p.sponsor.planned).toHaveLength(1)
  })

  it("asks nothing after a reload while the batch in flight may still land, or cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await (await page([requested(1)])).pass()
    // The batch's request has expired by now, though its tx may still land.
    clock = EXPIRED + 86_400_000
    const range = backend.range
    backend.range = (prefix, opts) =>
      prefix.includes("operations")
        ? Promise.reject(new WalletError("unknown", "read failed"))
        : range(prefix, opts)
    const unread = await page([])
    await unread.pass()
    expect(unread.sponsor.planned).toEqual([])

    backend.range = range
    const p = await page([])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 2 }]])
  })

  it("saves the requests the allowance covers, and leaves the other burns waiting for it", async () => {
    const p = await page([1, 2, 3, 4].map((n) => requested(n)))
    for (const id of ["w2", "w4"]) p.sponsor.uncovered.add(id)
    await p.pass()
    expect(p.sponsor.sent).toEqual([batchHash(1)])
    expect(await p.request(1)).toMatchObject({ requestId: requestId(100), attempt: 1 })
    expect(await p.request(3)).toMatchObject({ requestId: requestId(101), attempt: 1 })
    for (const n of [2, 4]) expect((await p.record(n)).relay).toEqual(requested(n).relay)

    p.sponsor.uncovered.clear()
    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned[1]!.map(({ localId }) => localId)).toEqual(["w2", "w4"])
    expect(p.sponsor.sent).toEqual([batchHash(1), batchHash(2)])
  })

  it("takes the burns in turn, so those the allowance never covers hold up no other", async () => {
    const all = Array.from({ length: 2 * MAX_SPONSORED_CALLS + 1 }, (_, i) => i + 1)
    const p = await page(all.map((n) => requested(n)))
    for (const n of all.slice(0, -1)) p.sponsor.uncovered.add(`w${n}`)
    await p.pass()
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    await p.pass()
    expect(p.sponsor.sent).toEqual([batchHash(3)])
    expect(await p.request(all.length)).toMatchObject({ txHash: batchHash(3) })
  })

  it.each([
    ["a reorg took one of its burns back", { phase: "l2_mined" }],
    [
      "the user released one of its burns",
      { phase: "finalizing_l1", finalizeTxHash: `0x${"f1".repeat(32)}` },
    ],
  ] as const)("sends no batch once %s while it was proven", async (_, fields) => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([requested(1), requested(2)])
    p.sponsor.whileProven = () => p.store.apply("w2", { type: "patch", fields }).then(() => {})
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    // Neither the hash nor the first burn's request was saved.
    expect((await p.operations.get(batchId(1)))?.txHash).toBeUndefined()
    for (const n of [1, 2]) expect((await p.record(n)).relay).toEqual(requested(n).relay)

    p.sponsor.whileProven = async () => {}
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 1 }])
    expect(p.sponsor.sent).toEqual([batchHash(2)])
  })

  it("sends no batch whose Operation cannot take its hash", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([requested(1)])
    p.sponsor.whileProven = () => p.operations.remove(batchId(1))
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    expect((await p.record(1)).relay).toEqual(requested(1).relay)
  })

  it("fails the pass while the rail refuses the batch, for the Runtime to retry on its backoff", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([requested(1)])
    p.sponsor.refusal = new WalletError("sponsorship.feesTooHigh", "refused")
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    await vi.waitFor(() => expect(p.backoffs.entries.size).toBe(1))
  })

  it("leaves a burn a relayer released alone, and asks for the rest", async () => {
    const p = await page([requested(1), requested(2)])
    p.chain.spent.add((await p.record(1)).withdrawalId!)
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w2", attempt: 1 }]])
    expect((await p.record(1)).relay).toEqual(requested(1).relay)
  })

  it("reads a burn of another portal as released on that portal's reader", async () => {
    const p = await page([requested(1, { deployment: on(OTHER_PORTAL) }), requested(2)])
    p.chain.spentElsewhere.add((await p.record(1)).withdrawalId!)
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w2", attempt: 1 }]])
  })

  it.each([
    ["the user's own release is sent", { finalizeTxHash: `0x${"f1".repeat(32)}` }],
    ["the user's own recovery is sent", { recoveryTxHash: `0x${"f2".repeat(32)}` }],
    [
      "it is a link's and its record keeps no finalization data",
      { source: "paylink", finalizationRequest: undefined },
    ],
    ["its proof is still to come", { phase: "awaiting_proven" }],
  ] as const)("asks nothing for a burn when %s", async (_, over) => {
    const p = await page([requested(1, over)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
  })

  it("asks nothing while a proof runs, whatever became of the batch in flight", async () => {
    const p = await page([requested(1), requested(2, { relay: undefined, phaseEnteredAt: clock })])
    await p.pass()
    // The second burn is owed its first request by now.
    clock += UNRECORDED_REQUEST_WAIT_MS
    p.state.busy = true
    await p.settle(1, "included")
    await p.pass()
    expect(await p.request(1)).toMatchObject({ attempt: 1, state: "settled" })
    expect(p.sponsor.planned).toHaveLength(1)

    p.state.busy = false
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w2", attempt: 0 }])
  })

  it("asks nothing where the manifest has no withdrawal rails", async () => {
    const p = await page([requested(1)])
    p.state.rails = false
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads.spent).toEqual([])
  })

  it("asks for the oldest burns a batch takes, within a fixed number of reads, and the rest once it lands", async () => {
    const burns = [
      // Two burns of a portal no relayer serves, the oldest of all.
      requested(1, { deployment: on(UNSERVED_PORTAL) }),
      requested(2, { deployment: on(UNSERVED_PORTAL) }),
      ...[3, 4, 5].map((n) => requested(n)),
      // Rebuilt burns whose own requests, made here, expired too.
      requested(6, REBUILT),
      ...[7, 8].map((n) => requested(n, { ...REBUILT, deployment: on(OTHER_PORTAL) })),
      requested(9, { deployment: on(OTHER_PORTAL) }),
    ]
    const p = await page(burns)
    for (const n of [6, 7, 8]) p.chain.recovered.set(txHash(n), RECOVERED)
    await p.pass()
    expect(p.sponsor.planned).toEqual([
      [3, 4, 5, 6, 7].map((n) => ({ localId: `w${n}`, attempt: 1 })),
    ])
    expect(p.sponsor.planned[0]).toHaveLength(MAX_SPONSORED_CALLS)
    // One read of the rails, one per portal the burns left, one per burn the batch takes, and
    // one more per rebuilt burn it takes.
    expect(p.reads.rails).toBe(1)
    expect([...p.reads.deployments].sort()).toEqual([PORTAL, OTHER_PORTAL, UNSERVED_PORTAL].sort())
    expect(p.reads.spent).toHaveLength(MAX_SPONSORED_CALLS)
    expect(p.reads.recovered).toEqual([txHash(6), txHash(7)])

    // Nothing is read while the batch may still land, whatever it holds.
    const read = structuredClone(p.reads)
    await p.pass()
    expect(p.reads).toEqual(read)
    expect(p.sponsor.planned).toHaveLength(1)

    await p.settle(1, "included")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([8, 9].map((n) => ({ localId: `w${n}`, attempt: 1 })))
    expect(p.reads.recovered).toEqual([6, 7, 8].map(txHash))
    for (const n of [3, 4, 5, 6, 7]) expect((await p.record(n)).relay?.attempt).toBe(1)
  })
})
