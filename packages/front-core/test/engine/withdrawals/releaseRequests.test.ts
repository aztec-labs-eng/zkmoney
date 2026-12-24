/**
 * The Task that requests a burn's release again: once for a request that expired unrun, as the next
 * attempt, and once for a proven burn whose record keeps no request. It builds a request from the
 * finalization data on record, or from the recovery events of a burn whose record a rescan rebuilt.
 * It asks nothing while a request can still run or one is in flight, waits while the allowance or
 * the rail does not take the batch, leaves a released burn alone, and reads a fixed number of
 * things a pass however many burns wait.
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
import { WITHDRAWAL_DELAYED_THRESHOLD_MS } from "../../../src/core/services/bridge/withdrawalPhases"
import type { SponsoredAllowanceState } from "../../../src/core/sponsorship/allowanceState"
import { RELAY_EXPIRY_MARGIN_MS } from "../../../src/engine/deposits/broadcastRelays"
import type { BroadcastTxState } from "../../../src/engine/deposits/sipaBroadcasts"
import { WalletError } from "../../../src/engine/errors"
import { startRuntime, type Runtime } from "../../../src/engine/runtime/runtime"
import { fixed } from "../../../src/engine/runtime/service"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import {
  UNREQUESTED_RELEASE_WAIT_MS,
  releaseRequests,
  type OwedRelease,
} from "../../../src/engine/withdrawals/releaseRequests"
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

const AZTEC = 10n ** 18n
/** What a request holds of the allowance, unless the test prices its burn. */
const COST = 3n * AZTEC
/** A request's deadline, in seconds: two hours after the proof. */
const DEADLINE = (PROVEN_AT + 120 * MINUTE) / 1000
/** The first moment a request with `DEADLINE` counts as expired. */
const EXPIRED = DEADLINE * 1000 + RELAY_EXPIRY_MARGIN_MS + 1
/** When a release that no relayer has run counts as late. */
const LATE = PROVEN_AT + WITHDRAWAL_DELAYED_THRESHOLD_MS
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
    /** What the request of a burn holds of the allowance, by record. */
    costs: new Map<string, bigint>(),
    /** No batch while the account has no registered rail; an error is the rail's refusal. */
    rail: true as boolean | Error,
    allowance: {
      kind: "available",
      available: 100n * AZTEC,
      allowance: 500n * AZTEC,
      renews: true,
    } as SponsoredAllowanceState,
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
      if (sponsor.rail instanceof Error) throw sponsor.rail
      if (!sponsor.rail) return undefined
      const batch = sponsor.planned.length
      const batchHash = `0xbatch${batch}`
      return {
        requests: burns.map(({ record }, i) => ({
          requestId: requestId(batch * 100 + i),
          deadline: BigInt(DEADLINE) + 86_400n * BigInt(batch),
          maxCost: sponsor.costs.get(record.localId) ?? COST,
        })),
        allowance: sponsor.allowance,
        send: async (onTxHash) => {
          await onTxHash(batchHash)
          const fresh = await open().get(burns[0]!.record.localId)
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
  it("asks once for an expired request, as the next attempt, and takes it as the burn's once it lands", async () => {
    const p = await page([requested(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 1 }]])
    expect(p.sponsor.sent).toEqual(["0xbatch1"])
    // Built from the data its record keeps: no recovery event is read.
    expect(p.sponsor.data.get("w1")).toBe(FINALIZATION_REQUEST)
    expect(p.reads.recovered).toEqual([])
    // The burn's own request stays on record until the chain holds the later one.
    expect(await p.record(1)).toMatchObject({
      relay: { requestId: requestId(1), attempt: 0 },
      sentRelay: { requestId: requestId(100), attempt: 1, txHash: "0xbatch1" },
    })

    // While its tx is pending, a pass asks nothing more.
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)

    p.chain.txs.set("0xbatch1", "included")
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

  it("asks nothing, and reads nothing, while every request can still run and no release is late", async () => {
    clock = LATE - 1
    const second = { requestId: requestId(2), deadline: DEADLINE, attempt: 1 }
    const p = await page([requested(1), requested(2, { relay: second })])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads).toEqual({ rails: 0, deployments: [], spent: [], txStates: [], recovered: [] })
  })

  it("asks a second request for a release that is late under its first, and no third while that one can run", async () => {
    clock = LATE
    const p = await page([requested(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 1 }]])

    p.chain.txs.set("0xbatch1", "included")
    await p.pass()
    // Both requests can still run. The record keeps the later one.
    expect((await p.record(1)).relay).toMatchObject({ requestId: requestId(100), attempt: 1 })
    clock = EXPIRED
    await p.pass()
    expect(p.sponsor.planned).toHaveLength(1)
  })

  it("asks a proven burn no tx requested for its first request, once a relayer has had its time", async () => {
    clock = PROVEN_AT + UNREQUESTED_RELEASE_WAIT_MS - 1
    const p = await page([provenBurn(1)])
    await p.pass()
    expect(p.sponsor.planned).toEqual([])

    clock = PROVEN_AT + UNREQUESTED_RELEASE_WAIT_MS
    await p.pass()
    expect(p.sponsor.planned).toEqual([[{ localId: "w1", attempt: 0 }]])
    expect((await p.record(1)).sentRelay).toMatchObject({ attempt: 0, txHash: "0xbatch1" })
  })

  it("asks a rebuilt burn's first request from its recovery events, once this device has seen it proven for a relayer's time", async () => {
    clock = PROVEN_AT + UNREQUESTED_RELEASE_WAIT_MS - 1
    const p = await page([provenBurn(1, REBUILT)])
    p.chain.recovered.set(txHash(1), RECOVERED)
    await p.pass()
    // The burn is older than the wait, but its own request may still run.
    expect(p.sponsor.planned).toEqual([])
    expect(p.reads.recovered).toEqual([])

    clock = PROVEN_AT + UNREQUESTED_RELEASE_WAIT_MS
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
    p.chain.txs.set("0xbatch1", "included")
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

  it("waits while the allowance covers no request, and asks once it does", async () => {
    const p = await page([requested(1), requested(2)])
    p.sponsor.allowance = {
      kind: "available",
      available: COST - 1n,
      allowance: 500n * AZTEC,
      renews: true,
    }
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    expect((await p.record(1)).sentRelay).toBeUndefined()

    p.sponsor.allowance = { ...p.sponsor.allowance, available: 2n * COST }
    await p.pass()
    expect(p.sponsor.sent).toEqual(["0xbatch2"])
  })

  it("asks for the burns the allowance covers together, oldest first, and leaves the rest waiting", async () => {
    const p = await page([1, 2, 3, 4].map((n) => requested(n)))
    // The second burn alone costs more than what is left, and the fourth does after two others.
    p.sponsor.costs.set("w2", 10n * COST)
    p.sponsor.allowance = {
      kind: "available",
      available: 2n * COST,
      allowance: 500n * AZTEC,
      renews: true,
    }
    await p.pass()
    expect(p.sponsor.planned.at(-1)!.map(({ localId }) => localId)).toEqual(["w1", "w3"])
    expect(p.sponsor.sent).toEqual(["0xbatch2"])
    for (const n of [1, 3])
      expect((await p.record(n)).sentRelay).toMatchObject({ txHash: "0xbatch2", attempt: 1 })
    for (const n of [2, 4]) expect((await p.record(n)).sentRelay).toBeUndefined()
  })

  it.each(["sponsorship.feesTooHigh", "sponsorship.allowanceExhausted"] as const)(
    "waits while the sponsor refuses the batch as %s, and asks at the next pass",
    async (code) => {
      const p = await page([requested(1)])
      p.sponsor.rail = new WalletError(code, "refused")
      await p.pass()
      expect(p.sponsor.sent).toEqual([])
      expect((await p.record(1)).sentRelay).toBeUndefined()
      // A wait is no failure: the next pass comes at the Task's own cadence.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(p.backoffs.entries.size).toBe(0)

      p.sponsor.rail = true
      await p.pass()
      expect(p.sponsor.sent).toEqual(["0xbatch2"])
    },
  )

  it("fails the pass on any other error, for the Runtime to retry on its backoff", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const p = await page([requested(1)])
    p.sponsor.rail = new Error("the node is down")
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    await vi.waitFor(() => expect(p.backoffs.entries.size).toBe(1))
  })

  it("asks nothing for an account with no registered rail", async () => {
    const p = await page([requested(1)])
    p.sponsor.rail = false
    await p.pass()
    expect(p.sponsor.sent).toEqual([])
    expect((await p.record(1)).sentRelay).toBeUndefined()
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
      "its record keeps no finalization data and no rescan rebuilt it",
      { finalizationRequest: undefined },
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
    p.chain.txs.set("0xbatch1", "included")
    // The second burn is owed its first request by now.
    clock += UNREQUESTED_RELEASE_WAIT_MS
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

    p.chain.txs.set("0xbatch1", "included")
    await p.pass()
    expect(p.sponsor.planned[1]).toEqual([8, 9].map((n) => ({ localId: `w${n}`, attempt: 1 })))
    expect(p.reads.recovered).toEqual([6, 7, 8].map(txHash))
    for (const n of [3, 4, 5, 6, 7]) expect((await p.record(n)).relay?.attempt).toBe(1)
  })
})
