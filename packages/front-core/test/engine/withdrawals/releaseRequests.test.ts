/**
 * The Task that requests a burn's release again: once for a request that expired unrun, as the next
 * attempt, and once for a proven burn whose record keeps no request. It builds a request from the
 * finalization data on record, else from the burn's recovery events. It asks nothing while a
 * request can still run or one is in flight, asks again for one whose tx a prune dropped, leaves a released burn alone and one the allowance
 * does not cover waiting, and reads a fixed number of things a pass, taking the burns in turn.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { createPace } from "@obsidion/core/cadence"
import { MAX_SPONSORED_CALLS, type WithdrawalFinalizationReader } from "@obsidion/sdk"
import {
  encodeFinalizationData,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import type { Address, Hex } from "viem"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import {
  RELAY_EXPIRY_MARGIN_MS,
  UNRECORDED_REQUEST_WAIT_MS,
} from "../../../src/engine/deposits/broadcastRelays"
import type { BroadcastTxState } from "../../../src/engine/deposits/sipaBroadcasts"
import { WalletError } from "../../../src/engine/errors"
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

/** A burn whose own tx requested its release, at `DEADLINE`. */
const requested = (n: number, over: Partial<WithdrawalRecord> = {}) =>
  provenBurn(n, { relay: { requestId: requestId(n), deadline: DEADLINE, attempt: 0 }, ...over })
/** What a rescan's record of a burn lacks: its finalization data. This device saw it proven at `PROVEN_AT`. */
const REBUILT = { rebuilt: true, finalizationRequest: undefined } as const
const on = (portal: Address) => ({ portal, l2Token: L2_TOKEN.toString() })

let backend: MemoryBackend
let clock: number
const runtimes: Runtime[] = []

beforeEach(() => {
  backend = memoryBackend()
  clock = EXPIRED
})
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
  vi.restoreAllMocks()
})

/** The account's withdrawals over the shared database. */
const open = () => createWithdrawals({ db: openDatabase(backend), now: () => clock })

/** One page: its store and Task over the shared database, the chain it reads and the sponsor that plans its batches. */
async function page(records: readonly ReturnType<typeof provenBurn>[]) {
  const db = openDatabase(backend)
  const store = createWithdrawals({ db, now: () => clock })
  await store.ready
  for (const record of records) await store.create(record)

  const chain = {
    /** Every tx the sponsor sent, and what became of it. */
    txs: new Map<string, BroadcastTxState>(),
    /** The withdrawals L1 reads as released, on the live portal and on another. */
    spent: new Set<Hex>(),
    spentElsewhere: new Set<Hex>(),
    /** The finalization data the account's recovery events hold, by burn tx. */
    recovered: new Map<string, WithdrawalFinalizationData>(),
  }
  const reads = {
    rails: 0,
    deployments: [] as Address[],
    spent: [] as Hex[],
    txStates: [] as string[],
    /** The burn txs whose recovery events were read. */
    recovered: [] as string[],
  }
  const sponsor = {
    /** The burns of each batch asked for, with the attempt each request is. */
    planned: [] as { localId: string; attempt: number }[][],
    /** The finalization data each burn's request was last built from, as a record keeps it. */
    data: new Map<string, Hex>(),
    sent: [] as string[],
    /** Whether a fresh page read the request as sent when `onTxHash` resolved, per send. */
    durable: [] as boolean[],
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
    recoveredData: async (_services, { record }) => {
      reads.recovered.push(record.l2TxHash)
      return chain.recovered.get(record.l2TxHash)
    },
    txState: async (_services, hash) => {
      reads.txStates.push(hash)
      return chain.txs.get(hash) ?? "dropped"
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
      const batchHash = `0xbatch${batch}`
      return {
        burns: covered,
        requests: covered.map((_, i) => ({
          requestId: requestId(batch * 100 + i),
          deadline: BigInt(DEADLINE) + 86_400n * BigInt(batch),
          maxCost: 1n,
        })),
        send: async (onTxHash) => {
          await sponsor.whileProven()
          await onTxHash(batchHash)
          const fresh = await open().get(covered[0]!.record.localId)
          sponsor.durable.push(fresh?.sentRelay?.txHash === batchHash)
          chain.txs.set(batchHash, "pending")
          sponsor.sent.push(batchHash)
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
  const pass = () => runtime.wake(requests)
  return { store, chain, reads, sponsor, state, record, backoffs, pass }
}

describe("releaseRequests", () => {
  it("asks once for an expired request, as the next attempt, and takes it as the burn's once its tx is final", async () => {
    const p = await page([requested(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 1 }]])
    expect(p.sponsor.sent).toEqual(["0xbatch1"])
    // Built from the data its record keeps: no recovery event is read.
    expect(p.sponsor.data.get("w1")).toBe(FINALIZATION_REQUEST)
    expect(p.reads.recovered).toEqual([])
    // The burn's own request stays on record until the later one can no longer drop.
    expect(await p.record(1)).toMatchObject({
      relay: { requestId: requestId(1), attempt: 0 },
      sentRelay: { requestId: requestId(100), attempt: 1, txHash: "0xbatch1" },
    })

    // While its tx is pending, a pass asks nothing more.
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    p.chain.txs.set("0xbatch1", "finalized")
    await p.pass()
    const landed = await p.record(1)
    expect(landed.relay).toEqual({
      requestId: requestId(100),
      deadline: DEADLINE + 86_400,
      attempt: 1,
    })
    expect(landed.sentRelay).toBeUndefined()
    // The request that landed can still run.
    expect(p.sponsor.planned).toHaveLength(1)
  })

  it("saves a request as sent before the node takes its tx", async () => {
    const p = await page([requested(1)])
    await p.pass()
    expect(p.sponsor.durable).toEqual([true])
  })

  it("asks nothing, and reads nothing, while every request can still run", async () => {
    clock = EXPIRED - 1
    const second = { requestId: requestId(2), deadline: DEADLINE, attempt: 1 }
    const p = await page([requested(1), requested(2, { relay: second })])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads).toEqual({ rails: 0, deployments: [], spent: [], txStates: [], recovered: [] })
  })

  it("asks a proven burn no tx requested for its first request, once a relayer has had its time", async () => {
    clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS - 1
    const p = await page([provenBurn(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])

    clock = PROVEN_AT + UNRECORDED_REQUEST_WAIT_MS
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 0 }]])
    expect((await p.record(1)).sentRelay).toMatchObject({ attempt: 0, txHash: "0xbatch1" })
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
    expect((await p.record(1)).sentRelay).toMatchObject({ attempt: 0, txHash: "0xbatch1" })
  })

  it("asks nothing for a rebuilt burn while the recovery events do not hold it, and asks for the rest", async () => {
    const p = await page([provenBurn(1, REBUILT), requested(2)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w2", attempt: 1 }]])
    expect((await p.record(1)).sentRelay).toBeUndefined()

    // The PXE has synced the burn by a later pass.
    p.chain.txs.set("0xbatch1", "finalized")
    p.chain.recovered.set(txHash(1), RECOVERED)
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 0 }])
  })

  it("asks again as the same attempt once its tx dropped", async () => {
    const p = await page([requested(1)])
    await p.pass()
    p.chain.txs.set("0xbatch1", "dropped")
    await p.pass()
    expect(p.sponsor.planned).toEqual([
      [{ localId: "w1", attempt: 1 }],
      [{ localId: "w1", attempt: 1 }],
    ])
    expect((await p.record(1)).sentRelay).toMatchObject({ attempt: 1, txHash: "0xbatch2" })
  })

  it("asks again as the same attempt once a prune drops the tx it was included in", async () => {
    const p = await page([requested(1)])
    await p.pass()
    p.chain.txs.set("0xbatch1", "included")
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    p.chain.txs.set("0xbatch1", "dropped")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 1 }])
  })

  it("asks for another burn while an included request waits to be final", async () => {
    const p = await page([requested(1), requested(2, { relay: undefined, phaseEnteredAt: clock })])
    await p.pass()
    p.chain.txs.set("0xbatch1", "included")
    clock += UNRECORDED_REQUEST_WAIT_MS
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w2", attempt: 0 }])
    expect((await p.record(1)).sentRelay).toMatchObject({ txHash: "0xbatch1" })
  })

  it("asks again for an included request that expired before its tx was final", async () => {
    const p = await page([requested(1)])
    await p.pass()
    p.chain.txs.set("0xbatch1", "included")
    clock = EXPIRED + 86_400_000
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 2 }])
  })

  it("saves the requests the allowance covers, and leaves the other burns waiting for it", async () => {
    const p = await page([1, 2, 3, 4].map((n) => requested(n)))
    for (const id of ["w2", "w4"]) p.sponsor.uncovered.add(id)
    await p.pass()
    expect(p.sponsor.sent).toEqual(["0xbatch1"])
    expect((await p.record(1)).sentRelay).toMatchObject({ requestId: requestId(100), attempt: 1 })
    expect((await p.record(3)).sentRelay).toMatchObject({ requestId: requestId(101), attempt: 1 })
    for (const n of [2, 4]) expect((await p.record(n)).sentRelay).toBeUndefined()

    p.sponsor.uncovered.clear()
    p.chain.txs.set("0xbatch1", "finalized")
    await p.pass()
    expect(p.sponsor.planned[1]!.map(({ localId }) => localId)).toEqual(["w2", "w4"])
    expect(p.sponsor.sent).toEqual(["0xbatch1", "0xbatch2"])
  })

  it("takes the burns in turn, so those the allowance never covers hold up no other", async () => {
    const all = Array.from({ length: 2 * MAX_SPONSORED_CALLS + 1 }, (_, i) => i + 1)
    const p = await page(all.map((n) => requested(n)))
    for (const n of all.slice(0, -1)) p.sponsor.uncovered.add(`w${n}`)
    await p.pass()
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    await p.pass()
    expect(p.sponsor.sent).toEqual(["0xbatch3"])
    expect((await p.record(all.length)).sentRelay).toMatchObject({ txHash: "0xbatch3" })
  })

  it("sends no batch once one of its records moved on while it was proven", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([requested(1), requested(2)])
    // A reorg took the second burn back.
    p.sponsor.whileProven = () =>
      p.store.apply("w2", { type: "patch", fields: { phase: "l2_mined" } }).then(() => {})
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    for (const n of [1, 2]) expect((await p.record(n)).sentRelay).toBeUndefined()

    p.sponsor.whileProven = async () => {}
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([{ localId: "w1", attempt: 1 }])
    expect(p.sponsor.sent).toEqual(["0xbatch2"])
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
    expect((await p.record(1)).sentRelay).toBeUndefined()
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

  it("asks nothing while a proof runs, but still settles the request in flight", async () => {
    const p = await page([requested(1), requested(2, { relay: undefined, phaseEnteredAt: clock })])
    await p.pass()
    p.chain.txs.set("0xbatch1", "finalized")
    // The second burn is owed its first request by now.
    clock += UNRECORDED_REQUEST_WAIT_MS
    p.state.busy = true
    await p.pass()
    expect((await p.record(1)).relay?.attempt).toBe(1)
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
    expect(p.reads.txStates).toEqual([])

    // One read of the batch in flight, whatever it holds.
    await p.pass()
    expect(p.reads.txStates).toEqual(["0xbatch1"])
    expect(p.sponsor.planned).toHaveLength(1)

    p.chain.txs.set("0xbatch1", "finalized")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([8, 9].map((n) => ({ localId: `w${n}`, attempt: 1 })))
    expect(p.reads.recovered).toEqual([6, 7, 8].map(txHash))
    for (const n of [3, 4, 5, 6, 7]) expect((await p.record(n)).relay?.attempt).toBe(1)
  })
})
