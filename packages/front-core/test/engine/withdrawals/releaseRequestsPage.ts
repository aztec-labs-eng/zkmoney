/**
 * A page that runs the Task which requests releases, over a fake chain and a fake sponsor. The
 * Operations store and the reorg pass are real.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import { RELAY_EXPIRY_MARGIN_MS, type WithdrawalFinalizationReader } from "@obsidion/sdk"
import {
  encodeFinalizationData,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import type { Address, Hex } from "viem"
import { vi } from "vitest"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { WalletError } from "../../../src/engine/errors"
import { createOperations, type Operations } from "../../../src/engine/operations/operations"
import { reorgPass } from "../../../src/engine/runtime/reorgPass"
import { startRuntime, type Runtime } from "../../../src/engine/runtime/runtime"
import { fixed } from "../../../src/engine/runtime/service"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { releaseRequests, type OwedRelease } from "../../../src/engine/withdrawals/releaseRequests"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  FINALIZATION_DATA,
  L2_TOKEN,
  MINUTE,
  PORTAL,
  PROVEN_AT,
  deploymentOf,
  provenBurn,
  requestId,
} from "./releaseFixtures"

/** A request's deadline, in seconds: two hours after the proof. */
export const DEADLINE = (PROVEN_AT + 120 * MINUTE) / 1000
/** The first moment a request with `DEADLINE` counts as expired. */
export const EXPIRED = DEADLINE * 1000 + RELAY_EXPIRY_MARGIN_MS + 1
/** A portal the page's deployment lists no release contracts for. */
export const UNSERVED_PORTAL = `0x${"72".repeat(20)}` as Address

/** What the recovery events hold of a rebuilt burn: other data than the fixture's records keep. */
export const RECOVERED: WithdrawalFinalizationData = {
  ...FINALIZATION_DATA,
  randomness: new Fr(0x5eedn),
}
/** Finalization data as a record keeps it. */
export const encoded = (data: WithdrawalFinalizationData) =>
  `0x${encodeFinalizationData(data).toString("hex")}` as Hex

/** The Operation and the tx of the `n`th batch planned. */
export const batchId = (n: number) => `batch${n}`
export const batchHash = (n: number) =>
  `0x${(0xba7c0000 + n).toString(16).padStart(64, "0")}` as Hex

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
export const requested = (n: number, over: Partial<WithdrawalRecord> = {}) =>
  provenBurn(n, { relay: { requestId: requestId(n), deadline: DEADLINE, attempt: 0 }, ...over })
/** What a rescan's record of a burn lacks: its finalization data. This device saw it proven at `PROVEN_AT`. */
export const REBUILT = { rebuilt: true, finalizationRequest: undefined } as const
export const on = (portal: Address) => ({ portal, l2Token: L2_TOKEN.toString() })

/** What a case sets: the database its pages share, and the clocks. */
export const world = {
  backend: memoryBackend(),
  /** The device's clock, in ms. */
  clock: EXPIRED,
  /** How far the device's clock runs ahead of L1's, in ms. */
  ahead: 0,
  /** How many batches its pages planned. */
  batches: 0,
}
const runtimes: Runtime[] = []

/** Before each case: an empty database, at the first moment a request counts as expired. */
export function resetWorld() {
  Object.assign(world, { backend: memoryBackend(), clock: EXPIRED, ahead: 0, batches: 0 })
}

/** After each case. */
export function stopPages() {
  for (const runtime of runtimes.splice(0)) runtime.stop()
  vi.restoreAllMocks()
}

/** The account's withdrawals and Operations over the shared database. */
function open() {
  const db = openDatabase(world.backend)
  const deps = { db, now: () => world.clock }
  return { db, store: createWithdrawals(deps), operations: createOperations(deps) }
}

/** The request of burn `n`, and where the batch that made it stands. */
async function requestOf({ store, operations }: ReturnType<typeof open>, n: number) {
  const relay = (await store.get(`w${n}`))?.relay
  const batch = relay?.operationId ? await operations.get(relay.operationId) : undefined
  return { ...relay, state: batch?.state, txHash: batch?.txHash }
}

/** One page: its stores and Task over the shared database, the chain it reads and the sponsor that plans its batches. */
export async function page(records: readonly ReturnType<typeof provenBurn>[]) {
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
    /** The burn txs whose recovery events fail to read. */
    unreadable: new Set<string>(),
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
    /** The burns each batch was to be planned from, with the attempt each request is. */
    planned: [] as { localId: string; attempt: number }[][],
    /** The finalization data each burn's request was last built from, as a record keeps it. */
    data: new Map<string, Hex>(),
    /** The burn whose release each batch the node took requests. */
    sent: [] as string[],
    /** What a fresh page read of the burn's request when `onTxHash` resolved, per send. */
    durable: [] as Awaited<ReturnType<typeof requestOf>>[],
    /** The records whose requests the allowance does not cover. */
    uncovered: new Set<string>(),
    /** Why the rail makes no batch, if it does not. */
    refusal: undefined as Error | undefined,
    /** What happens while the batch that requests a burn's release is proven. */
    whileProven: async (_localId: string) => {},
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
        return { timestamp: BigInt(Math.ceil((world.clock - world.ahead) / 1000)) } as never
      },
    }),
    recoveredData: async (_services, { record }) => {
      reads.recovered.push(record.l2TxHash)
      if (chain.unreadable.has(record.l2TxHash)) throw new WalletError("unknown", "unreadable")
      return chain.recovered.get(record.l2TxHash)
    },
    busy: () => state.busy,
    plan: async (_services, burns: readonly OwedRelease[]) => {
      const batch = ++world.batches
      sponsor.planned.push(
        burns.map(({ record, attempt }) => ({ localId: record.localId, attempt })),
      )
      for (const { record, finalizationData } of burns)
        sponsor.data.set(record.localId, encoded(finalizationData))
      if (sponsor.refusal) throw sponsor.refusal
      const burn = burns.find(({ record }) => !sponsor.uncovered.has(record.localId))
      if (!burn) return undefined
      const { localId } = burn.record
      const operationId = batchId(batch)
      const hash = batchHash(batch)
      return {
        operationId,
        burn,
        request: {
          requestId: requestId(batch * 100),
          deadline: BigInt(DEADLINE) + 86_400n * BigInt(batch),
          maxCost: 1n,
        },
        // The wait for the tx ends before the chain includes it, so the chain settles the Operation.
        send: async (onTxHash) => {
          const input = { operationId, flow: "withdraw", summary: "", background: true }
          await operations.begin(input)
          try {
            await sponsor.whileProven(localId)
            await onTxHash(hash)
          } catch (err) {
            await operations.apply(operationId, { type: "failed", at: world.clock })
            throw err
          }
          sponsor.durable.push(await requestOf(open(), Number(localId.slice(1))))
          chain.txs.set(hash, "pending")
          sponsor.sent.push(localId)
          operations.release(operationId)
        },
      }
    },
    now: () => world.clock,
  })
  /** Where the Runtime keeps the backoff of a Task whose run failed. */
  const backoffs = memoryBackend()
  const runtime = startRuntime([requests], {
    db: openDatabase(backoffs),
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => world.clock,
    sinceLoad: () => performance.now(),
  })
  runtimes.push(runtime)
  const record = async (n: number) => (await store.get(`w${n}`))!
  const request = (n: number) => requestOf(stores, n)
  const pass = () => runtime.wake(requests)
  const node = {
    getTxReceipt: async (hash: unknown) => RECEIPTS[chain.txs.get(String(hash)) ?? "dropped"],
  }
  const reorg = reorgPass({ operationStorage: operations, now: () => world.clock })
  /** The chain answers `state` for a batch's tx, and the session settles its Operation from it. */
  const settle = async (batch: number, state: keyof typeof RECEIPTS) => {
    chain.txs.set(batchHash(batch), state)
    await operations.resolveSent(node as Parameters<Operations["resolveSent"]>[0])
  }
  /** Runs `count` passes, and the chain includes the batch each one sends. */
  const passes = async (count: number) => {
    for (let i = 0; i < count; i++) {
      await pass()
      await settle(world.batches, "included")
    }
  }
  /** A prune drops a batch's tx, and the reorg pass sees it. */
  const prune = async (batch: number) => {
    chain.txs.set(batchHash(batch), "dropped")
    await reorg({ node, networkId: "0xnet" })
  }
  return {
    ...stores,
    chain,
    reads,
    sponsor,
    state,
    record,
    request,
    backoffs,
    pass,
    passes,
    settle,
    prune,
  }
}
